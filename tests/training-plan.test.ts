import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { addIsoDateDays, type IsoDate } from "../src/lib/training-calendar.ts";
import {
  buildWeekSessions,
  getTodaySession,
  type PlannedSession,
} from "../src/lib/training-plan.ts";

function sessionOn(sessions: readonly PlannedSession[], date: string): PlannedSession {
  const session = sessions.find((item) => item.plannedFor === date);
  assert.ok(session, `expected a session on ${date}`);
  return session;
}

function requiredRuns(sessions: readonly PlannedSession[]): PlannedSession[] {
  return sessions.filter(
    (session) => ["easy", "quality", "long"].includes(session.kind)
      && session.prescription.execution === "scheduled",
  );
}

describe("weekly training plan", () => {
  it("selects Wednesday 22 July from the Bangkok calendar day", () => {
    const sessions = buildWeekSessions({
      weekStart: "2026-07-20",
      hyroxDay: "sat",
      easyHrLow: 155,
      easyHrHigh: 168,
    });
    const today = getTodaySession(sessions, new Date("2026-07-21T17:00:00.000Z"));

    assert.equal(today?.plannedFor, "2026-07-22");
    assert.equal(today?.day, "พ.");
    assert.equal(today?.title, "Recovery run");
    assert.equal(today?.phaseId, "return-to-run");
    assert.equal(today?.id, "2026-07-22:easy");
  });

  it("uses date-bound IDs that do not collide with the next week", () => {
    const firstWeekStart = "2026-07-20" as const;
    const firstWeek = buildWeekSessions({ weekStart: firstWeekStart, hyroxDay: "sat" });
    const nextWeek = buildWeekSessions({
      weekStart: addIsoDateDays(firstWeekStart, 7),
      hyroxDay: "sat",
    });
    const firstIds = new Set(firstWeek.map((session) => session.id));

    assert.equal(nextWeek.some((session) => firstIds.has(session.id)), false);
    assert.equal(new Set([...firstWeek, ...nextWeek].map((session) => session.id)).size, 14);
  });

  it("changes weekend identity when HYROX swaps days", () => {
    const saturdayHyrox = buildWeekSessions({ weekStart: "2026-07-20", hyroxDay: "sat" });
    const sundayHyrox = buildWeekSessions({ weekStart: "2026-07-20", hyroxDay: "sun" });
    const satA = saturdayHyrox[5];
    const satB = sundayHyrox[5];
    const sunA = saturdayHyrox[6];
    const sunB = sundayHyrox[6];

    assert.deepEqual([satA.plannedFor, satA.kind, satA.id], ["2026-07-25", "hyrox", "2026-07-25:hyrox"]);
    assert.deepEqual([satB.plannedFor, satB.kind, satB.id], ["2026-07-25", "long", "2026-07-25:long"]);
    assert.deepEqual([sunA.plannedFor, sunA.kind, sunA.id], ["2026-07-26", "long", "2026-07-26:long"]);
    assert.deepEqual([sunB.plannedFor, sunB.kind, sunB.id], ["2026-07-26", "hyrox", "2026-07-26:hyrox"]);
    assert.notEqual(satA.id, satB.id);
    assert.notEqual(sunA.id, sunB.id);
  });

  it("locks race weekends instead of stacking HYROX on a race", () => {
    const sauconyWeek = buildWeekSessions({ weekStart: "2026-10-19", hyroxDay: "sat" });
    const atmWeek = buildWeekSessions({ weekStart: "2026-11-23", hyroxDay: "sun" });
    const bangsaenWeek = buildWeekSessions({ weekStart: "2026-12-14", hyroxDay: "sat" });

    assert.deepEqual(
      sauconyWeek.slice(5).map(({ plannedFor, kind }) => ({ plannedFor, kind })),
      [
        { plannedFor: "2026-10-24", kind: "rest" },
        { plannedFor: "2026-10-25", kind: "race" },
      ],
    );
    assert.equal(atmWeek[5].id, "2026-11-28:race");
    assert.equal(atmWeek[6].kind, "rest");
    assert.equal(bangsaenWeek[5].kind, "rest");
    assert.equal(bangsaenWeek[6].id, "2026-12-20:race");
    assert.equal([...sauconyWeek, ...atmWeek, ...bangsaenWeek].some((session) => session.kind === "hyrox"), false);
  });

  it("does not invent workouts outside the plan dates", () => {
    const postRaceWeek = buildWeekSessions({ weekStart: "2026-12-21", hyroxDay: "sat" });
    assert.equal(postRaceWeek.every((session) => session.kind === "rest"), true);
  });

  it("keeps Tuesday and Friday required while making post-HYROX long and Wednesday conditional", () => {
    const sessions = buildWeekSessions({
      weekStart: "2026-09-14",
      hyroxDay: "sat",
      easyHrLow: 156,
      easyHrHigh: 168,
    });

    assert.deepEqual(
      requiredRuns(sessions).map(({ plannedFor, kind }) => ({ plannedFor, kind })),
      [
        { plannedFor: "2026-09-15", kind: "quality" },
        { plannedFor: "2026-09-18", kind: "easy" },
      ],
    );
    assert.equal(sessionOn(sessions, "2026-09-16").prescription.execution, "optional");
    assert.equal(sessionOn(sessions, "2026-09-20").prescription.execution, "optional");
    assert.equal(sessionOn(sessions, "2026-09-19").kind, "hyrox");
    assert.deepEqual(sessionOn(sessions, "2026-09-18").prescription.heartRateRange, [156, 168]);
    assert.deepEqual(sessionOn(sessions, "2026-09-20").prescription.heartRateRange, [156, 168]);
  });

  it("keeps the post-HYROX long conditional and never places quality on Friday", () => {
    const raceWeeks = new Set(["2026-10-19", "2026-11-23", "2026-12-14"]);
    let weekStart: IsoDate = "2026-07-20";

    for (let week = 0; week < 22; week += 1) {
      const sessions = buildWeekSessions({ weekStart, hyroxDay: "sat" });
      if (!raceWeeks.has(weekStart)) {
        assert.equal(requiredRuns(sessions).length, 2, `required run count in ${weekStart}`);
        assert.equal(sessions[2].prescription.execution, "optional", `Wednesday in ${weekStart}`);
        assert.equal(sessions[6].prescription.execution, "optional", `Sunday long in ${weekStart}`);
        assert.notEqual(sessions[4].kind, "quality", `Friday quality in ${weekStart}`);
        assert.ok(
          sessions.filter((session) => session.kind === "quality").length <= 1,
          `more than one quality day in ${weekStart}`,
        );
      }
      weekStart = addIsoDateDays(weekStart, 7);
    }
  });

  it("rotates real RLRF speed and tempo work while building then cutting back the long run", () => {
    const starts = [
      "2026-09-14",
      "2026-09-21",
      "2026-09-28",
      "2026-10-05",
      "2026-10-12",
    ] as const;
    const weeks = starts.map((weekStart) => buildWeekSessions({ weekStart, hyroxDay: "sat" }));

    assert.deepEqual(
      weeks.map((sessions) => sessions[1].title),
      [
        "Speed · 6 × 2 นาที",
        "Tempo · 3 × 8 นาที",
        "Speed · 5 × 3 นาที",
        "Cutback fartlek · 8 × 1 นาที",
        "Tempo · 2 × 15 นาที",
      ],
    );
    assert.equal(weeks.every((sessions) => sessions[1].kind === "quality"), true);
    assert.equal(weeks.every((sessions) => /วอร์ม/.test(sessions[1].detail)), true);
    assert.deepEqual(
      weeks.map((sessions) => sessions[6].prescription.durationMinutes),
      [75, 80, 85, 70, 90],
    );
  });

  it("uses aerobic base to progress long-run durability without adding a second hard day", () => {
    const starts = [
      "2026-08-17",
      "2026-08-24",
      "2026-08-31",
      "2026-09-07",
    ] as const;
    const weeks = starts.map((weekStart) => buildWeekSessions({ weekStart, hyroxDay: "sat" }));

    assert.deepEqual(
      weeks.map((sessions) => sessions[6].prescription.durationMinutes),
      [60, 70, 80, 65],
    );
    assert.equal(weeks.every((sessions) => sessions[1].kind === "easy"), true);
    assert.equal(weeks.every((sessions) => sessions[1].detail.includes("strides")), true);
    assert.equal(
      weeks.every((sessions) => sessions.filter((session) => session.kind === "quality").length === 0),
      true,
    );
  });

  it("adds half-marathon-specific quality blocks and peaks the long run before absorbing", () => {
    const starts = [
      "2026-10-26",
      "2026-11-02",
      "2026-11-09",
      "2026-11-16",
    ] as const;
    const weeks = starts.map((weekStart) => buildWeekSessions({ weekStart, hyroxDay: "sun" }));

    assert.deepEqual(
      weeks.map((sessions) => sessions[1].title),
      [
        "HM effort · 3 × 10 นาที",
        "Cruise intervals · 4 × 8 นาที",
        "HM effort · 2 × 20 นาที",
        "Dress-rehearsal tempo · 3 × 8 นาที",
      ],
    );
    assert.deepEqual(
      weeks.map((sessions) => sessions[5].prescription.durationMinutes),
      [90, 100, 110, 95],
    );
    assert.equal(weeks.every((sessions) => sessions[4].kind === "easy"), true);
    assert.equal(weeks.every((sessions) => sessions[5].detail.includes("เจล")), true);
    assert.equal(weeks.every((sessions) => sessions[6].prescription.rpeRange?.[1] === 8), true);
  });

  it("moves the long run with HYROX and keeps the adjacent Friday aerobic", () => {
    const saturdayHyrox = buildWeekSessions({
      weekStart: "2026-11-02",
      hyroxDay: "sat",
    });
    const sundayHyrox = buildWeekSessions({
      weekStart: "2026-11-02",
      hyroxDay: "sun",
    });

    assert.deepEqual(
      [saturdayHyrox[5].kind, saturdayHyrox[6].kind],
      ["hyrox", "long"],
    );
    assert.deepEqual(
      [sundayHyrox[5].kind, sundayHyrox[6].kind],
      ["long", "hyrox"],
    );
    assert.deepEqual(saturdayHyrox[6].prescription.durationRangeMinutes, [80, 90]);
    assert.equal(saturdayHyrox[6].prescription.execution, "optional");
    assert.deepEqual(sundayHyrox[5].prescription.durationRangeMinutes, [95, 100]);
    assert.equal(sundayHyrox[5].prescription.execution, "scheduled");
    assert.equal(saturdayHyrox[4].kind, "easy");
    assert.equal(sundayHyrox[4].kind, "easy");
    assert.match(sundayHyrox[6].detail, /ไม่ไล่ session max/);
  });

  it("tapers around both rehearsal and A-race weekends instead of carrying normal load", () => {
    const benchmark = buildWeekSessions({ weekStart: "2026-10-19", hyroxDay: "sat" });
    const raceB = buildWeekSessions({ weekStart: "2026-11-23", hyroxDay: "sat" });
    const raceA = buildWeekSessions({ weekStart: "2026-12-14", hyroxDay: "sat" });

    assert.equal(benchmark[1].title, "10K tune-up · 6 × 1 นาที");
    assert.equal(benchmark[1].prescription.durationMinutes, 38);
    assert.equal(benchmark[4].prescription.durationMinutes, 25);
    assert.equal(benchmark[6].kind, "race");

    assert.equal(raceB[1].title, "HM activation · 3 × 5 นาที");
    assert.equal(raceB[4].kind, "rest");
    assert.equal(raceB[5].kind, "race");
    assert.equal(raceB.some((session) => session.kind === "hyrox"), false);

    assert.equal(raceA[1].title, "Race activation · 3 × 3 นาที");
    assert.equal(raceA[4].prescription.durationMinutes, 22);
    assert.equal(raceA[6].kind, "race");
    assert.equal(raceA.some((session) => session.kind === "hyrox"), false);
  });

  it("uses a controlled recovery week after Race B and a reduced HYROX cap", () => {
    const sessions = buildWeekSessions({ weekStart: "2026-11-30", hyroxDay: "sat" });

    assert.equal(sessions[1].title, "Post-race recovery");
    assert.equal(sessions[1].prescription.durationMinutes, 25);
    assert.equal(sessions[6].prescription.durationMinutes, 45);
    assert.deepEqual(sessions[5].prescription.rpeRange, [5, 7]);
    assert.match(sessions[5].detail, /controlled/);
  });
});

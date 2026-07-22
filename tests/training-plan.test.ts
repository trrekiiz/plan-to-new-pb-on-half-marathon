import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { addIsoDateDays } from "../src/lib/training-calendar.ts";
import { buildWeekSessions, getTodaySession } from "../src/lib/training-plan.ts";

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
});

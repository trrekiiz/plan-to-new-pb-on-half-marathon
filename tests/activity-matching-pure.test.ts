import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  AUTO_ACTIVITY_MATCH_MIN_CONFIDENCE,
  matchActivityToSession,
} from "../src/lib/activity-matching";
import { buildWeekSessions, type PlannedSession } from "../src/lib/training-plan";
import type { ActivityRecord } from "../src/types/activity";

function activity({
  date,
  sport,
  subSport = null,
  name,
  minutes,
}: {
  date: string;
  sport: string;
  subSport?: string | null;
  name: string;
  minutes: number;
}): ActivityRecord {
  return {
    id: `${date}:${name}`,
    source: "strava",
    name,
    size: 0,
    uploadedAt: `${date}T12:00:00.000Z`,
    status: "ready",
    summary: {
      activityDate: date,
      sport,
      subSport,
      name,
      durationSeconds: minutes * 60,
      movingSeconds: minutes * 60,
    },
  } as ActivityRecord;
}

function week() {
  return buildWeekSessions({
    weekStart: "2026-07-20",
    hyroxDay: "sat",
    easyHrLow: 156,
    easyHrHigh: 168,
  });
}

describe("pure activity/session identity matching", () => {
  it("matches the 25 Jul Strava Workout to the scheduled HYROX session", () => {
    const match = matchActivityToSession(activity({
      date: "2026-07-25",
      sport: "workout",
      name: "Afternoon Workout",
      minutes: 77,
    }), week());

    assert.equal(match.session?.id, "2026-07-25:hyrox");
    assert.ok((match.confidence ?? 0) >= AUTO_ACTIVITY_MATCH_MIN_CONFIDENCE);
    assert.match(match.reason ?? "", /Adaptive Coach/);
  });

  it("matches the 29 Jul run to the unique run slot without judging Easy execution", () => {
    const sessions = buildWeekSessions({
      weekStart: "2026-07-27",
      hyroxDay: "sat",
      easyHrLow: 156,
      easyHrHigh: 168,
    });
    const match = matchActivityToSession(activity({
      date: "2026-07-29",
      sport: "running",
      name: "Morning Run",
      minutes: 34,
    }), sessions);

    assert.equal(match.session?.id, "2026-07-29:easy");
    assert.ok((match.confidence ?? 0) >= AUTO_ACTIVITY_MATCH_MIN_CONFIDENCE);
  });

  it("recognizes common functional training labels as HYROX-compatible", () => {
    for (const sport of ["functional", "HIIT", "strength", "weight training"]) {
      const match = matchActivityToSession(activity({
        date: "2026-07-25",
        sport,
        name: sport,
        minutes: 60,
      }), week());
      assert.equal(match.session?.id, "2026-07-25:hyrox", sport);
    }
  });

  it("does not force an unrelated activity into the day's plan", () => {
    const match = matchActivityToSession(activity({
      date: "2026-07-25",
      sport: "cycling",
      name: "Morning Ride",
      minutes: 60,
    }), week());

    assert.equal(match.session, null);
    assert.equal(match.confidence, null);
  });

  it("leaves multiple compatible same-day run slots for manual review", () => {
    const easy = week().find((session) => session.id === "2026-07-22:easy");
    assert.ok(easy);
    const quality: PlannedSession = {
      ...easy,
      id: "2026-07-22:quality",
      kind: "quality",
      title: "Evening tempo",
    };
    const match = matchActivityToSession(activity({
      date: "2026-07-22",
      sport: "running",
      name: "Evening Run",
      minutes: 30,
    }), [easy, quality]);

    assert.equal(match.session, null);
    assert.equal(match.candidateCount, 2);
  });
});

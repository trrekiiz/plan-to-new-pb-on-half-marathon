import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  activityRecordForServerMatch,
  matchServerActivityToSessions,
  serverMatchEligibility,
  stravaAutoMatchInput,
  type ServerAutoMatchInput,
} from "../api/_lib/activity-auto-match.ts";
import { summarizeStravaActivity } from "../api/_lib/strava-activity.ts";
import { buildWeekSessions } from "../src/lib/training-plan.ts";

function runningInput(
  activityDate = "2026-07-25",
): ServerAutoMatchInput {
  const summary = summarizeStravaActivity({
    id: 101,
    name: "Morning Run",
    type: "Run",
    sport_type: "Run",
    start_date: `${activityDate}T00:00:00.000+07:00`,
    moving_time: 3_600,
    elapsed_time: 3_700,
    distance: 8_000,
  }, {}, [], {
    hrMax: 209,
    ltHr: 192,
    ltPower: 299,
  });
  return {
    id: "58e63a5f-2977-4914-8927-f4148665595c",
    source: "strava",
    externalActivityId: "101",
    canonicalActivityDate: activityDate,
    name: "Morning Run",
    summary,
    plannedSessionId: null,
    autoMatchDismissedAt: null,
    deletedAt: null,
  };
}

describe("server activity auto-matching", () => {
  it("uses persisted Strava activity_date as canonical plan identity", () => {
    const input = runningInput("2026-07-25");
    input.summary = { ...input.summary, activityDate: "2026-07-24" };

    const parsed = stravaAutoMatchInput({
      id: input.id,
      strava_activity_id: 101,
      activity_date: input.canonicalActivityDate,
      name: input.name,
      summary: input.summary,
      planned_session_id: null,
      auto_match_dismissed_at: null,
      deleted_at: null,
    });
    assert.ok(parsed);
    assert.equal(
      activityRecordForServerMatch(parsed).summary?.activityDate,
      "2026-07-25",
    );
  });

  it("never auto-matches pre-plan, linked, dismissed, or deleted rows", () => {
    assert.equal(serverMatchEligibility(runningInput("2026-07-19")), false);
    assert.equal(serverMatchEligibility({
      ...runningInput(),
      plannedSessionId: "2026-07-25:long",
    }), false);
    assert.equal(serverMatchEligibility({
      ...runningInput(),
      autoMatchDismissedAt: "2026-07-29T00:00:00.000Z",
    }), false);
    assert.equal(serverMatchEligibility({
      ...runningInput(),
      deletedAt: "2026-07-29T00:00:00.000Z",
    }), false);
  });

  it("respects the activity week's HYROX preference", () => {
    const input = runningInput("2026-07-25");
    const saturdayHyrox = matchServerActivityToSessions(
      input,
      buildWeekSessions({ weekStart: "2026-07-20", hyroxDay: "sat" }),
    );
    const sundayHyrox = matchServerActivityToSessions(
      input,
      buildWeekSessions({ weekStart: "2026-07-20", hyroxDay: "sun" }),
    );

    assert.equal(saturdayHyrox.session, null);
    assert.equal(sundayHyrox.session?.id, "2026-07-25:long");
    assert.ok((sundayHyrox.confidence ?? 0) >= 95);
  });
});

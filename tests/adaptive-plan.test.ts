import assert from "node:assert/strict";
import test from "node:test";
import {
  applyAdaptivePlan,
  buildAdaptivePlanProposal,
} from "../src/lib/adaptive-plan";
import { buildWeekSessions, type PlannedSession } from "../src/lib/training-plan";
import type { ActivityRecord } from "../src/types/activity";
import type { DailyReadiness } from "../src/types/readiness";
import type { AthleteMetrics, CheckIn, TrainingSessionId } from "../src/types/training";

const metrics: AthleteMetrics = {
  measuredAt: "2026-06-10",
  source: "Garmin Threshold",
  vo2Max: 41,
  hrMax: 209,
  ltHr: 192,
  ltPaceSeconds: 353,
  ltPower: 299,
  weightKg: 74,
};

function weekSessions() {
  return buildWeekSessions({
    weekStart: "2026-07-27",
    hyroxDay: "sat",
    easyHrLow: 156,
    easyHrHigh: 168,
  });
}

function readiness(overrides: Partial<DailyReadiness> = {}): DailyReadiness {
  return {
    id: "readiness-1",
    readinessDate: "2026-07-29",
    readinessScore: 82,
    readinessLabel: "high",
    sleepScore: 80,
    recoveryHours: 8,
    hrvStatus: "balanced",
    acuteLoadStatus: "optimal",
    sleepHistoryStatus: "good",
    stressHistoryStatus: "balanced",
    energy: 4,
    legSoreness: 1,
    workStress: 2,
    pain: false,
    illness: false,
    notes: "",
    source: "manual",
    confirmedAt: "2026-07-29T00:15:00.000Z",
    ...overrides,
  };
}

function checkIn(
  plannedFor: string,
  overrides: Partial<CheckIn> = {},
): CheckIn {
  const workoutKind = "easy" as const;
  return {
    sessionId: `${plannedFor}:${workoutKind}` as TrainingSessionId,
    plannedFor: plannedFor as CheckIn["plannedFor"],
    workoutKind,
    rpe: 3,
    soreness: 1,
    sleep: "7.5",
    pain: false,
    note: "",
    actualMinutes: "30",
    distanceKm: "4.5",
    completedAt: `${plannedFor}T12:00:00.000Z`,
    ...overrides,
  };
}

function activity({
  id,
  date,
  linkedKind = "easy",
  edwardsLoad = 80,
  easyPercent = 72,
  aboveEasyPercent = 10,
  recordedHeartRateSeconds = 2_400,
}: {
  id: string;
  date: string;
  linkedKind?: "easy" | "long" | "quality" | "hyrox";
  edwardsLoad?: number;
  easyPercent?: number;
  aboveEasyPercent?: number;
  recordedHeartRateSeconds?: number;
}): ActivityRecord {
  return {
    id,
    name: `${id}.fit`,
    size: 1_024,
    uploadedAt: `${date}T12:00:00.000Z`,
    processedAt: `${date}T12:01:00.000Z`,
    status: "ready",
    fileType: "fit",
    linkedSessionId: `${date}:${linkedKind}`,
    summary: {
      schemaVersion: 1,
      analyzerVersion: "activity-parser-v1",
      sourceSha256: id.padEnd(64, "0").slice(0, 64),
      sourceFormat: "fit",
      thresholds: { hrMax: 209, ltHr: 192, ltPower: 299, vt1Hr: null },
      name: id,
      startTime: `${date}T12:00:00.000Z`,
      activityDate: date,
      timeZone: "Asia/Bangkok",
      sport: "running",
      subSport: null,
      durationSeconds: 2_400,
      elapsedSeconds: 2_400,
      movingSeconds: 2_400,
      distanceMeters: 6_000,
      averagePaceSecondsPerKm: 400,
      heartRate: { average: 160, maximum: 175 },
      power: { average: 230, maximum: 300, normalized: 235 },
      cadence: { average: 172, maximum: 180 },
      elevation: { ascentMeters: 10, descentMeters: 10, minimumMeters: 0, maximumMeters: 10 },
      calories: 400,
      aerobicTrainingEffect: 2.5,
      anaerobicTrainingEffect: 0,
      heartRateZones: { basis: "lthr", threshold: 192, recordedSeconds: 2_400, zones: [] },
      powerZones: { basis: "lt_power", threshold: 299, recordedSeconds: 2_400, zones: [] },
      analysis: {
        recordedHeartRateSeconds,
        easyHeartRateRange: { min: 156, max: 168 },
        easyHeartRateSeconds: 1_700,
        easyHeartRatePercent: easyPercent,
        aboveEasyHeartRateSeconds: 240,
        aboveEasyHeartRatePercent: aboveEasyPercent,
        recordedPowerSeconds: 2_400,
        easyPowerRange: { min: 209, max: 236 },
        easyPowerSeconds: 1_600,
        easyPowerPercent: 67,
        heartRateDrift: {
          percent: 4,
          basis: "speed",
          firstHalf: { averageHeartRate: 158, averageOutput: 2.5 },
          secondHalf: { averageHeartRate: 162, averageOutput: 2.5 },
        },
        edwards: {
          hrMax: 209,
          recordedSeconds: 2_400,
          load: edwardsLoad,
          zones: [],
        },
      },
      laps: [],
      samples: [],
      sampleCount: 100,
      device: { manufacturer: "Garmin", product: "Forerunner", serialNumber: null },
      warnings: [],
    },
  };
}

test("high-load FIT data reduces the next mutable run and never rewrites past sessions", () => {
  const sessions = weekSessions();
  const proposal = buildAdaptivePlanProposal({
    sessions,
    activities: [activity({
      id: "high-load",
      date: "2026-07-28",
      edwardsLoad: 260,
      aboveEasyPercent: 55,
    })],
    checkIns: {},
    readinessHistory: [],
    metrics,
    today: "2026-07-29",
  });

  assert.equal(proposal.actionable, true);
  assert.equal(proposal.changes.length, 1);
  assert.equal(proposal.changes[0].sessionId, "2026-07-29:easy");
  assert.equal(proposal.changes[0].after.durationMinutes, 22);
  assert.ok(proposal.reasons.some((reason) => reason.code === "easy_too_hard"));
  assert.deepEqual(proposal.ignoredPastSessionIds, [
    "2026-07-27:rest",
    "2026-07-28:easy",
  ]);

  const applied = applyAdaptivePlan(sessions, proposal);
  assert.equal(applied.find((session) => session.id === "2026-07-29:easy")?.adaptation?.decision, "reduce");
  assert.equal(applied.find((session) => session.id === "2026-07-28:easy")?.adaptation, undefined);
});

test("a high-load Saturday caps the conditional Sunday long run at recovery volume", () => {
  const sessions = buildWeekSessions({
    weekStart: "2026-11-02",
    hyroxDay: "sat",
    easyHrLow: 156,
    easyHrHigh: 168,
  });
  const proposal = buildAdaptivePlanProposal({
    sessions,
    activities: [activity({
      id: "high-load-hyrox",
      date: "2026-11-07",
      linkedKind: "hyrox",
      edwardsLoad: 260,
      aboveEasyPercent: 55,
    })],
    checkIns: {},
    readinessHistory: [],
    metrics,
    today: "2026-11-08",
  });

  assert.equal(proposal.changes.length, 1);
  assert.equal(proposal.changes[0].sessionId, "2026-11-08:long");
  assert.equal(proposal.changes[0].decision, "deintensify");
  assert.equal(proposal.changes[0].after.durationMinutes, 60);
  assert.deepEqual(proposal.changes[0].after.durationRangeMinutes, [45, 60]);
  assert.deepEqual(proposal.changes[0].after.rpeRange, [2, 3]);
  assert.equal(proposal.changes[0].after.execution, "optional");
});

test("above-Easy percentage is ignored when heart-rate coverage is too sparse", () => {
  const proposal = buildAdaptivePlanProposal({
    sessions: weekSessions(),
    activities: [activity({
      id: "sparse-heart-rate",
      date: "2026-07-28",
      edwardsLoad: 80,
      aboveEasyPercent: 90,
      recordedHeartRateSeconds: 240,
    })],
    checkIns: {},
    readinessHistory: [],
    metrics,
    today: "2026-07-29",
  });

  assert.equal(proposal.actionable, false);
  assert.equal(proposal.reasons.some((reason) => reason.code === "easy_too_hard"), false);
});

test("pain creates a safety skip for the next run but keeps HYROX and race identities locked", () => {
  const sessions = weekSessions();
  const proposal = buildAdaptivePlanProposal({
    sessions,
    activities: [],
    checkIns: {},
    readinessHistory: [readiness({ pain: true, readinessScore: 90 })],
    metrics,
    today: "2026-07-29",
  });

  assert.equal(proposal.safetyLocked, true);
  assert.equal(proposal.confidence, 96);
  assert.equal(proposal.changes[0].sessionId, "2026-07-29:easy");
  assert.equal(proposal.changes[0].after.execution, "skip");
  assert.equal(proposal.changes.some((change) => change.sessionId.endsWith(":hyrox")), false);
});

test("pain can safety-hold today's structurally locked HYROX without changing its identity", () => {
  const proposal = buildAdaptivePlanProposal({
    sessions: weekSessions(),
    activities: [],
    checkIns: {},
    readinessHistory: [readiness({
      readinessDate: "2026-08-01",
      confirmedAt: "2026-08-01T00:15:00.000Z",
      pain: true,
    })],
    metrics,
    today: "2026-08-01",
  });

  assert.equal(proposal.safetyLocked, true);
  assert.equal(proposal.horizonEnd, "2026-08-02");
  assert.equal(proposal.changes[0]?.sessionId, "2026-08-01:hyrox");
  assert.equal(proposal.changes[0]?.after.execution, "skip");
});

test("long-run progression needs repeated controlled work, supportive check-ins, and high readiness", () => {
  const sessions = weekSessions();
  const proposal = buildAdaptivePlanProposal({
    sessions,
    activities: [
      activity({ id: "easy-a", date: "2026-07-10" }),
      activity({ id: "easy-b", date: "2026-07-17" }),
      activity({ id: "easy-c", date: "2026-07-24", linkedKind: "long" }),
    ],
    checkIns: [
      checkIn("2026-07-17"),
      checkIn("2026-07-24", {
        sessionId: "2026-07-24:long" as TrainingSessionId,
        workoutKind: "long",
      }),
    ],
    readinessHistory: [readiness()],
    metrics,
    today: "2026-07-29",
  });

  assert.equal(proposal.actionable, true);
  assert.equal(proposal.changes.length, 1);
  assert.equal(proposal.changes[0].sessionId, "2026-08-02:long");
  assert.equal(proposal.changes[0].decision, "progress");
  assert.equal(proposal.changes[0].before.durationMinutes, 40);
  assert.equal(proposal.changes[0].after.durationMinutes, 42);
});

test("an unlocked quality day next to locked HYROX is converted to easy effort", () => {
  const sessions = weekSessions().map((session): PlannedSession => {
    if (session.id !== "2026-07-31:easy") return session;
    return {
      ...session,
      id: "2026-07-31:quality",
      kind: "quality",
      title: "Tempo",
      prescription: {
        ...session.prescription,
        rpeRange: [6, 8],
      },
    };
  });
  const proposal = buildAdaptivePlanProposal({
    sessions,
    activities: [],
    checkIns: {},
    readinessHistory: [readiness()],
    metrics,
    today: "2026-07-29",
  });

  const change = proposal.changes.find((item) => item.sessionId === "2026-07-31:quality");
  assert.equal(change?.decision, "deintensify");
  assert.deepEqual(change?.after.rpeRange, [2, 3]);
  assert.ok(change?.reasons.some((reason) => reason.code === "hard_day_spacing"));
});

test("one positive activity is monitoring data, not permission to progress", () => {
  const proposal = buildAdaptivePlanProposal({
    sessions: weekSessions(),
    activities: [activity({ id: "only-one", date: "2026-07-28" })],
    checkIns: {},
    readinessHistory: [readiness()],
    metrics,
    today: "2026-07-29",
  });

  assert.equal(proposal.actionable, false);
  assert.equal(proposal.changes.length, 0);
  assert.ok(proposal.missingInputs.includes("Easy/Long ที่เข้าเกณฑ์อีก 2 ครั้ง"));
  assert.match(proposal.baseFingerprint, /^[0-9a-f]{64}$/);
  assert.match(proposal.inputFingerprint, /^[0-9a-f]{64}$/);
});

test("new evidence changes the recommendation identity without invalidating the accepted base plan", () => {
  const shared = {
    sessions: weekSessions(),
    checkIns: {},
    readinessHistory: [readiness()],
    metrics,
    today: "2026-07-29" as const,
  };
  const before = buildAdaptivePlanProposal({ ...shared, activities: [] });
  const after = buildAdaptivePlanProposal({
    ...shared,
    activities: [activity({ id: "new-evidence", date: "2026-07-28" })],
  });

  assert.equal(before.baseFingerprint, after.baseFingerprint);
  assert.notEqual(before.inputFingerprint, after.inputFingerprint);
  assert.notEqual(before.recommendationKey, after.recommendationKey);
});

test("sync and same-session confirmation stay stable, while source, actual, and session identity changes do not", () => {
  const shared = {
    sessions: weekSessions(),
    checkIns: {},
    readinessHistory: [readiness()],
    metrics,
    today: "2026-07-29" as const,
  };
  const original = activity({ id: "stable-evidence", date: "2026-07-28" });
  const initial = buildAdaptivePlanProposal({ ...shared, activities: [original] });

  const resynced = structuredClone(original);
  resynced.processedAt = "2026-07-29T15:30:00.000Z";
  resynced.uploadedAt = "2026-07-29T15:30:00.000Z";
  const afterTimestampOnlySync = buildAdaptivePlanProposal({
    ...shared,
    activities: [resynced],
  });

  assert.equal(afterTimestampOnlySync.inputFingerprint, initial.inputFingerprint);
  assert.equal(afterTimestampOnlySync.recommendationKey, initial.recommendationKey);

  const changedSource = structuredClone(resynced);
  changedSource.summary!.sourceSha256 = "f".repeat(64);
  const afterSourceChange = buildAdaptivePlanProposal({
    ...shared,
    activities: [changedSource],
  });
  assert.notEqual(afterSourceChange.recommendationKey, initial.recommendationKey);

  const changedActual = structuredClone(resynced);
  changedActual.summary!.distanceMeters += 500;
  const afterActualChange = buildAdaptivePlanProposal({
    ...shared,
    activities: [changedActual],
  });
  assert.notEqual(afterActualChange.recommendationKey, initial.recommendationKey);

  const changedAnalysis = structuredClone(resynced);
  changedAnalysis.summary!.analysis.edwards.load += 25;
  const afterAnalysisChange = buildAdaptivePlanProposal({
    ...shared,
    activities: [changedAnalysis],
  });
  assert.notEqual(afterAnalysisChange.recommendationKey, initial.recommendationKey);

  const suggestedOnly = structuredClone(resynced);
  suggestedOnly.linkedSessionId = null;
  suggestedOnly.suggestedSessionId = "2026-07-28:easy";
  suggestedOnly.matchConfidence = 95;
  const beforeConfirmedLink = buildAdaptivePlanProposal({
    ...shared,
    activities: [suggestedOnly],
  });
  const confirmedLink = structuredClone(suggestedOnly);
  confirmedLink.linkedSessionId = "2026-07-28:easy";
  const afterConfirmedLink = buildAdaptivePlanProposal({
    ...shared,
    activities: [confirmedLink],
  });

  assert.equal(afterConfirmedLink.recommendationKey, beforeConfirmedLink.recommendationKey);

  const changedSession = structuredClone(confirmedLink);
  changedSession.linkedSessionId = "2026-07-28:quality";
  const afterSessionChange = buildAdaptivePlanProposal({
    ...shared,
    activities: [changedSession],
  });

  assert.notEqual(afterSessionChange.recommendationKey, beforeConfirmedLink.recommendationKey);
});

test("future and stale-threshold activities cannot change the adaptive plan", () => {
  const future = activity({
    id: "future-load",
    date: "2026-07-30",
    edwardsLoad: 300,
    aboveEasyPercent: 70,
  });
  const stale = activity({
    id: "stale-load",
    date: "2026-07-28",
    edwardsLoad: 300,
    aboveEasyPercent: 70,
  });
  stale.summary!.thresholds.hrMax = 208;

  const proposal = buildAdaptivePlanProposal({
    sessions: weekSessions(),
    activities: [future, stale],
    checkIns: {},
    readinessHistory: [],
    metrics,
    today: "2026-07-29",
  });

  assert.equal(proposal.actionable, false);
  assert.equal(proposal.sourceActivityIds.length, 0);
  assert.ok(proposal.missingInputs.includes("กิจกรรมที่รอวิเคราะห์ด้วย Threshold ปัจจุบัน 1 รายการ"));
});

test("an explicit lock prevents that session from being rewritten", () => {
  const lockedId = "2026-07-29:easy";
  const proposal = buildAdaptivePlanProposal({
    sessions: weekSessions(),
    activities: [],
    checkIns: {},
    readinessHistory: [readiness({ readinessScore: 35, energy: 1 })],
    metrics,
    today: "2026-07-29",
    lockedSessionIds: [lockedId],
  });

  assert.equal(proposal.changes.some((change) => change.sessionId === lockedId), false);
  assert.equal(proposal.changes[0]?.sessionId, "2026-07-31:easy");
});

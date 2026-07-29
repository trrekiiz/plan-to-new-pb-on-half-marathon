import test from "node:test";
import assert from "node:assert/strict";
import { getActivityFeedback } from "../src/lib/activity-feedback.ts";
import type { ActivitySummary } from "../src/types/activity.ts";

function activitySummary(overrides: Partial<ActivitySummary> = {}): ActivitySummary {
  return {
    schemaVersion: 1,
    analyzerVersion: "activity-parser-v1",
    sourceSha256: "a".repeat(64),
    sourceFormat: "fit",
    thresholds: {
      hrMax: 209,
      ltHr: 192,
      ltPower: 299,
      vt1Hr: null,
    },
    name: "Morning Run",
    startTime: "2026-07-25T00:00:00.000Z",
    activityDate: "2026-07-25",
    timeZone: "Asia/Bangkok",
    sport: "running",
    subSport: "generic",
    durationSeconds: 2100,
    elapsedSeconds: 2100,
    movingSeconds: 2080,
    distanceMeters: 5000,
    averagePaceSecondsPerKm: 420,
    heartRate: { average: 158, maximum: 166 },
    power: { average: 210, maximum: 244, normalized: 216 },
    cadence: { average: 174, maximum: 182 },
    elevation: {
      ascentMeters: 8,
      descentMeters: 8,
      minimumMeters: 3,
      maximumMeters: 11,
    },
    calories: 350,
    aerobicTrainingEffect: 2.1,
    anaerobicTrainingEffect: 0,
    heartRateZones: {
      basis: "lthr",
      threshold: 192,
      recordedSeconds: 2050,
      zones: [],
    },
    powerZones: {
      basis: "lt_power",
      threshold: 299,
      recordedSeconds: 2050,
      zones: [],
    },
    analysis: {
      recordedHeartRateSeconds: 2050,
      easyHeartRateRange: { min: 156, max: 168 },
      easyHeartRateSeconds: 1700,
      easyHeartRatePercent: 82.9,
      aboveEasyHeartRateSeconds: 120,
      aboveEasyHeartRatePercent: 5.9,
      recordedPowerSeconds: 2050,
      easyPowerRange: { min: 209, max: 236 },
      easyPowerSeconds: 1600,
      easyPowerPercent: 78,
      heartRateDrift: null,
      edwards: {
        hrMax: 209,
        recordedSeconds: 2050,
        load: 74,
        zones: [],
      },
    },
    laps: [],
    samples: [],
    sampleCount: 2050,
    device: {
      manufacturer: "garmin",
      product: "fr965",
      serialNumber: null,
    },
    warnings: [],
    ...overrides,
  };
}

test("recognizes an easy run that stayed inside the target", () => {
  const feedback = getActivityFeedback(activitySummary(), "easy");
  assert.equal(feedback.level, "on_target");
  assert.match(feedback.title, /Easy Run/);
});

test("does not call an easy run on target when too much time is above the cap", () => {
  const summary = activitySummary({
    analysis: {
      ...activitySummary().analysis,
      easyHeartRateSeconds: 900,
      easyHeartRatePercent: 43.9,
      aboveEasyHeartRateSeconds: 720,
      aboveEasyHeartRatePercent: 35.1,
    },
  });
  const feedback = getActivityFeedback(summary, "easy");
  assert.equal(feedback.level, "caution");
  assert.match(feedback.body, /เหนือ Easy HR 35%/);
});

test("treats a high-load HYROX activity as a recovery gate", () => {
  const base = activitySummary();
  const summary = activitySummary({
    sport: "training",
    subSport: "cardioTraining",
    distanceMeters: 0,
    averagePaceSecondsPerKm: null,
    analysis: {
      ...base.analysis,
      edwards: { ...base.analysis.edwards, load: 260 },
    },
  });
  const feedback = getActivityFeedback(summary, "hyrox");
  assert.equal(feedback.level, "high_load");
  assert.match(feedback.action, /RPE/);
});

test("asks for subjective data when heart-rate coverage is insufficient", () => {
  const base = activitySummary();
  const summary = activitySummary({
    analysis: {
      ...base.analysis,
      recordedHeartRateSeconds: 100,
    },
  });
  const feedback = getActivityFeedback(summary, "easy");
  assert.equal(feedback.level, "needs_data");
});

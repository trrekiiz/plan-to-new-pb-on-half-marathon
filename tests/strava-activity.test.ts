import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  rawActivityFromStrava,
  STRAVA_FIT_ONLY_DATA_WARNING,
  stravaActivitySourceHash,
  summarizeStravaActivity,
  type StravaActivityStreams,
  type StravaDetailedActivity,
  type StravaLap,
} from "../api/_lib/strava-activity.ts";
import type { ActivityThresholds } from "../src/types/activity.ts";

const thresholds: ActivityThresholds = {
  hrMax: 209,
  ltHr: 192,
  ltPower: 299,
  vt1Hr: null,
};

const activity: StravaDetailedActivity = {
  id: "12345678901234567",
  name: "Morning Run",
  type: "Run",
  sport_type: "Run",
  start_date: "2026-07-25T00:00:00.000Z",
  moving_time: 30,
  elapsed_time: 40,
  distance: 180,
  total_elevation_gain: 8,
  calories: 42,
  device_name: "Garmin Forerunner 965",
};

const streams: StravaActivityStreams = {
  time: { data: [0, 10, 20, 30], resolution: "high", series_type: "time" },
  distance: { data: [0, 50, 110, 180] },
  heartrate: { data: [140, 150, 160, 170] },
  watts: { data: [200, 210, 220, 230] },
  cadence: { data: [84, 85, 86, 87] },
  altitude: { data: [10, 14, 13, 18] },
  velocity_smooth: { data: [5, 5, 6, 7] },
  moving: { data: [true, true, true, true] },
};

const laps: StravaLap[] = [
  {
    lap_index: 1,
    start_date: "2026-07-25T00:00:00.000Z",
    start_index: 0,
    end_index: 1,
    moving_time: 15,
    elapsed_time: 20,
    distance: 90,
    average_heartrate: 145,
    max_heartrate: 150,
    average_cadence: 84.5,
    total_elevation_gain: 3,
  },
  {
    lap_index: 2,
    start_date: "2026-07-25T00:00:15.000Z",
    start_index: 2,
    end_index: 3,
    moving_time: 15,
    elapsed_time: 20,
    distance: 90,
    average_heartrate: 165,
    max_heartrate: 170,
    average_cadence: 86.5,
    total_elevation_gain: 5,
  },
];

describe("Strava activity conversion", () => {
  it("aligns stream indexes to start_date plus Strava time offsets", () => {
    const raw = rawActivityFromStrava(activity, {
      time: { data: [0, 7.5, 20] },
      distance: { data: [0, 40, 110] },
      heartrate: { data: [140, 151] },
    });

    assert.deepEqual(
      raw.samples.map((sample) => sample.timestampMs),
      [
        Date.parse("2026-07-25T00:00:00.000Z"),
        Date.parse("2026-07-25T00:00:07.500Z"),
        Date.parse("2026-07-25T00:00:20.000Z"),
      ],
    );
    assert.deepEqual(raw.samples.map((sample) => sample.distanceMeters), [0, 40, 110]);
    assert.deepEqual(raw.samples.map((sample) => sample.heartRate), [140, 151, null]);
    assert.match(raw.warnings?.join(" ") ?? "", /stream lengths differ/i);
  });

  it("maps HR, power, running cadence, distance, and device metadata into RawActivity", () => {
    const raw = rawActivityFromStrava({
      ...activity,
      average_heartrate: 155,
      max_heartrate: 170,
      average_watts: 215,
      max_watts: 240,
      weighted_average_watts: 222,
      average_cadence: 85.5,
    }, streams);

    assert.equal(raw.sourceFormat, "strava");
    assert.equal(raw.sport, "running");
    assert.equal(raw.distanceMeters, 180);
    assert.equal(raw.averageHeartRate, 155);
    assert.equal(raw.maximumHeartRate, 170);
    assert.equal(raw.averagePower, 215);
    assert.equal(raw.maximumPower, 240);
    assert.equal(raw.normalizedPower, 222);
    assert.equal(raw.averageCadenceSpm, 171);
    assert.equal(raw.maximumCadenceSpm, 174);
    assert.equal(raw.samples[0].cadenceSpm, 168);
    assert.deepEqual(raw.device, {
      manufacturer: null,
      product: "Garmin Forerunner 965",
      serialNumber: null,
    });
    assert.ok(raw.warnings?.includes(STRAVA_FIT_ONLY_DATA_WARNING));
  });

  it("converts Strava laps and derives lap power from indexed streams", () => {
    const raw = rawActivityFromStrava(activity, streams, laps);

    assert.equal(raw.laps?.length, 2);
    assert.deepEqual(raw.laps?.[0], {
      index: 1,
      startOffsetSeconds: 0,
      durationSeconds: 15,
      elapsedSeconds: 20,
      distanceMeters: 90,
      averagePaceSecondsPerKm: 166.7,
      averageHeartRate: 145,
      maximumHeartRate: 150,
      averagePower: 205,
      maximumPower: 210,
      averageCadenceSpm: 169,
      ascentMeters: 3,
      descentMeters: null,
    });
    assert.equal(raw.laps?.[1].startOffsetSeconds, 15);
    assert.equal(raw.laps?.[1].averagePower, 225);
    assert.equal(raw.laps?.[1].maximumPower, 230);
  });

  it("uses the common analyzer and produces a stable Strava source hash", () => {
    const summary = summarizeStravaActivity(activity, streams, laps, thresholds);
    const sameRaw = rawActivityFromStrava({ ...activity }, { ...streams }, [...laps]);
    const changedRaw = rawActivityFromStrava({ ...activity, name: "Evening Run" }, streams, laps);

    assert.equal(summary.schemaVersion, 1);
    assert.equal(summary.analyzerVersion, "activity-parser-v1");
    assert.equal(summary.sourceFormat, "strava");
    assert.equal(summary.sourceSha256.length, 64);
    assert.equal(
      summary.sourceSha256,
      stravaActivitySourceHash(activity.id, sameRaw),
    );
    assert.notEqual(
      summary.sourceSha256,
      stravaActivitySourceHash(activity.id, changedRaw),
    );
    assert.equal(summary.activityDate, "2026-07-25");
    assert.equal(summary.durationSeconds, 30);
    assert.equal(summary.elapsedSeconds, 40);
    assert.equal(summary.movingSeconds, 30);
    assert.equal(summary.distanceMeters, 180);
    assert.equal(summary.averagePaceSecondsPerKm, 166.7);
    assert.deepEqual(summary.heartRate, { average: 150, maximum: 170 });
    assert.deepEqual(summary.power, { average: 210, maximum: 230, normalized: null });
    assert.deepEqual(summary.cadence, { average: 170, maximum: 174 });
    assert.equal(summary.sampleCount, 4);
    assert.equal(summary.analysis.recordedHeartRateSeconds, 30);
    assert.equal(summary.laps.length, 2);
    assert.ok(summary.warnings.includes(STRAVA_FIT_ONLY_DATA_WARNING));
  });

  it("keeps activity aggregates but warns when time streams cannot reconstruct zones", () => {
    const summary = summarizeStravaActivity({
      ...activity,
      average_heartrate: 155,
      max_heartrate: 170,
      average_watts: 215,
      max_watts: 240,
    }, {}, [], thresholds);

    assert.deepEqual(summary.heartRate, { average: 155, maximum: 170 });
    assert.deepEqual(summary.power, { average: 215, maximum: 240, normalized: null });
    assert.equal(summary.sampleCount, 0);
    assert.equal(summary.heartRateZones.recordedSeconds, 0);
    assert.match(summary.warnings.join(" "), /time stream is unavailable/i);
    assert.ok(summary.warnings.includes(STRAVA_FIT_ONLY_DATA_WARNING));
  });
});

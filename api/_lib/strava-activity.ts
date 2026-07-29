import { createHash } from "node:crypto";
import type {
  ActivityLap,
  ActivitySummary,
  ActivityThresholds,
} from "../../src/types/activity";
import {
  finiteNumber,
  nonNegativeNumber,
  normalizeCadence,
  normalizeSport,
  paceSecondsPerKm,
  parseDate,
  positiveNumber,
  round,
  summarizeActivity,
  type RawActivity,
  type RawActivitySample,
} from "./activity-summary.js";

export const STRAVA_CONVERTER_VERSION = "strava-activity-v1" as const;
export const STRAVA_FIT_ONLY_DATA_WARNING =
  "Strava does not expose FIT-only aerobic/anaerobic training effect or device serial number; those values are unavailable.";

export type StravaDetailedActivity = {
  id: number | string;
  name?: string | null;
  type?: string | null;
  sport_type?: string | null;
  start_date: string;
  distance?: number | null;
  moving_time?: number | null;
  elapsed_time?: number | null;
  total_elevation_gain?: number | null;
  average_heartrate?: number | null;
  max_heartrate?: number | null;
  average_watts?: number | null;
  max_watts?: number | null;
  weighted_average_watts?: number | null;
  average_cadence?: number | null;
  calories?: number | null;
  device_name?: string | null;
};

export type StravaLap = {
  lap_index?: number | null;
  start_date?: string | null;
  start_index?: number | null;
  end_index?: number | null;
  moving_time?: number | null;
  elapsed_time?: number | null;
  distance?: number | null;
  average_heartrate?: number | null;
  max_heartrate?: number | null;
  average_watts?: number | null;
  max_watts?: number | null;
  average_cadence?: number | null;
  total_elevation_gain?: number | null;
};

export type StravaStream<T> = {
  data: T[];
  original_size?: number;
  resolution?: "low" | "medium" | "high" | string;
  series_type?: "distance" | "time" | string;
};

export type StravaActivityStreams = {
  time?: StravaStream<number> | null;
  distance?: StravaStream<number> | null;
  heartrate?: StravaStream<number> | null;
  watts?: StravaStream<number> | null;
  cadence?: StravaStream<number> | null;
  altitude?: StravaStream<number> | null;
  velocity_smooth?: StravaStream<number> | null;
  moving?: StravaStream<boolean> | null;
};

export function rawActivityFromStrava(
  activity: StravaDetailedActivity,
  streams: StravaActivityStreams,
  laps: StravaLap[] = [],
): RawActivity {
  const startTime = parseDate(activity.start_date);
  if (!startTime) throw new Error("Strava activity has no valid start_date");

  const sport = normalizeSport(activity.sport_type ?? activity.type ?? "unknown");
  const samples = stravaSamples(startTime, sport, streams);
  const warnings = stravaWarnings(streams);

  return {
    sourceFormat: "strava",
    name: textValue(activity.name),
    startTime,
    sport,
    subSport: textValue(activity.sport_type ?? activity.type),
    durationSeconds: positiveNumber(activity.moving_time) ?? positiveNumber(activity.elapsed_time),
    elapsedSeconds: positiveNumber(activity.elapsed_time) ?? positiveNumber(activity.moving_time),
    movingSeconds: nonNegativeNumber(activity.moving_time),
    distanceMeters: nonNegativeNumber(activity.distance),
    averageHeartRate: finiteNumber(activity.average_heartrate),
    maximumHeartRate: finiteNumber(activity.max_heartrate),
    averagePower: finiteNumber(activity.average_watts),
    maximumPower: finiteNumber(activity.max_watts),
    normalizedPower: finiteNumber(activity.weighted_average_watts),
    averageCadenceSpm: normalizeCadence(activity.average_cadence, sport),
    maximumCadenceSpm: maximumStreamValue(streams.cadence, (value) => normalizeCadence(value, sport)),
    ascentMeters: finiteNumber(activity.total_elevation_gain),
    descentMeters: null,
    calories: finiteNumber(activity.calories),
    aerobicTrainingEffect: null,
    anaerobicTrainingEffect: null,
    laps: stravaLaps(laps, streams, startTime, sport),
    samples,
    device: {
      manufacturer: null,
      product: textValue(activity.device_name),
      serialNumber: null,
    },
    warnings,
  };
}

export function summarizeStravaActivity(
  activity: StravaDetailedActivity,
  streams: StravaActivityStreams,
  laps: StravaLap[],
  thresholds: ActivityThresholds,
): ActivitySummary {
  const raw = rawActivityFromStrava(activity, streams, laps);
  return summarizeActivity(raw, thresholds, stravaActivitySourceHash(activity.id, raw));
}

export function stravaActivitySourceHash(activityId: number | string, raw: RawActivity): string {
  const canonical = canonicalJson({
    converterVersion: STRAVA_CONVERTER_VERSION,
    provider: "strava",
    activityId: String(activityId),
    activity: raw,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function stravaSamples(startTime: Date, sport: string, streams: StravaActivityStreams): RawActivitySample[] {
  const times = streamData(streams.time);
  const distances = streamData(streams.distance);
  const heartRates = streamData(streams.heartrate);
  const watts = streamData(streams.watts);
  const cadences = streamData(streams.cadence);
  const altitudes = streamData(streams.altitude);
  const velocities = streamData(streams.velocity_smooth);
  const samples: RawActivitySample[] = [];

  for (let index = 0; index < times.length; index += 1) {
    const offsetSeconds = nonNegativeNumber(times[index]);
    if (offsetSeconds === null) continue;
    samples.push({
      timestampMs: startTime.getTime() + offsetSeconds * 1000,
      distanceMeters: nonNegativeNumber(distances[index]),
      heartRate: finiteNumber(heartRates[index]),
      power: finiteNumber(watts[index]),
      cadenceSpm: normalizeCadence(cadences[index], sport),
      altitudeMeters: finiteNumber(altitudes[index]),
      speedMetersPerSecond: nonNegativeNumber(velocities[index]),
    });
  }

  return samples;
}

function stravaLaps(
  laps: StravaLap[],
  streams: StravaActivityStreams,
  activityStart: Date,
  sport: string,
): ActivityLap[] {
  let cumulativeElapsedSeconds = 0;
  return laps.map((lap, arrayIndex) => {
    const startIndex = integerAtLeast(lap.start_index, 0);
    const endIndex = integerAtLeast(lap.end_index, startIndex ?? 0);
    const streamStartOffset = startIndex === null
      ? null
      : nonNegativeNumber(streamData(streams.time)[startIndex]);
    const lapStart = parseDate(lap.start_date);
    const startOffsetSeconds = lapStart
      ? Math.max(0, (lapStart.getTime() - activityStart.getTime()) / 1000)
      : streamStartOffset ?? cumulativeElapsedSeconds;
    const durationSeconds = positiveNumber(lap.moving_time) ?? positiveNumber(lap.elapsed_time);
    const elapsedSeconds = positiveNumber(lap.elapsed_time) ?? durationSeconds;
    const distanceMeters = nonNegativeNumber(lap.distance);
    const range = { start: startIndex, end: endIndex };
    const averageHeartRate = finiteNumber(lap.average_heartrate)
      ?? averageStreamValue(streams.heartrate, range);
    const maximumHeartRate = finiteNumber(lap.max_heartrate)
      ?? maximumStreamValue(streams.heartrate, finiteNumber, range);
    const averagePower = finiteNumber(lap.average_watts)
      ?? averageStreamValue(streams.watts, range);
    const maximumPower = finiteNumber(lap.max_watts)
      ?? maximumStreamValue(streams.watts, finiteNumber, range);
    const averageCadence = normalizeCadence(lap.average_cadence, sport)
      ?? averageStreamValue(streams.cadence, range, (value) => normalizeCadence(value, sport));

    cumulativeElapsedSeconds += elapsedSeconds ?? 0;
    return {
      index: integerAtLeast(lap.lap_index, 1) ?? arrayIndex + 1,
      startOffsetSeconds: round(startOffsetSeconds, 1),
      durationSeconds: roundedOrNull(durationSeconds, 2),
      elapsedSeconds: roundedOrNull(elapsedSeconds, 2),
      distanceMeters: roundedOrNull(distanceMeters, 2),
      averagePaceSecondsPerKm: paceSecondsPerKm(durationSeconds, distanceMeters),
      averageHeartRate: roundedOrNull(averageHeartRate, 0),
      maximumHeartRate: roundedOrNull(maximumHeartRate, 0),
      averagePower: roundedOrNull(averagePower, 0),
      maximumPower: roundedOrNull(maximumPower, 0),
      averageCadenceSpm: roundedOrNull(averageCadence, 1),
      ascentMeters: roundedOrNull(lap.total_elevation_gain, 1),
      descentMeters: null,
    };
  });
}

function stravaWarnings(streams: StravaActivityStreams) {
  const warnings = [STRAVA_FIT_ONLY_DATA_WARNING];
  const times = streamData(streams.time);
  if (!times.length) {
    warnings.push("Strava time stream is unavailable; per-sample zones, load, and drift cannot be reconstructed.");
    return warnings;
  }

  const mismatched = [
    streams.distance,
    streams.heartrate,
    streams.watts,
    streams.cadence,
    streams.altitude,
    streams.velocity_smooth,
  ].some((stream) => streamData(stream).length > 0 && streamData(stream).length !== times.length);
  if (mismatched) {
    warnings.push("Strava stream lengths differ; available values were aligned by index against the time stream.");
  }
  if (!streamData(streams.heartrate).length) {
    warnings.push("Strava heart-rate stream is unavailable; heart-rate zones and load cannot be reconstructed.");
  }
  if (!streamData(streams.watts).length) {
    warnings.push("Strava power stream is unavailable; power zones cannot be reconstructed.");
  }
  return warnings;
}

function streamData<T>(stream: StravaStream<T> | null | undefined): T[] {
  return Array.isArray(stream?.data) ? stream.data : [];
}

function averageStreamValue<T>(
  stream: StravaStream<T> | null | undefined,
  range: { start: number | null; end: number | null },
  convert: (value: unknown) => number | null = finiteNumber,
) {
  const values = streamRange(stream, range).map(convert).filter(isNumber);
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
}

function maximumStreamValue<T>(
  stream: StravaStream<T> | null | undefined,
  convert: (value: unknown) => number | null,
  range: { start: number | null; end: number | null } = { start: null, end: null },
) {
  const values = streamRange(stream, range).map(convert).filter(isNumber);
  return values.length ? Math.max(...values) : null;
}

function streamRange<T>(
  stream: StravaStream<T> | null | undefined,
  range: { start: number | null; end: number | null },
) {
  const data = streamData(stream);
  if (range.start === null || range.end === null) return data;
  return data.slice(range.start, range.end + 1);
}

function integerAtLeast(value: unknown, minimum: number) {
  const parsed = finiteNumber(value);
  return parsed !== null && Number.isInteger(parsed) && parsed >= minimum ? parsed : null;
}

function roundedOrNull(value: unknown, digits: number) {
  const parsed = finiteNumber(value);
  return parsed === null ? null : round(parsed, digits);
}

function textValue(value: unknown) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 160) : null;
}

function canonicalJson(value: unknown) {
  return JSON.stringify(canonicalValue(value));
}

function canonicalValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => canonicalValue(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  return value;
}

function isNumber(value: number | null): value is number {
  return value !== null;
}

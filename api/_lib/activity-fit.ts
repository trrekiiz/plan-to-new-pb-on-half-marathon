import { Buffer } from "node:buffer";
import { Decoder, Stream, type FitMessages, type LapMesg, type RecordMesg } from "@garmin/fitsdk";
import type { ActivityLap } from "../../src/types/activity.ts";
import {
  MAX_ACTIVITY_RECORDS,
  finiteNumber,
  normalizeCadence,
  normalizeSport,
  paceSecondsPerKm,
  parseDate,
  positiveNumber,
  round,
  type RawActivity,
  type RawActivitySample,
} from "./activity-summary.ts";

export function parseFitActivity(bytes: Uint8Array): RawActivity {
  const stream = Stream.fromBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  const decoder = new Decoder(stream);
  if (!decoder.isFIT()) throw new Error("File header is not a FIT activity");
  if (!decoder.checkIntegrity()) throw new Error("FIT integrity or CRC validation failed");

  const result = decoder.read({
    applyScaleAndOffset: true,
    expandSubFields: true,
    expandComponents: true,
    convertTypesToStrings: true,
    convertDateTimesToDates: true,
    includeUnknownData: false,
    mergeHeartRates: true,
    decodeMemoGlobs: false,
    skipHeader: false,
    dataOnly: false,
    legacyArrayMode: false,
  });
  const messages = result.messages;
  const sessions = messages.sessionMesgs ?? [];
  const session = sessions[0];
  const records = messages.recordMesgs ?? [];
  if (!session && !records.length) throw new Error("FIT file has no activity session or records");

  const startTime = parseDate(session?.startTime)
    ?? parseDate(records[0]?.timestamp)
    ?? parseDate(messages.fileIdMesgs?.[0]?.timeCreated);
  if (!startTime) throw new Error("FIT activity has no valid start time");

  const sport = normalizeSport(session?.sport ?? records[0]?.activityType ?? "unknown");
  const samples = records.slice(0, MAX_ACTIVITY_RECORDS).map((record) => fitRecord(record, sport)).filter(isSample);
  const warnings: string[] = [];
  if (sessions.length > 1) warnings.push(`FIT contains ${sessions.length} sessions; summary uses the first session`);
  if (records.length > MAX_ACTIVITY_RECORDS) warnings.push(`FIT record count was limited to ${MAX_ACTIVITY_RECORDS}`);
  if (result.errors.length) {
    warnings.push(...result.errors.slice(0, 3).map((error) => `FIT decoder: ${safeMessage(error)}`));
  }

  const fileId = messages.fileIdMesgs?.[0];
  const device = creatorDevice(messages);
  const durationSeconds = positiveNumber(session?.totalTimerTime)
    ?? positiveNumber(messages.activityMesgs?.[0]?.totalTimerTime);
  const elapsedSeconds = positiveNumber(session?.totalElapsedTime) ?? durationSeconds;

  return {
    sourceFormat: "fit",
    name: cleanProfileName(session?.sportProfileName),
    startTime,
    sport,
    subSport: stringValue(session?.subSport),
    durationSeconds,
    elapsedSeconds,
    movingSeconds: positiveNumber(session?.totalMovingTime)
      ?? (sport === "running" || sport === "cycling" ? durationSeconds : null),
    distanceMeters: nonNegative(session?.totalDistance),
    averageHeartRate: finiteNumber(session?.avgHeartRate),
    maximumHeartRate: finiteNumber(session?.maxHeartRate),
    averagePower: finiteNumber(session?.avgPower),
    maximumPower: finiteNumber(session?.maxPower),
    normalizedPower: finiteNumber(session?.normalizedPower),
    averageCadenceSpm: normalizeCadence(cadenceWithFraction(session?.avgRunningCadence ?? session?.avgCadence, session?.avgFractionalCadence), sport),
    maximumCadenceSpm: normalizeCadence(cadenceWithFraction(session?.maxRunningCadence ?? session?.maxCadence, session?.maxFractionalCadence), sport),
    ascentMeters: finiteNumber(session?.totalAscent),
    descentMeters: finiteNumber(session?.totalDescent),
    calories: finiteNumber(session?.totalCalories),
    aerobicTrainingEffect: finiteNumber(session?.totalTrainingEffect),
    anaerobicTrainingEffect: finiteNumber(session?.totalAnaerobicTrainingEffect),
    laps: (messages.lapMesgs ?? []).slice(0, 200).map((lap, index) => fitLap(lap, index, startTime, sport)),
    samples,
    device: {
      manufacturer: stringValue(device?.manufacturer ?? fileId?.manufacturer),
      product: stringValue(device?.productName ?? device?.garminProduct ?? fileId?.garminProduct ?? device?.product ?? fileId?.product),
      serialNumber: stringValue(device?.serialNumber ?? fileId?.serialNumber),
    },
    warnings,
  };
}

function fitRecord(record: RecordMesg, sport: string): RawActivitySample | null {
  const timestamp = parseDate(record.timestamp);
  if (!timestamp) return null;
  return {
    timestampMs: timestamp.getTime(),
    distanceMeters: nonNegative(record.distance),
    heartRate: finiteNumber(record.heartRate),
    power: finiteNumber(record.power),
    cadenceSpm: normalizeCadence(cadenceWithFraction(record.cadence, record.fractionalCadence), sport),
    altitudeMeters: finiteNumber(record.enhancedAltitude ?? record.altitude),
    speedMetersPerSecond: nonNegative(record.enhancedSpeed ?? record.speed),
  };
}

function fitLap(lap: LapMesg, index: number, activityStart: Date, sport: string): ActivityLap {
  const start = parseDate(lap.startTime);
  const duration = positiveNumber(lap.totalTimerTime);
  const distance = nonNegative(lap.totalDistance);
  return {
    index: index + 1,
    startOffsetSeconds: start ? round(Math.max(0, (start.getTime() - activityStart.getTime()) / 1000), 1) : null,
    durationSeconds: duration === null ? null : round(duration, 2),
    elapsedSeconds: rounded(lap.totalElapsedTime, 2),
    distanceMeters: distance === null ? null : round(distance, 2),
    averagePaceSecondsPerKm: paceSecondsPerKm(duration, distance),
    averageHeartRate: rounded(lap.avgHeartRate, 0),
    maximumHeartRate: rounded(lap.maxHeartRate, 0),
    averagePower: rounded(lap.avgPower, 0),
    maximumPower: rounded(lap.maxPower, 0),
    averageCadenceSpm: rounded(
      normalizeCadence(cadenceWithFraction(lap.avgRunningCadence ?? lap.avgCadence, lap.avgFractionalCadence), sport),
      1,
    ),
    ascentMeters: rounded(lap.totalAscent, 1),
    descentMeters: rounded(lap.totalDescent, 1),
  };
}

function creatorDevice(messages: FitMessages) {
  return messages.deviceInfoMesgs?.find((device) => device.deviceIndex === "creator")
    ?? messages.deviceInfoMesgs?.[0];
}

function cadenceWithFraction(cadence: unknown, fraction: unknown) {
  const base = finiteNumber(cadence);
  if (base === null) return null;
  return base + (finiteNumber(fraction) ?? 0);
}

function nonNegative(value: unknown) {
  const number = finiteNumber(value);
  return number !== null && number >= 0 ? number : null;
}

function rounded(value: unknown, digits: number) {
  const number = finiteNumber(value);
  return number === null ? null : round(number, digits);
}

function stringValue(value: unknown) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

function cleanProfileName(value: unknown) {
  const name = stringValue(value);
  return name?.slice(0, 160) ?? null;
}

function safeMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/[\r\n\t]+/g, " ").slice(0, 180);
}

function isSample(sample: RawActivitySample | null): sample is RawActivitySample {
  return sample !== null;
}

import type {
  ActivityAnalysis,
  ActivityDevice,
  ActivityHrDrift,
  ActivityLap,
  ActivityMetric,
  ActivitySample,
  ActivitySourceType,
  ActivitySummary,
  ActivityThresholds,
  ActivityZone,
  ActivityZoneDistribution,
} from "../../src/types/activity";

export const ACTIVITY_TIME_ZONE = "Asia/Bangkok" as const;
export const MAX_ACTIVITY_BYTES = 50 * 1024 * 1024;
export const MAX_ACTIVITY_RECORDS = 300_000;
export const MAX_STORED_SAMPLES = 600;
export const MAX_STORED_LAPS = 200;

export type RawActivitySample = {
  timestampMs: number;
  distanceMeters?: number | null;
  heartRate?: number | null;
  power?: number | null;
  cadenceSpm?: number | null;
  altitudeMeters?: number | null;
  speedMetersPerSecond?: number | null;
};

export type RawActivity = {
  sourceFormat: ActivitySourceType;
  name?: string | null;
  startTime: Date;
  sport: string;
  subSport?: string | null;
  durationSeconds?: number | null;
  elapsedSeconds?: number | null;
  movingSeconds?: number | null;
  distanceMeters?: number | null;
  averageHeartRate?: number | null;
  maximumHeartRate?: number | null;
  averagePower?: number | null;
  maximumPower?: number | null;
  normalizedPower?: number | null;
  averageCadenceSpm?: number | null;
  maximumCadenceSpm?: number | null;
  ascentMeters?: number | null;
  descentMeters?: number | null;
  calories?: number | null;
  aerobicTrainingEffect?: number | null;
  anaerobicTrainingEffect?: number | null;
  laps?: ActivityLap[];
  samples: RawActivitySample[];
  device?: Partial<ActivityDevice> | null;
  warnings?: string[];
};

type WeightedSample = RawActivitySample & {
  seconds: number;
};

type ZoneDefinition = {
  id: ActivityZone["id"];
  label: string;
  min: number;
  max: number | null;
};

const bangkokDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: ACTIVITY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function positiveNumber(value: unknown): number | null {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed > 0 ? parsed : null;
}

export function nonNegativeNumber(value: unknown): number | null {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

export function parseDate(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export function normalizeSport(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return "unknown";
  const normalized = value.trim().replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  if (normalized.includes("run")) return "running";
  if (normalized.includes("bike") || normalized.includes("bicycl") || normalized.includes("cycl")) return "cycling";
  if (normalized.includes("swim")) return "swimming";
  if (normalized.includes("train") || normalized.includes("cardio") || normalized.includes("fitness")) return "training";
  return normalized.slice(0, 60);
}

export function normalizeCadence(value: unknown, sport: string) {
  const cadence = positiveNumber(value);
  if (cadence === null) return null;
  // Garmin running cadence is commonly encoded as one-foot cycles/minute.
  return sport === "running" && cadence <= 130 ? cadence * 2 : cadence;
}

export function paceSecondsPerKm(durationSeconds: number | null | undefined, distanceMeters: number | null | undefined) {
  if (!durationSeconds || !distanceMeters || durationSeconds <= 0 || distanceMeters < 10) return null;
  const pace = durationSeconds / (distanceMeters / 1000);
  return Number.isFinite(pace) && pace > 0 ? round(pace, 1) : null;
}

export function round(value: number, digits = 0) {
  const scale = 10 ** digits;
  return Math.round((value + Number.EPSILON) * scale) / scale;
}

export function summarizeActivity(raw: RawActivity, thresholds: ActivityThresholds, sourceSha256: string): ActivitySummary {
  if (!Number.isFinite(raw.startTime.getTime())) throw new Error("Activity start time is missing or invalid");
  validateThresholds(thresholds);

  const samples = normalizeSamples(raw.samples);
  if (!samples.length && !positiveNumber(raw.durationSeconds)) {
    throw new Error("Activity contains neither timed samples nor a valid duration");
  }

  const weighted = sampleWeights(samples);
  const timelineSeconds = samples.length > 1
    ? Math.max(0, (samples.at(-1)!.timestampMs - samples[0].timestampMs) / 1000)
    : 0;
  const durationSeconds = positiveNumber(raw.durationSeconds) ?? weighted.reduce((total, sample) => total + sample.seconds, 0);
  const elapsedSeconds = positiveNumber(raw.elapsedSeconds) ?? (timelineSeconds || durationSeconds);
  const distanceMeters = nonNegativeNumber(raw.distanceMeters) ?? deriveDistance(samples);
  const movingSeconds = nonNegativeNumber(raw.movingSeconds) ?? deriveMovingSeconds(weighted);

  const heartRate = metric(
    raw.averageHeartRate,
    raw.maximumHeartRate,
    weighted,
    (sample) => validHeartRate(sample.heartRate),
  );
  const power = metric(
    raw.averagePower,
    raw.maximumPower,
    weighted,
    (sample) => validPower(sample.power),
  );
  const cadence = metric(
    raw.averageCadenceSpm,
    raw.maximumCadenceSpm,
    weighted,
    (sample) => validCadence(sample.cadenceSpm),
  );
  const altitudes = samples.map((sample) => validAltitude(sample.altitudeMeters)).filter(isNumber);
  const derivedElevation = elevationGain(samples);

  const heartRateZones = makeZoneDistribution(
    "lthr",
    thresholds.ltHr,
    [
      { id: "z1", label: "ต่ำกว่า 85% LTHR", min: 0, max: Math.round(thresholds.ltHr * 0.85) - 1 },
      { id: "z2", label: "85–89% LTHR", min: Math.round(thresholds.ltHr * 0.85), max: Math.round(thresholds.ltHr * 0.9) - 1 },
      { id: "z3", label: "90–94% LTHR", min: Math.round(thresholds.ltHr * 0.9), max: Math.round(thresholds.ltHr * 0.95) - 1 },
      { id: "z4", label: "95–99% LTHR", min: Math.round(thresholds.ltHr * 0.95), max: thresholds.ltHr - 1 },
      { id: "z5", label: "ตั้งแต่ LTHR", min: thresholds.ltHr, max: null },
    ],
    weighted,
    (sample) => validHeartRate(sample.heartRate),
  );
  const powerZones = makeZoneDistribution(
    "lt_power",
    thresholds.ltPower,
    [
      { id: "z1", label: "ต่ำกว่า 70% LT Power", min: 0, max: Math.round(thresholds.ltPower * 0.7) - 1 },
      { id: "z2", label: "Easy · 70–79% LT Power", min: Math.round(thresholds.ltPower * 0.7), max: Math.round(thresholds.ltPower * 0.8) - 1 },
      { id: "z3", label: "Steady · 80–89% LT Power", min: Math.round(thresholds.ltPower * 0.8), max: Math.round(thresholds.ltPower * 0.9) - 1 },
      { id: "z4", label: "Threshold · 90–104% LT Power", min: Math.round(thresholds.ltPower * 0.9), max: Math.round(thresholds.ltPower * 1.05) - 1 },
      { id: "z5", label: "สูงกว่า LT Power", min: Math.round(thresholds.ltPower * 1.05), max: null },
    ],
    weighted,
    (sample) => validPower(sample.power),
  );

  return {
    schemaVersion: 1,
    analyzerVersion: "activity-parser-v1",
    sourceSha256,
    sourceFormat: raw.sourceFormat,
    thresholds: {
      hrMax: thresholds.hrMax,
      ltHr: thresholds.ltHr,
      ltPower: thresholds.ltPower,
      vt1Hr: thresholds.vt1Hr ?? null,
    },
    name: cleanText(raw.name),
    startTime: raw.startTime.toISOString(),
    activityDate: bangkokDateFormatter.format(raw.startTime),
    timeZone: ACTIVITY_TIME_ZONE,
    sport: normalizeSport(raw.sport),
    subSport: cleanText(raw.subSport),
    durationSeconds: round(durationSeconds, 2),
    elapsedSeconds: round(elapsedSeconds, 2),
    movingSeconds: movingSeconds === null ? null : round(movingSeconds, 2),
    distanceMeters: round(distanceMeters, 2),
    averagePaceSecondsPerKm: paceSecondsPerKm(durationSeconds, distanceMeters),
    heartRate,
    power: {
      ...power,
      normalized: roundedOrNull(raw.normalizedPower, 0),
    },
    cadence,
    elevation: {
      ascentMeters: roundedOrNull(finiteNumber(raw.ascentMeters) ?? derivedElevation.ascent, 1),
      descentMeters: roundedOrNull(finiteNumber(raw.descentMeters) ?? derivedElevation.descent, 1),
      minimumMeters: altitudes.length ? round(Math.min(...altitudes), 1) : null,
      maximumMeters: altitudes.length ? round(Math.max(...altitudes), 1) : null,
    },
    calories: roundedOrNull(raw.calories, 0),
    aerobicTrainingEffect: roundedOrNull(raw.aerobicTrainingEffect, 1),
    anaerobicTrainingEffect: roundedOrNull(raw.anaerobicTrainingEffect, 1),
    heartRateZones,
    powerZones,
    analysis: buildAnalysis(weighted, thresholds, durationSeconds, normalizeSport(raw.sport)),
    laps: (raw.laps ?? []).slice(0, MAX_STORED_LAPS),
    samples: downsample(samples, raw.startTime.getTime()),
    sampleCount: samples.length,
    device: {
      manufacturer: cleanText(raw.device?.manufacturer),
      product: cleanText(raw.device?.product),
      serialNumber: cleanText(raw.device?.serialNumber),
    },
    warnings: [...new Set((raw.warnings ?? []).map((item) => item.replace(/\s+/g, " ").trim()).filter(Boolean))].slice(0, 10),
  };
}

function normalizeSamples(samples: RawActivitySample[]) {
  const sorted = samples
    .filter((sample) => Number.isFinite(sample.timestampMs))
    .sort((left, right) => left.timestampMs - right.timestampMs)
    .slice(0, MAX_ACTIVITY_RECORDS);
  const deduped: RawActivitySample[] = [];
  for (const sample of sorted) {
    const previous = deduped.at(-1);
    if (previous?.timestampMs === sample.timestampMs) {
      deduped[deduped.length - 1] = { ...previous, ...sample };
    } else {
      deduped.push(sample);
    }
  }
  return deduped;
}

function sampleWeights(samples: RawActivitySample[]): WeightedSample[] {
  return samples.map((sample, index) => {
    if (index === samples.length - 1) return { ...sample, seconds: 0 };
    const delta = (samples[index + 1].timestampMs - sample.timestampMs) / 1000;
    // Longer gaps normally mean a pause or lost sensor data, not observed time.
    return { ...sample, seconds: delta > 0 && delta <= 15 ? delta : 0 };
  });
}

function deriveDistance(samples: RawActivitySample[]) {
  const distances = samples.map((sample) => nonNegativeNumber(sample.distanceMeters)).filter(isNumber);
  if (!distances.length) return 0;
  const first = distances[0];
  const last = distances.at(-1)!;
  return last >= first ? last - Math.min(0, first) : Math.max(...distances);
}

function deriveMovingSeconds(samples: WeightedSample[]) {
  const withSpeed = samples.filter((sample) => sample.seconds > 0 && validSpeed(sample.speedMetersPerSecond) !== null);
  if (!withSpeed.length) return null;
  return withSpeed.reduce((total, sample) => total + (validSpeed(sample.speedMetersPerSecond)! >= 0.5 ? sample.seconds : 0), 0);
}

function elevationGain(samples: RawActivitySample[]) {
  const elevations = samples.map((sample) => validAltitude(sample.altitudeMeters)).filter(isNumber);
  if (elevations.length < 2) return { ascent: null, descent: null };
  let anchor = elevations[0];
  let ascent = 0;
  let descent = 0;
  // A 3 m deadband avoids turning one-second GPS/barometer noise into climbing.
  for (const elevation of elevations.slice(1)) {
    const delta = elevation - anchor;
    if (Math.abs(delta) < 3) continue;
    if (delta > 0) ascent += delta;
    else descent += -delta;
    anchor = elevation;
  }
  return { ascent, descent };
}

function metric(
  sourceAverage: unknown,
  sourceMaximum: unknown,
  samples: WeightedSample[],
  select: (sample: WeightedSample) => number | null,
): ActivityMetric {
  const values = samples.map(select).filter(isNumber);
  const weighted = samples
    .map((sample) => ({ value: select(sample), seconds: sample.seconds }))
    .filter((sample): sample is { value: number; seconds: number } => sample.value !== null && sample.seconds > 0);
  const weightedSeconds = weighted.reduce((total, sample) => total + sample.seconds, 0);
  const derivedAverage = weightedSeconds > 0
    ? weighted.reduce((total, sample) => total + sample.value * sample.seconds, 0) / weightedSeconds
    : values.length
      ? values.reduce((total, value) => total + value, 0) / values.length
      : null;
  return {
    average: roundedOrNull(finiteNumber(sourceAverage) ?? derivedAverage, 0),
    maximum: roundedOrNull(finiteNumber(sourceMaximum) ?? (values.length ? Math.max(...values) : null), 0),
  };
}

function makeZoneDistribution(
  basis: ActivityZoneDistribution["basis"],
  threshold: number,
  definitions: ZoneDefinition[],
  samples: WeightedSample[],
  select: (sample: WeightedSample) => number | null,
): ActivityZoneDistribution {
  const zoneSeconds = definitions.map(() => 0);
  let recordedSeconds = 0;
  for (const sample of samples) {
    const value = select(sample);
    if (value === null || sample.seconds <= 0) continue;
    const zoneIndex = definitions.findIndex((zone) => value >= zone.min && (zone.max === null || value <= zone.max));
    if (zoneIndex < 0) continue;
    zoneSeconds[zoneIndex] += sample.seconds;
    recordedSeconds += sample.seconds;
  }
  return {
    basis,
    threshold,
    recordedSeconds: round(recordedSeconds, 1),
    zones: definitions.map((definition, index) => ({
      ...definition,
      seconds: round(zoneSeconds[index], 1),
      percent: recordedSeconds > 0 ? round(zoneSeconds[index] / recordedSeconds * 100, 1) : 0,
    })),
  };
}

function buildAnalysis(samples: WeightedSample[], thresholds: ActivityThresholds, durationSeconds: number, sport: string): ActivityAnalysis {
  const easyHeartRateMin = thresholds.vt1Hr
    ? Math.max(90, Math.round(thresholds.vt1Hr - 15))
    : Math.round(thresholds.ltHr * 0.81);
  const easyHeartRateMax = thresholds.vt1Hr
    ? Math.round(thresholds.vt1Hr)
    : Math.round(thresholds.ltHr * 0.875);
  const easyPowerMin = Math.round(thresholds.ltPower * 0.7);
  const easyPowerMax = Math.round(thresholds.ltPower * 0.79);

  let recordedHeartRateSeconds = 0;
  let easyHeartRateSeconds = 0;
  let aboveEasyHeartRateSeconds = 0;
  let recordedPowerSeconds = 0;
  let easyPowerSeconds = 0;
  const edwardsSeconds = [0, 0, 0, 0, 0, 0];

  for (const sample of samples) {
    if (sample.seconds <= 0) continue;
    const heartRate = validHeartRate(sample.heartRate);
    if (heartRate !== null) {
      recordedHeartRateSeconds += sample.seconds;
      if (heartRate >= easyHeartRateMin && heartRate <= easyHeartRateMax) easyHeartRateSeconds += sample.seconds;
      if (heartRate > easyHeartRateMax) aboveEasyHeartRateSeconds += sample.seconds;
      const fraction = heartRate / thresholds.hrMax;
      const zoneIndex = fraction < 0.5 ? 0 : fraction < 0.6 ? 1 : fraction < 0.7 ? 2 : fraction < 0.8 ? 3 : fraction < 0.9 ? 4 : 5;
      edwardsSeconds[zoneIndex] += sample.seconds;
    }
    const power = validPower(sample.power);
    if (power !== null) {
      recordedPowerSeconds += sample.seconds;
      if (power >= easyPowerMin && power <= easyPowerMax) easyPowerSeconds += sample.seconds;
    }
  }

  const edwardsLoad = edwardsSeconds.reduce((total, seconds, index) => total + seconds / 60 * index, 0);
  return {
    recordedHeartRateSeconds: round(recordedHeartRateSeconds, 1),
    easyHeartRateRange: { min: easyHeartRateMin, max: easyHeartRateMax },
    easyHeartRateSeconds: round(easyHeartRateSeconds, 1),
    easyHeartRatePercent: percentage(easyHeartRateSeconds, recordedHeartRateSeconds),
    aboveEasyHeartRateSeconds: round(aboveEasyHeartRateSeconds, 1),
    aboveEasyHeartRatePercent: percentage(aboveEasyHeartRateSeconds, recordedHeartRateSeconds),
    recordedPowerSeconds: round(recordedPowerSeconds, 1),
    easyPowerRange: { min: easyPowerMin, max: easyPowerMax },
    easyPowerSeconds: round(easyPowerSeconds, 1),
    easyPowerPercent: percentage(easyPowerSeconds, recordedPowerSeconds),
    heartRateDrift: sport === "running" ? calculateHeartRateDrift(samples, durationSeconds) : null,
    edwards: {
      hrMax: thresholds.hrMax,
      recordedSeconds: round(recordedHeartRateSeconds, 1),
      load: round(edwardsLoad, 1),
      zones: [
        { id: "below", minPercentHrMax: 0, maxPercentHrMax: 50, seconds: round(edwardsSeconds[0], 1) },
        { id: "z1", minPercentHrMax: 50, maxPercentHrMax: 60, seconds: round(edwardsSeconds[1], 1) },
        { id: "z2", minPercentHrMax: 60, maxPercentHrMax: 70, seconds: round(edwardsSeconds[2], 1) },
        { id: "z3", minPercentHrMax: 70, maxPercentHrMax: 80, seconds: round(edwardsSeconds[3], 1) },
        { id: "z4", minPercentHrMax: 80, maxPercentHrMax: 90, seconds: round(edwardsSeconds[4], 1) },
        { id: "z5", minPercentHrMax: 90, maxPercentHrMax: null, seconds: round(edwardsSeconds[5], 1) },
      ],
    },
  };
}

function calculateHeartRateDrift(samples: WeightedSample[], durationSeconds: number): ActivityHrDrift | null {
  if (durationSeconds < 30 * 60 || samples.length < 20) return null;
  const active = samples.filter((sample) => sample.seconds > 0);
  if (!active.length) return null;
  const startMs = active[0].timestampMs;
  const endMs = active.at(-1)!.timestampMs;
  const midpoint = startMs + (endMs - startMs) / 2;
  const expectedHalfSeconds = durationSeconds / 2;

  for (const basis of ["power", "speed"] as const) {
    const first = driftHalf(active, basis, (sample) => sample.timestampMs < midpoint);
    const second = driftHalf(active, basis, (sample) => sample.timestampMs >= midpoint);
    if (!first || !second) continue;
    if (first.seconds < Math.min(300, expectedHalfSeconds * 0.6) || second.seconds < Math.min(300, expectedHalfSeconds * 0.6)) continue;
    const outputDelta = Math.abs(second.averageOutput - first.averageOutput) / first.averageOutput;
    if (outputDelta > 0.05) continue;
    const firstRatio = first.averageOutput / first.averageHeartRate;
    const secondRatio = second.averageOutput / second.averageHeartRate;
    const percent = (1 - secondRatio / firstRatio) * 100;
    if (!Number.isFinite(percent) || Math.abs(percent) > 30) continue;
    return {
      percent: round(percent, 1),
      basis,
      firstHalf: {
        averageHeartRate: round(first.averageHeartRate, 1),
        averageOutput: round(first.averageOutput, basis === "power" ? 0 : 2),
      },
      secondHalf: {
        averageHeartRate: round(second.averageHeartRate, 1),
        averageOutput: round(second.averageOutput, basis === "power" ? 0 : 2),
      },
    };
  }
  return null;
}

function driftHalf(samples: WeightedSample[], basis: "power" | "speed", include: (sample: WeightedSample) => boolean) {
  let seconds = 0;
  let heartRateTotal = 0;
  let outputTotal = 0;
  for (const sample of samples) {
    if (!include(sample)) continue;
    const heartRate = validHeartRate(sample.heartRate);
    const output = basis === "power" ? validPower(sample.power) : validSpeed(sample.speedMetersPerSecond);
    if (heartRate === null || output === null || output <= (basis === "power" ? 30 : 0.5)) continue;
    seconds += sample.seconds;
    heartRateTotal += heartRate * sample.seconds;
    outputTotal += output * sample.seconds;
  }
  if (seconds <= 0) return null;
  return {
    seconds,
    averageHeartRate: heartRateTotal / seconds,
    averageOutput: outputTotal / seconds,
  };
}

function downsample(samples: RawActivitySample[], startTimeMs: number): ActivitySample[] {
  if (!samples.length) return [];
  const indices = new Set<number>();
  if (samples.length <= MAX_STORED_SAMPLES) {
    samples.forEach((_, index) => indices.add(index));
  } else {
    for (let index = 0; index < MAX_STORED_SAMPLES; index += 1) {
      indices.add(Math.round(index * (samples.length - 1) / (MAX_STORED_SAMPLES - 1)));
    }
  }
  return [...indices].sort((left, right) => left - right).map((index) => {
    const sample = samples[index];
    return {
      offsetSeconds: round(Math.max(0, (sample.timestampMs - startTimeMs) / 1000), 1),
      distanceMeters: roundedOrNull(sample.distanceMeters, 1),
      heartRate: roundedOrNull(validHeartRate(sample.heartRate), 0),
      power: roundedOrNull(validPower(sample.power), 0),
      cadenceSpm: roundedOrNull(validCadence(sample.cadenceSpm), 1),
      altitudeMeters: roundedOrNull(validAltitude(sample.altitudeMeters), 1),
      speedMetersPerSecond: roundedOrNull(validSpeed(sample.speedMetersPerSecond), 2),
    };
  });
}

function validateThresholds(thresholds: ActivityThresholds) {
  if (!Number.isFinite(thresholds.hrMax) || thresholds.hrMax < 100 || thresholds.hrMax > 240) {
    throw new Error("Athlete HR max is missing or invalid");
  }
  if (!Number.isFinite(thresholds.ltHr) || thresholds.ltHr < 100 || thresholds.ltHr > 240) {
    throw new Error("Athlete LTHR is missing or invalid");
  }
  if (!Number.isFinite(thresholds.ltPower) || thresholds.ltPower <= 0) {
    throw new Error("Athlete LT power is missing or invalid");
  }
}

function validHeartRate(value: unknown) {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed >= 30 && parsed <= 260 ? parsed : null;
}

function validPower(value: unknown) {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed >= 0 && parsed <= 3000 ? parsed : null;
}

function validCadence(value: unknown) {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed > 0 && parsed <= 300 ? parsed : null;
}

function validAltitude(value: unknown) {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed >= -500 && parsed <= 10_000 ? parsed : null;
}

function validSpeed(value: unknown) {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed >= 0 && parsed <= 50 ? parsed : null;
}

function roundedOrNull(value: unknown, digits: number) {
  const parsed = finiteNumber(value);
  return parsed === null ? null : round(parsed, digits);
}

function cleanText(value: unknown) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 160) : null;
}

function percentage(numerator: number, denominator: number) {
  return denominator > 0 ? round(numerator / denominator * 100, 1) : null;
}

function isNumber(value: number | null): value is number {
  return value !== null;
}

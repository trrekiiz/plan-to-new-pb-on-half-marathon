import { XMLParser, XMLValidator } from "fast-xml-parser";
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

type XmlObject = Record<string, unknown>;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: false,
  htmlEntities: false,
  allowBooleanAttributes: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  isArray: (tagName) => ["trk", "trkseg", "trkpt", "Activity", "Lap", "Track", "Trackpoint"].includes(tagName),
});

export function parseGpxActivity(bytes: Uint8Array): RawActivity {
  const document = parseXml(bytes, "GPX");
  const root = objectValue(document.gpx);
  if (!root) throw new Error("XML root is not GPX");
  const tracks = arrayValue(root.trk);
  if (!tracks.length) throw new Error("GPX file has no tracks");

  const samples: RawActivitySample[] = [];
  const segmentRanges: Array<{ start: number; end: number }> = [];
  let cumulativeDistance = 0;
  let activityName: string | null = null;
  let activityType: string | null = null;

  for (const trackValue of tracks) {
    const track = objectValue(trackValue);
    if (!track) continue;
    activityName ??= textValue(track.name);
    activityType ??= textValue(track.type);
    for (const segmentValue of arrayValue(track.trkseg)) {
      const segment = objectValue(segmentValue);
      if (!segment) continue;
      const start = samples.length;
      let previous: { latitude: number; longitude: number; timestampMs: number } | null = null;
      for (const pointValue of arrayValue(segment.trkpt)) {
        if (samples.length >= MAX_ACTIVITY_RECORDS) break;
        const point = objectValue(pointValue);
        if (!point) continue;
        const timestamp = parseDate(point.time);
        if (!timestamp) continue;
        const latitude = finiteNumber(point["@lat"]);
        const longitude = finiteNumber(point["@lon"]);
        if (latitude !== null && longitude !== null && previous) {
          const distance = haversineMeters(previous.latitude, previous.longitude, latitude, longitude);
          const seconds = (timestamp.getTime() - previous.timestampMs) / 1000;
          const plausible = seconds > 0 && distance / seconds <= 50;
          if (plausible) cumulativeDistance += distance;
        }
        const extension = objectValue(point.extensions);
        const speed = deepNumber(extension, ["speed"]);
        const heartRate = deepNumber(extension, ["hr", "heartrate", "heartratebpm"]);
        const power = deepNumber(extension, ["power", "watts"]);
        const cadence = deepNumber(extension, ["cad", "cadence", "runcadence"]);
        const previousSample = samples.at(-1);
        const derivedSpeed = previousSample && previous
          ? deriveSpeed(cumulativeDistance, previousSample.distanceMeters, timestamp.getTime(), previous.timestampMs)
          : null;
        samples.push({
          timestampMs: timestamp.getTime(),
          distanceMeters: round(cumulativeDistance, 2),
          heartRate,
          power,
          cadenceSpm: normalizeCadence(cadence, normalizeSport(activityType ?? "running")),
          altitudeMeters: finiteNumber(point.ele),
          speedMetersPerSecond: speed ?? derivedSpeed,
        });
        if (latitude !== null && longitude !== null) {
          previous = { latitude, longitude, timestampMs: timestamp.getTime() };
        }
      }
      if (samples.length > start) segmentRanges.push({ start, end: samples.length - 1 });
    }
  }
  if (!samples.length) throw new Error("GPX track has no timed points");

  const startTime = new Date(samples[0].timestampMs);
  const elapsedSeconds = (samples.at(-1)!.timestampMs - samples[0].timestampMs) / 1000;
  const warnings: string[] = [];
  if (tracks.length > 1) warnings.push(`GPX contains ${tracks.length} tracks; they were combined`);
  if (samples.length >= MAX_ACTIVITY_RECORDS) warnings.push(`GPX point count was limited to ${MAX_ACTIVITY_RECORDS}`);

  return {
    sourceFormat: "gpx",
    name: activityName,
    startTime,
    sport: normalizeSport(activityType ?? "running"),
    subSport: null,
    durationSeconds: elapsedSeconds,
    elapsedSeconds,
    movingSeconds: movingSeconds(samples),
    distanceMeters: cumulativeDistance,
    laps: segmentRanges.length > 1
      ? segmentRanges.map((range, index) => sampleRangeLap(samples, range.start, range.end, index, startTime))
      : [],
    samples,
    device: {
      manufacturer: textValue(root["@creator"]),
      product: null,
      serialNumber: null,
    },
    warnings,
  };
}

export function parseTcxActivity(bytes: Uint8Array): RawActivity {
  const document = parseXml(bytes, "TCX");
  const database = objectValue(document.TrainingCenterDatabase);
  const activitiesNode = objectValue(database?.Activities);
  const activities = arrayValue(activitiesNode?.Activity);
  if (!activities.length) throw new Error("TCX file has no activities");
  const activity = objectValue(activities[0]);
  if (!activity) throw new Error("TCX activity is invalid");

  const sport = normalizeSport(activity["@Sport"] ?? "unknown");
  const lapNodes = arrayValue(activity.Lap).map(objectValue).filter(isObject);
  const samples: RawActivitySample[] = [];
  const laps: ActivityLap[] = [];
  let completedLapDistance = 0;

  for (const [lapIndex, lap] of lapNodes.entries()) {
    const lapStart = parseDate(lap["@StartTime"]);
    const tracks = arrayValue(lap.Track).map(objectValue).filter(isObject);
    const pointObjects = tracks.flatMap((track) => arrayValue(track.Trackpoint).map(objectValue).filter(isObject));
    const firstPointDistance = pointObjects.map((point) => nonNegative(point.DistanceMeters)).find((value) => value !== null) ?? null;
    const appearsLapRelative = completedLapDistance > 0 && firstPointDistance !== null && firstPointDistance < completedLapDistance * 0.5;
    const rangeStart = samples.length;
    let previousGps: { latitude: number; longitude: number; timestampMs: number; distanceMeters: number } | null = null;

    for (const point of pointObjects) {
      if (samples.length >= MAX_ACTIVITY_RECORDS) break;
      const timestamp = parseDate(point.Time);
      if (!timestamp) continue;
      const position = objectValue(point.Position);
      const latitude = finiteNumber(position?.LatitudeDegrees);
      const longitude = finiteNumber(position?.LongitudeDegrees);
      let distance = nonNegative(point.DistanceMeters);
      if (distance !== null && appearsLapRelative) distance += completedLapDistance;
      if (distance === null && previousGps && latitude !== null && longitude !== null) {
        const segmentDistance = haversineMeters(previousGps.latitude, previousGps.longitude, latitude, longitude);
        const elapsedPointSeconds: number = (timestamp.getTime() - previousGps.timestampMs) / 1000;
        distance = previousGps.distanceMeters
          + (elapsedPointSeconds > 0 && segmentDistance / elapsedPointSeconds <= 50 ? segmentDistance : 0);
      }
      distance ??= samples.at(-1)?.distanceMeters ?? completedLapDistance;

      const extensions = objectValue(point.Extensions);
      const heartRateNode = objectValue(point.HeartRateBpm);
      const runCadence = deepNumber(extensions, ["runcadence"]);
      const cadence = runCadence ?? finiteNumber(point.Cadence) ?? deepNumber(extensions, ["cadence"]);
      const speed = deepNumber(extensions, ["speed"]);
      const power = deepNumber(extensions, ["watts", "power"]);
      const previousSample = samples.at(-1);
      const derivedSpeed = previousSample
        ? deriveSpeed(distance, previousSample.distanceMeters, timestamp.getTime(), previousSample.timestampMs)
        : null;
      samples.push({
        timestampMs: timestamp.getTime(),
        distanceMeters: distance,
        heartRate: finiteNumber(heartRateNode?.Value),
        power,
        cadenceSpm: normalizeCadence(cadence, sport),
        altitudeMeters: finiteNumber(point.AltitudeMeters),
        speedMetersPerSecond: speed ?? derivedSpeed,
      });
      if (latitude !== null && longitude !== null) {
        previousGps = { latitude, longitude, timestampMs: timestamp.getTime(), distanceMeters: distance };
      }
    }

    const lapDuration = positiveNumber(lap.TotalTimeSeconds);
    const lapDistance = nonNegative(lap.DistanceMeters);
    const rangeEnd = samples.length - 1;
    laps.push(tcxLap(lap, lapIndex, lapStart, lapDuration, lapDistance, activityStart(lapNodes, samples), sport, samples, rangeStart, rangeEnd));
    completedLapDistance += lapDistance ?? 0;
  }
  if (!samples.length && !lapNodes.length) throw new Error("TCX activity has no laps or timed trackpoints");

  const startTime = activityStart(lapNodes, samples);
  if (!startTime) throw new Error("TCX activity has no valid start time");
  const durationSeconds = sum(lapNodes.map((lap) => positiveNumber(lap.TotalTimeSeconds)));
  const elapsedSeconds = samples.length > 1
    ? (samples.at(-1)!.timestampMs - samples[0].timestampMs) / 1000
    : durationSeconds;
  const lapDistance = sum(lapNodes.map((lap) => nonNegative(lap.DistanceMeters)));
  const sampleDistance = samples.at(-1)?.distanceMeters ?? 0;
  const warnings: string[] = [];
  if (activities.length > 1) warnings.push(`TCX contains ${activities.length} activities; summary uses the first activity`);
  if (samples.length >= MAX_ACTIVITY_RECORDS) warnings.push(`TCX point count was limited to ${MAX_ACTIVITY_RECORDS}`);

  return {
    sourceFormat: "tcx",
    name: null,
    startTime,
    sport,
    subSport: null,
    durationSeconds,
    elapsedSeconds,
    movingSeconds: movingSeconds(samples),
    distanceMeters: lapDistance || sampleDistance,
    calories: sum(lapNodes.map((lap) => nonNegative(lap.Calories))) || null,
    laps,
    samples,
    device: tcxDevice(activity),
    warnings,
  };
}

function parseXml(bytes: Uint8Array, label: string): XmlObject {
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error(`${label} declarations and entities are not allowed`);
  const validation = XMLValidator.validate(xml);
  if (validation !== true) throw new Error(`${label} XML is invalid: ${validation.err.msg}`);
  const document = xmlParser.parse(xml);
  if (!objectValue(document)) throw new Error(`${label} XML parsed to an invalid document`);
  return document as XmlObject;
}

function tcxLap(
  lap: XmlObject,
  index: number,
  start: Date | null,
  duration: number | null,
  distance: number | null,
  activityStartTime: Date | null,
  sport: string,
  samples: RawActivitySample[],
  rangeStart: number,
  rangeEnd: number,
): ActivityLap {
  const averageHeartRate = finiteNumber(objectValue(lap.AverageHeartRateBpm)?.Value);
  const maximumHeartRate = finiteNumber(objectValue(lap.MaximumHeartRateBpm)?.Value);
  const cadence = normalizeCadence(lap.Cadence, sport);
  const sampleSlice = rangeEnd >= rangeStart ? samples.slice(rangeStart, rangeEnd + 1) : [];
  const powerValues = sampleSlice.map((sample) => finiteNumber(sample.power)).filter(isNumber);
  return {
    index: index + 1,
    startOffsetSeconds: start && activityStartTime ? round(Math.max(0, (start.getTime() - activityStartTime.getTime()) / 1000), 1) : null,
    durationSeconds: duration === null ? null : round(duration, 2),
    elapsedSeconds: duration === null ? null : round(duration, 2),
    distanceMeters: distance === null ? null : round(distance, 2),
    averagePaceSecondsPerKm: paceSecondsPerKm(duration, distance),
    averageHeartRate: rounded(averageHeartRate, 0),
    maximumHeartRate: rounded(maximumHeartRate, 0),
    averagePower: powerValues.length ? round(powerValues.reduce((total, value) => total + value, 0) / powerValues.length, 0) : null,
    maximumPower: powerValues.length ? round(Math.max(...powerValues), 0) : null,
    averageCadenceSpm: rounded(cadence, 1),
    ascentMeters: null,
    descentMeters: null,
  };
}

function sampleRangeLap(samples: RawActivitySample[], startIndex: number, endIndex: number, index: number, activityStart: Date): ActivityLap {
  const start = samples[startIndex];
  const end = samples[endIndex];
  const duration = Math.max(0, (end.timestampMs - start.timestampMs) / 1000);
  const distance = Math.max(0, (end.distanceMeters ?? 0) - (start.distanceMeters ?? 0));
  const heartRates = samples.slice(startIndex, endIndex + 1).map((sample) => finiteNumber(sample.heartRate)).filter(isNumber);
  const powers = samples.slice(startIndex, endIndex + 1).map((sample) => finiteNumber(sample.power)).filter(isNumber);
  const cadences = samples.slice(startIndex, endIndex + 1).map((sample) => finiteNumber(sample.cadenceSpm)).filter(isNumber);
  return {
    index: index + 1,
    startOffsetSeconds: round((start.timestampMs - activityStart.getTime()) / 1000, 1),
    durationSeconds: round(duration, 2),
    elapsedSeconds: round(duration, 2),
    distanceMeters: round(distance, 2),
    averagePaceSecondsPerKm: paceSecondsPerKm(duration, distance),
    averageHeartRate: average(heartRates, 0),
    maximumHeartRate: heartRates.length ? round(Math.max(...heartRates), 0) : null,
    averagePower: average(powers, 0),
    maximumPower: powers.length ? round(Math.max(...powers), 0) : null,
    averageCadenceSpm: average(cadences, 1),
    ascentMeters: null,
    descentMeters: null,
  };
}

function activityStart(laps: XmlObject[], samples: RawActivitySample[]) {
  return parseDate(laps[0]?.["@StartTime"]) ?? (samples.length ? new Date(samples[0].timestampMs) : null);
}

function tcxDevice(activity: XmlObject) {
  const creator = objectValue(activity.Creator);
  const version = objectValue(creator?.Version);
  const versionText = version
    ? [version.VersionMajor, version.VersionMinor, version.BuildMajor, version.BuildMinor].map(textValue).filter(Boolean).join(".")
    : null;
  return {
    manufacturer: "Garmin",
    product: [textValue(creator?.Name), versionText].filter(Boolean).join(" ") || null,
    serialNumber: textValue(creator?.UnitId),
  };
}

function movingSeconds(samples: RawActivitySample[]) {
  let total = 0;
  let observed = 0;
  for (let index = 0; index < samples.length - 1; index += 1) {
    const seconds = (samples[index + 1].timestampMs - samples[index].timestampMs) / 1000;
    const speed = finiteNumber(samples[index].speedMetersPerSecond);
    if (seconds <= 0 || seconds > 15 || speed === null) continue;
    observed += seconds;
    if (speed >= 0.5) total += seconds;
  }
  return observed > 0 ? total : null;
}

function deriveSpeed(distance: number | null | undefined, previousDistance: number | null | undefined, timestampMs: number, previousTimestampMs: number) {
  if (distance === null || distance === undefined || previousDistance === null || previousDistance === undefined) return null;
  const seconds = (timestampMs - previousTimestampMs) / 1000;
  const delta = distance - previousDistance;
  if (seconds <= 0 || seconds > 30 || delta < 0) return null;
  const speed = delta / seconds;
  return speed <= 50 ? speed : null;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number) {
  const radius = 6_371_000;
  const toRadians = Math.PI / 180;
  const deltaLatitude = (lat2 - lat1) * toRadians;
  const deltaLongitude = (lon2 - lon1) * toRadians;
  const a = Math.sin(deltaLatitude / 2) ** 2
    + Math.cos(lat1 * toRadians) * Math.cos(lat2 * toRadians) * Math.sin(deltaLongitude / 2) ** 2;
  return 2 * radius * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function deepNumber(value: unknown, keys: string[]): number | null {
  if (!value || typeof value !== "object") return null;
  const wanted = new Set(keys.map(normalizedKey));
  const queue: unknown[] = [value];
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      queue.push(...current);
      continue;
    }
    for (const [key, child] of Object.entries(current)) {
      if (wanted.has(normalizedKey(key))) {
        const number = finiteNumber(scalarValue(child));
        if (number !== null) return number;
      }
      if (child && typeof child === "object") queue.push(child);
    }
  }
  return null;
}

function normalizedKey(value: string) {
  return value.replace(/^@/, "").replace(/[^a-z0-9]/gi, "").toLowerCase();
}

function scalarValue(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const object = objectValue(value);
  return object?.Value ?? object?.["#text"] ?? null;
}

function objectValue(value: unknown): XmlObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as XmlObject : null;
}

function arrayValue(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function textValue(value: unknown) {
  const scalar = scalarValue(value);
  if (scalar === null || scalar === undefined) return null;
  const text = String(scalar).trim();
  return text ? text.slice(0, 160) : null;
}

function nonNegative(value: unknown) {
  const number = finiteNumber(value);
  return number !== null && number >= 0 ? number : null;
}

function rounded(value: unknown, digits: number) {
  const number = finiteNumber(value);
  return number === null ? null : round(number, digits);
}

function average(values: number[], digits: number) {
  return values.length ? round(values.reduce((total, value) => total + value, 0) / values.length, digits) : null;
}

function sum(values: Array<number | null>) {
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function isObject(value: XmlObject | null): value is XmlObject {
  return value !== null;
}

function isNumber(value: number | null): value is number {
  return value !== null;
}

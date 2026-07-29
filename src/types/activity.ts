export type ActivityFileType = "fit" | "gpx" | "tcx";
export type ActivitySourceType = ActivityFileType | "strava";

export const CURRENT_ACTIVITY_ANALYZER_VERSION = "activity-parser-v1" as const;

export type ActivityThresholds = {
  hrMax: number;
  ltHr: number;
  ltPower: number;
  vt1Hr?: number | null;
};

export type ActivityThresholdSnapshot = {
  hrMax: number;
  ltHr: number;
  ltPower: number;
  vt1Hr: number | null;
};

export type ActivityMetric = {
  average: number | null;
  maximum: number | null;
};

export type ActivityZone = {
  id: "z1" | "z2" | "z3" | "z4" | "z5";
  label: string;
  min: number;
  max: number | null;
  seconds: number;
  percent: number;
};

export type ActivityZoneDistribution = {
  basis: "lthr" | "lt_power";
  threshold: number;
  recordedSeconds: number;
  zones: ActivityZone[];
};

export type ActivityLap = {
  index: number;
  startOffsetSeconds: number | null;
  durationSeconds: number | null;
  elapsedSeconds: number | null;
  distanceMeters: number | null;
  averagePaceSecondsPerKm: number | null;
  averageHeartRate: number | null;
  maximumHeartRate: number | null;
  averagePower: number | null;
  maximumPower: number | null;
  averageCadenceSpm: number | null;
  ascentMeters: number | null;
  descentMeters: number | null;
};

export type ActivitySample = {
  offsetSeconds: number;
  distanceMeters: number | null;
  heartRate: number | null;
  power: number | null;
  cadenceSpm: number | null;
  altitudeMeters: number | null;
  speedMetersPerSecond: number | null;
};

export type ActivityDevice = {
  manufacturer: string | null;
  product: string | null;
  serialNumber: string | null;
};

export type ActivityHrDrift = {
  percent: number;
  basis: "power" | "speed";
  firstHalf: {
    averageHeartRate: number;
    averageOutput: number;
  };
  secondHalf: {
    averageHeartRate: number;
    averageOutput: number;
  };
};

export type ActivityAnalysis = {
  recordedHeartRateSeconds: number;
  easyHeartRateRange: { min: number; max: number };
  easyHeartRateSeconds: number;
  easyHeartRatePercent: number | null;
  aboveEasyHeartRateSeconds: number;
  aboveEasyHeartRatePercent: number | null;
  recordedPowerSeconds: number;
  easyPowerRange: { min: number; max: number };
  easyPowerSeconds: number;
  easyPowerPercent: number | null;
  heartRateDrift: ActivityHrDrift | null;
  edwards: {
    hrMax: number;
    recordedSeconds: number;
    load: number;
    zones: Array<{
      id: "below" | "z1" | "z2" | "z3" | "z4" | "z5";
      minPercentHrMax: number;
      maxPercentHrMax: number | null;
      seconds: number;
    }>;
  };
};

/**
 * Stable JSON contract stored in activity_files.summary.
 *
 * Running cadence is normalized to total steps per minute. Garmin FIT and GPX
 * running cadence commonly contain one-foot cycles/minute, so values in a
 * plausible one-foot range are doubled before they reach this contract.
 */
export type ActivitySummary = {
  schemaVersion: 1;
  analyzerVersion: typeof CURRENT_ACTIVITY_ANALYZER_VERSION;
  sourceSha256: string;
  sourceFormat: ActivitySourceType;
  thresholds: ActivityThresholdSnapshot;
  name: string | null;
  startTime: string;
  activityDate: string;
  timeZone: "Asia/Bangkok";
  sport: string;
  subSport: string | null;
  durationSeconds: number;
  elapsedSeconds: number;
  movingSeconds: number | null;
  distanceMeters: number;
  averagePaceSecondsPerKm: number | null;
  heartRate: ActivityMetric;
  power: ActivityMetric & { normalized: number | null };
  cadence: ActivityMetric;
  elevation: {
    ascentMeters: number | null;
    descentMeters: number | null;
    minimumMeters: number | null;
    maximumMeters: number | null;
  };
  calories: number | null;
  aerobicTrainingEffect: number | null;
  anaerobicTrainingEffect: number | null;
  heartRateZones: ActivityZoneDistribution;
  powerZones: ActivityZoneDistribution;
  analysis: ActivityAnalysis;
  laps: ActivityLap[];
  samples: ActivitySample[];
  sampleCount: number;
  device: ActivityDevice;
  warnings: string[];
};

export type ActivityProcessingStatus = "uploaded" | "processing" | "ready" | "failed";
export type ActivityRecordSource = "upload" | "strava";

/**
 * Camel-case activity record used by the training UI. Cloud adapters map the
 * snake-case activity_files row into this contract before rendering.
 */
export type ActivityRecord = {
  id: string;
  source: ActivityRecordSource;
  externalActivityId?: string | null;
  name: string;
  size: number;
  uploadedAt: string;
  status: ActivityProcessingStatus;
  fileType?: ActivityFileType | null;
  processedAt?: string | null;
  processingStartedAt?: string | null;
  processingLeaseExpiresAt?: string | null;
  processingAttemptCount?: number;
  analysisVersion?: string | null;
  analysisRevision?: number | null;
  reanalysisTarget?: {
    analyzerVersion?: string;
    schemaVersion?: number;
    thresholds?: Partial<ActivityThresholdSnapshot>;
  } | null;
  reanalysisAttemptCount?: number;
  reanalysisLastError?: string | null;
  reanalysisFailedAt?: string | null;
  parseError?: string | null;
  summary?: ActivitySummary | null;
  feedback?: {
    level: "on_target" | "caution" | "high_load" | "needs_data";
    label: string;
    title: string;
    body: string;
    action: string;
    confidence: number;
  } | null;
  linkedSessionId?: string | null;
  linkSource?: "auto" | "manual" | null;
  matchReason?: string | null;
  matchedAt?: string | null;
  autoMatchDismissedAt?: string | null;
  suggestedSessionId?: string | null;
  matchConfidence?: number | null;
  duplicateOfFileId?: string | null;
};

export type ActivityPlannedSession = {
  id: string;
  plannedFor: string;
  title: string;
  kind?: string | null;
  detail?: string | null;
};

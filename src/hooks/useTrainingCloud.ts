import type { Session, User } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AdaptivePlanProposal,
  AdaptivePlanStatus,
  PersistedAdaptivePlan,
} from "../lib/adaptive-plan";
import { ADAPTIVE_PLAN_ENGINE_VERSION } from "../lib/adaptive-plan";
import { prepareReadinessScreenshot } from "../lib/readiness-image";
import {
  clearPersistedStravaSyncState,
  emptyPersistedStravaSyncState,
  loadPersistedStravaSyncState,
  savePersistedStravaSyncState,
  type PersistedStravaSyncState,
} from "../lib/strava-sync-state";
import { isSupabaseConfigured, supabase } from "../lib/supabase";
import {
  addIsoDateDays,
  isIsoDate as isCalendarIsoDate,
  startOfIsoWeek,
  TRAINING_PLAN_START_DATE,
  toBangkokIsoDate,
  type IsoDate,
} from "../lib/training-calendar";
import {
  CURRENT_ACTIVITY_ANALYZER_VERSION,
  type ActivityFileType,
  type ActivityProcessingStatus,
  type ActivityRecord,
  type ActivitySummary,
} from "../types/activity";
import type {
  StravaConnection,
  StravaOperation,
  StravaSyncCursor,
  StravaSyncMode,
  StravaSyncProgress,
  StravaSyncResult,
} from "../types/integrations";
import {
  emptyReadinessDraft,
  localDateString,
  type DailyReadiness,
  type ParsedReadinessPayload,
  type ReadinessDraft,
  type ReadinessLabel,
} from "../types/readiness";
import type {
  AthleteMetrics,
  CheckIn,
  CoachRatingEvent,
  HyroxDay,
  TrainingSessionId,
  WorkoutKind,
} from "../types/training";

type SyncState = "preview" | "loading" | "synced" | "saving" | "error";

type ProfileRow = Record<string, unknown>;

type ActivityLinkOptions = {
  source?: "auto" | "manual";
  confidence?: number | null;
  reason?: string | null;
};

type StravaSyncOptions = {
  mode?: StravaSyncMode;
};

type StravaSyncOutcome = StravaSyncResult & {
  progress: StravaSyncProgress | null;
};

type MutationContext = {
  epoch: number;
  userId: string;
};

type BackfillRetry = {
  attempts: number;
  kind: "initial" | "lease" | "threshold";
  nextRetryAt: number;
};

const MAX_BACKFILL_ATTEMPTS = 3;
const MAX_SERVER_PROCESSING_ATTEMPTS = 5;
const MAX_STRAVA_SYNC_BATCHES_PER_ACTION = 3;
const MAX_STRAVA_REANALYSIS_BATCHES_PER_ACTION = 500;
const STRAVA_SYNC_RESUME_DELAY_MS = 15 * 60 * 1_000;
const BACKFILL_RETRY_DELAYS_MS = [5_000, 30_000] as const;
const ACTIVITY_LOAD_PAGE_SIZE = 200;

const readinessLabels = new Set<ReadinessLabel>(["poor", "low", "moderate", "high", "prime", "unknown"]);
const workoutKinds = new Set<WorkoutKind>(["rest", "easy", "quality", "hyrox", "long", "race"]);
const activityStatuses = new Set<ActivityProcessingStatus>(["uploaded", "processing", "ready", "failed"]);
const activityFileTypes = new Set<ActivityFileType>(["fit", "gpx", "tcx"]);
const stravaConnectionStatuses = new Set<StravaConnection["status"]>([
  "connected",
  "revoked",
  "error",
]);

function optionalNumber(value: unknown) {
  if (value === null || value === undefined || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function requiredNumber(value: unknown, fallback: number) {
  return optionalNumber(value) ?? fallback;
}

function metricsFromProfile(row: ProfileRow | null, fallback: AthleteMetrics): AthleteMetrics {
  if (!row) return fallback;
  return {
    measuredAt: String(row.threshold_measured_at || fallback.measuredAt),
    source: String(row.threshold_source || fallback.source),
    vo2Max: requiredNumber(row.vo2_max, fallback.vo2Max),
    hrMax: requiredNumber(row.hr_max, fallback.hrMax),
    ltHr: requiredNumber(row.lt_hr, fallback.ltHr),
    ltPaceSeconds: requiredNumber(row.lt_pace_seconds, fallback.ltPaceSeconds),
    ltPower: requiredNumber(row.lt_power, fallback.ltPower),
    weightKg: requiredNumber(row.weight_kg, fallback.weightKg),
    vt1Hr: optionalNumber(row.vt1_hr),
    vt1PaceSeconds: optionalNumber(row.vt1_pace_seconds),
    vt2Hr: optionalNumber(row.vt2_hr),
    vt2PaceSeconds: optionalNumber(row.vt2_pace_seconds),
    benchmarkDistanceKm: optionalNumber(row.benchmark_distance_km),
    benchmarkTimeSeconds: optionalNumber(row.benchmark_time_seconds),
    benchmarkDate: row.benchmark_date ? String(row.benchmark_date) : undefined,
  };
}

function profileSeed(userId: string, metrics: AthleteMetrics) {
  return {
    user_id: userId,
    display_name: "อ๊อฟ",
    age: 31,
    sex: "male",
    height_cm: 176,
    weight_kg: metrics.weightKg,
    device_name: "Forerunner 965 + HRM 600",
    hyrox_day: "sat",
    threshold_measured_at: metrics.measuredAt,
    threshold_source: metrics.source,
    vo2_max: metrics.vo2Max,
    hr_max: metrics.hrMax,
    lt_hr: metrics.ltHr,
    lt_pace_seconds: metrics.ltPaceSeconds,
    lt_power: metrics.ltPower,
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "เกิดข้อผิดพลาดระหว่างเชื่อมต่อ Supabase";
}

function stringArray(value: unknown) {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string") {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function stravaConnectionFromPayload(value: unknown): StravaConnection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const status = stravaConnectionStatuses.has(row.status as StravaConnection["status"])
    ? row.status as StravaConnection["status"]
    : row.connected === true
      ? "connected"
      : null;
  if (!status) return null;

  const athleteId = row.athleteId ?? row.athlete_id;
  const firstName = String(row.firstname ?? row.firstName ?? "").trim();
  const lastName = String(row.lastname ?? row.lastName ?? "").trim();
  const athleteName = String(
    row.athleteName
      ?? row.athlete_name
      ?? [firstName, lastName].filter(Boolean).join(" ")
      ?? "",
  ).trim();
  return {
    status,
    athleteId: athleteId === null || athleteId === undefined ? "" : String(athleteId),
    athleteName: athleteName || "Strava athlete",
    profileImageUrl: row.profileImageUrl
      ? String(row.profileImageUrl)
      : row.profile_image_url
        ? String(row.profile_image_url)
        : row.profile
          ? String(row.profile)
          : null,
    scope: stringArray(row.scope),
    connectedAt: row.connectedAt
      ? String(row.connectedAt)
      : row.connected_at
        ? String(row.connected_at)
        : null,
    lastSyncedAt: row.lastSyncedAt
      ? String(row.lastSyncedAt)
      : row.last_synced_at
        ? String(row.last_synced_at)
        : null,
    historyBackfilledAt: row.historyBackfilledAt
      ? String(row.historyBackfilledAt)
      : row.history_backfilled_at
        ? String(row.history_backfilled_at)
        : null,
    automaticSync: row.automaticSync !== false,
  };
}

function stravaSyncResultFromPayload(value: unknown): StravaSyncResult {
  const row = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  return {
    imported: requiredNumber(row.imported, 0),
    updated: requiredNumber(row.updated, 0),
    deleted: requiredNumber(row.deleted, 0),
    skipped: requiredNumber(row.skipped, 0),
    failed: requiredNumber(row.failed, 0),
  };
}

function stravaSyncProgressFromPayload(
  value: unknown,
  expectedMode: StravaSyncMode,
): StravaSyncProgress | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.mode !== expectedMode) return null;
  const hasMore = row.hasMore === true;
  const rawCursor = hasMore
    && row.nextCursor
    && typeof row.nextCursor === "object"
    && !Array.isArray(row.nextCursor)
    ? row.nextCursor as Record<string, unknown>
    : null;
  const nextCursor = rawCursor?.version === 1 && rawCursor.mode === expectedMode
    ? rawCursor as StravaSyncCursor
    : null;
  if (hasMore && !nextCursor) return null;
  return {
    mode: expectedMode,
    batchSize: requiredNumber(row.batchSize, 0),
    processed: requiredNumber(row.processed, 0),
    processedTotal: requiredNumber(row.processedTotal, 0),
    failedTotal: requiredNumber(row.failedTotal, 0),
    total: row.total === null || row.total === undefined
      ? null
      : requiredNumber(row.total, 0),
    hasMore,
    nextCursor,
  };
}

function addStravaSyncResult(
  current: StravaSyncResult,
  next: StravaSyncResult,
): StravaSyncResult {
  return {
    imported: current.imported + next.imported,
    updated: current.updated + next.updated,
    deleted: current.deleted + next.deleted,
    skipped: current.skipped + next.skipped,
    failed: current.failed + next.failed,
  };
}

async function authenticatedApi(
  path: string,
  accessToken: string,
  init: RequestInit = {},
) {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${accessToken}`);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, { ...init, headers });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof payload.error === "string" ? payload.error : "Strava request failed");
  }
  return payload;
}

function readinessLabel(value: unknown): ReadinessLabel {
  return readinessLabels.has(value as ReadinessLabel) ? value as ReadinessLabel : "unknown";
}

function requiredWorkoutKind(value: unknown): WorkoutKind {
  if (workoutKinds.has(value as WorkoutKind)) return value as WorkoutKind;
  throw new Error("ข้อมูลชนิดการซ้อมบน cloud ไม่ถูกต้อง");
}

function requiredIsoDate(value: unknown, label: string): IsoDate {
  const candidate = typeof value === "string" ? value : "";
  if (isCalendarIsoDate(candidate)) return candidate;
  throw new Error(`${label} บน cloud ไม่ใช่วันที่ ISO ที่ถูกต้อง`);
}

function checkInFromRow(row: Record<string, unknown>): CheckIn {
  const plannedFor = requiredIsoDate(row.planned_for, "วันที่ซ้อม");
  const workoutKind = requiredWorkoutKind(row.workout_kind);
  const expectedSessionId = `${plannedFor}:${workoutKind}` as TrainingSessionId;

  return {
    sessionId: expectedSessionId,
    plannedFor,
    workoutKind,
    rpe: Number(row.rpe),
    soreness: Number(row.soreness),
    sleep: String(row.sleep_hours ?? ""),
    pain: Boolean(row.pain),
    note: String(row.note || ""),
    actualMinutes: row.actual_minutes === null ? "" : String(row.actual_minutes),
    distanceKm: row.distance_km === null ? "" : String(row.distance_km),
    completedAt: String(row.completed_at),
  };
}

function nullableNumber(value: unknown) {
  return value === null || value === undefined || value === "" ? null : optionalNumber(value) ?? null;
}

function readinessFromRow(row: Record<string, unknown>): DailyReadiness {
  return {
    id: String(row.id),
    readinessDate: String(row.readiness_date),
    readinessScore: nullableNumber(row.readiness_score),
    readinessLabel: readinessLabel(row.readiness_label),
    sleepScore: nullableNumber(row.sleep_score),
    recoveryHours: nullableNumber(row.recovery_hours),
    hrvStatus: String(row.hrv_status || ""),
    acuteLoadStatus: String(row.acute_load_status || ""),
    sleepHistoryStatus: String(row.sleep_history_status || ""),
    stressHistoryStatus: String(row.stress_history_status || ""),
    energy: requiredNumber(row.energy, 3),
    legSoreness: requiredNumber(row.leg_soreness, 0),
    workStress: requiredNumber(row.work_stress, 3),
    pain: Boolean(row.pain),
    illness: Boolean(row.illness),
    notes: String(row.notes || ""),
    sourceImportId: row.source_import_id ? String(row.source_import_id) : undefined,
    source: row.source === "manual" ? "manual" : "garmin_screenshot",
    confirmedAt: String(row.confirmed_at || row.updated_at || row.created_at || new Date().toISOString()),
  };
}

function activityFromRow(row: Record<string, unknown>): ActivityRecord {
  const status = activityStatuses.has(row.status as ActivityProcessingStatus)
    ? row.status as ActivityProcessingStatus
    : "uploaded";
  const fileType = activityFileTypes.has(row.file_type as ActivityFileType)
    ? row.file_type as ActivityFileType
    : null;
  const summary = row.summary && typeof row.summary === "object"
    ? row.summary as ActivitySummary
    : null;

  return {
    id: String(row.id),
    source: "upload",
    externalActivityId: null,
    name: String(row.original_name || "activity"),
    size: requiredNumber(row.size_bytes, 0),
    uploadedAt: String(row.uploaded_at || new Date().toISOString()),
    status,
    fileType,
    processedAt: row.processed_at ? String(row.processed_at) : null,
    processingStartedAt: row.processing_started_at ? String(row.processing_started_at) : null,
    processingLeaseExpiresAt: row.processing_lease_expires_at ? String(row.processing_lease_expires_at) : null,
    processingAttemptCount: requiredNumber(row.processing_attempt_count, 0),
    analysisVersion: row.analysis_version ? String(row.analysis_version) : null,
    analysisRevision: nullableNumber(row.analysis_revision),
    reanalysisTarget: row.reanalysis_target && typeof row.reanalysis_target === "object"
      ? row.reanalysis_target as ActivityRecord["reanalysisTarget"]
      : null,
    reanalysisAttemptCount: requiredNumber(row.reanalysis_attempt_count, 0),
    reanalysisLastError: row.reanalysis_last_error ? String(row.reanalysis_last_error) : null,
    reanalysisFailedAt: row.reanalysis_failed_at ? String(row.reanalysis_failed_at) : null,
    parseError: row.parse_error ? String(row.parse_error) : null,
    summary,
    linkedSessionId: row.planned_session_id ? String(row.planned_session_id) : null,
    linkSource: row.link_source === "auto" || row.link_source === "manual" ? row.link_source : null,
    matchConfidence: nullableNumber(row.match_confidence),
    matchReason: row.match_reason ? String(row.match_reason) : null,
    matchedAt: row.matched_at ? String(row.matched_at) : null,
    autoMatchDismissedAt: row.auto_match_dismissed_at ? String(row.auto_match_dismissed_at) : null,
    duplicateOfFileId: row.duplicate_of_file_id ? String(row.duplicate_of_file_id) : null,
  };
}

function stravaActivityFromRow(row: Record<string, unknown>): ActivityRecord {
  const summary = row.summary && typeof row.summary === "object"
    ? row.summary as ActivitySummary
    : null;
  const validSummary = summary?.schemaVersion === 1
    && summary.sourceFormat === "strava";
  const canonicalActivityDate = isCalendarIsoDate(String(row.activity_date || ""))
    ? String(row.activity_date) as IsoDate
    : null;
  return {
    id: String(row.id),
    source: "strava",
    externalActivityId: row.strava_activity_id === null || row.strava_activity_id === undefined
      ? null
      : String(row.strava_activity_id),
    name: String(row.name || summary?.name || "Strava activity"),
    size: 0,
    uploadedAt: String(row.last_synced_at || row.created_at || row.start_date || new Date().toISOString()),
    status: validSummary ? "ready" : "failed",
    fileType: null,
    processedAt: row.last_synced_at ? String(row.last_synced_at) : null,
    analysisVersion: validSummary ? summary.analyzerVersion : null,
    analysisRevision: validSummary ? 1 : null,
    parseError: validSummary ? null : "Strava ส่งข้อมูลกิจกรรมมาไม่ครบ กรุณากด Sync ใหม่",
    summary: validSummary
      ? {
          ...summary,
          // Strava's persisted local activity date is also the date enforced
          // by the plan-link constraint. Keep UI matching on that same day.
          activityDate: canonicalActivityDate ?? summary.activityDate,
        }
      : null,
    linkedSessionId: row.planned_session_id ? String(row.planned_session_id) : null,
    linkSource: row.link_source === "auto" || row.link_source === "manual" ? row.link_source : null,
    matchConfidence: nullableNumber(row.match_confidence),
    matchReason: row.match_reason ? String(row.match_reason) : null,
    matchedAt: row.linked_at ? String(row.linked_at) : null,
    autoMatchDismissedAt: row.auto_match_dismissed_at ? String(row.auto_match_dismissed_at) : null,
    duplicateOfFileId: null,
  };
}

function withCrossSourceDuplicates(activities: ActivityRecord[]) {
  const uploaded = activities.filter(
    (activity) =>
      activity.source === "upload"
      && activity.status === "ready"
      && activity.summary
      && !activity.duplicateOfFileId,
  );

  return activities.map((activity) => {
    if (
      activity.source !== "strava"
      || activity.status !== "ready"
      || !activity.summary
      || activity.duplicateOfFileId
    ) {
      return activity;
    }
    const activityStart = Date.parse(activity.summary.startTime);
    const activityDuration = activity.summary.elapsedSeconds || activity.summary.durationSeconds;
    const match = uploaded.find((candidate) => {
      if (!candidate.summary) return false;
      const candidateStart = Date.parse(candidate.summary.startTime);
      if (
        !Number.isFinite(activityStart)
        || !Number.isFinite(candidateStart)
        || Math.abs(activityStart - candidateStart) > 90_000
      ) {
        return false;
      }
      const distanceTolerance = Math.max(
        200,
        Math.max(activity.summary!.distanceMeters, candidate.summary.distanceMeters) * 0.03,
      );
      if (
        Math.abs(activity.summary!.distanceMeters - candidate.summary.distanceMeters)
        > distanceTolerance
      ) {
        return false;
      }
      const candidateDuration = candidate.summary.elapsedSeconds || candidate.summary.durationSeconds;
      const durationTolerance = Math.max(120, Math.max(activityDuration, candidateDuration) * 0.03);
      return Math.abs(activityDuration - candidateDuration) <= durationTolerance;
    });
    return match ? { ...activity, duplicateOfFileId: match.id } : activity;
  });
}

function sortActivitiesByStartTime(activities: ActivityRecord[]) {
  return activities.sort((left, right) => {
    const leftTime = left.summary?.startTime || left.uploadedAt;
    const rightTime = right.summary?.startTime || right.uploadedAt;
    return rightTime.localeCompare(leftTime) || right.id.localeCompare(left.id);
  });
}

function activityAnalysisIsStale(activity: ActivityRecord, metrics: AthleteMetrics) {
  if (
    (activity.status !== "ready" && activity.status !== "failed")
    || !activity.summary
    || activity.duplicateOfFileId
  ) return false;
  const snapshot = activity.summary.thresholds;
  return activity.analysisVersion !== CURRENT_ACTIVITY_ANALYZER_VERSION
    || snapshot.hrMax !== metrics.hrMax
    || snapshot.ltHr !== metrics.ltHr
    || snapshot.ltPower !== metrics.ltPower
    || snapshot.vt1Hr !== (metrics.vt1Hr ?? null);
}

function activityReanalysisTargetIsCurrent(
  activity: ActivityRecord,
  metrics: AthleteMetrics,
) {
  const target = activity.reanalysisTarget;
  const thresholds = target?.thresholds;
  return target?.analyzerVersion === CURRENT_ACTIVITY_ANALYZER_VERSION
    && target.schemaVersion === 1
    && thresholds?.hrMax === metrics.hrMax
    && thresholds.ltHr === metrics.ltHr
    && thresholds.ltPower === metrics.ltPower
    && thresholds.vt1Hr === (metrics.vt1Hr ?? null);
}

function activityHasProcessingAttemptRemaining(
  activity: ActivityRecord,
  metrics: AthleteMetrics,
) {
  if (activity.summary) {
    return !activityReanalysisTargetIsCurrent(activity, metrics)
      || (activity.reanalysisAttemptCount ?? 0) < MAX_SERVER_PROCESSING_ATTEMPTS;
  }
  return (activity.processingAttemptCount ?? 0) < MAX_SERVER_PROCESSING_ATTEMPTS;
}

function processingLeaseExpired(activity: ActivityRecord) {
  if (activity.status !== "processing") return false;
  const expiresAt = Date.parse(activity.processingLeaseExpiresAt || "");
  return !Number.isFinite(expiresAt) || expiresAt <= Date.now();
}

function adaptivePlanFromRow(row: Record<string, unknown>): PersistedAdaptivePlan | null {
  const status = row.status;
  const proposal = row.recommendation;
  if (
    !["proposed", "accepted", "dismissed", "reverted"].includes(String(status))
    || !proposal
    || typeof proposal !== "object"
    || Array.isArray(proposal)
  ) {
    return null;
  }
  const candidate = proposal as Partial<AdaptivePlanProposal>;
  const validPrescription = (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const execution = (value as Record<string, unknown>).execution;
    return execution === "scheduled" || execution === "optional" || execution === "skip";
  };
  const validChanges = Array.isArray(candidate.changes)
    && candidate.changes.every((change) =>
      change
      && typeof change === "object"
      && !Array.isArray(change)
      && typeof (change as Record<string, unknown>).sessionId === "string"
      && isCalendarIsoDate(String((change as Record<string, unknown>).plannedFor ?? ""))
      && ["reduce", "deintensify", "progress", "skip"].includes(
        String((change as Record<string, unknown>).decision ?? ""),
      )
      && validPrescription((change as Record<string, unknown>).before)
      && validPrescription((change as Record<string, unknown>).after)
      && Array.isArray((change as Record<string, unknown>).reasons));
  if (
    typeof candidate.recommendationKey !== "string"
    || typeof candidate.baseFingerprint !== "string"
    || !/^[0-9a-f]{64}$/.test(candidate.baseFingerprint)
    || typeof candidate.inputFingerprint !== "string"
    || !/^[0-9a-f]{64}$/.test(candidate.inputFingerprint)
    || candidate.engineVersion !== ADAPTIVE_PLAN_ENGINE_VERSION
    || !isCalendarIsoDate(String(candidate.weekStart ?? ""))
    || !isCalendarIsoDate(String(candidate.horizonEnd ?? ""))
    || typeof candidate.confidence !== "number"
    || candidate.confidence < 0
    || candidate.confidence > 100
    || typeof candidate.actionable !== "boolean"
    || typeof candidate.safetyLocked !== "boolean"
    || !Array.isArray(candidate.sourceActivityIds)
    || !Array.isArray(candidate.missingInputs)
    || !validChanges
  ) {
    return null;
  }
  return {
    id: String(row.id),
    status: status as AdaptivePlanStatus,
    proposal: candidate as AdaptivePlanProposal,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at),
    acceptedAt: row.accepted_at ? String(row.accepted_at) : null,
    dismissedAt: row.dismissed_at ? String(row.dismissed_at) : null,
    revertedAt: row.reverted_at ? String(row.reverted_at) : null,
  };
}

function sortReadinessHistory(entries: DailyReadiness[]) {
  return [...entries].sort((left, right) =>
    right.readinessDate.localeCompare(left.readinessDate)
      || right.confirmedAt.localeCompare(left.confirmedAt));
}

function isReadinessDate(value: unknown): value is IsoDate {
  if (typeof value !== "string" || !isCalendarIsoDate(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 2000 && year <= 2100;
}

function draftFromParsed(
  parsed: Partial<ParsedReadinessPayload> | null,
  fallbackDate: IsoDate,
  importId: string,
  imageName: string,
): ReadinessDraft {
  const draft = emptyReadinessDraft(isReadinessDate(parsed?.capturedDate) ? parsed.capturedDate : fallbackDate);
  return {
    ...draft,
    importId,
    imageName,
    readinessScore: nullableNumber(parsed?.readinessScore),
    readinessLabel: readinessLabel(parsed?.readinessLabel),
    sleepScore: nullableNumber(parsed?.sleepScore),
    recoveryHours: nullableNumber(parsed?.recoveryHours),
    hrvStatus: String(parsed?.hrvStatus || ""),
    acuteLoadStatus: String(parsed?.acuteLoadStatus || ""),
    sleepHistoryStatus: String(parsed?.sleepHistoryStatus || ""),
    stressHistoryStatus: String(parsed?.stressHistoryStatus || ""),
    notes: String(parsed?.notes || ""),
    confidence: nullableNumber(parsed?.confidence),
  };
}

function assertRange(label: string, value: number | null, min: number, max: number) {
  if (value !== null && (!Number.isFinite(value) || value < min || value > max)) {
    throw new Error(`${label} ต้องอยู่ระหว่าง ${min}–${max}`);
  }
}

export function useTrainingCloud(defaultMetrics: AthleteMetrics, currentWeekStart: IsoDate) {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(!isSupabaseConfigured);
  const [dataReady, setDataReady] = useState(!isSupabaseConfigured);
  const [syncState, setSyncState] = useState<SyncState>(isSupabaseConfigured ? "loading" : "preview");
  const [cloudError, setCloudError] = useState("");
  const [checkIns, setCheckIns] = useState<Record<string, CheckIn>>({});
  const [uploads, setUploads] = useState<ActivityRecord[]>([]);
  const [processingActivityIds, setProcessingActivityIds] = useState<string[]>([]);
  const [hyroxDay, setHyroxDayState] = useState<HyroxDay>("sat");
  const [hyroxDaysByWeek, setHyroxDaysByWeek] = useState<Record<string, HyroxDay>>({});
  const [lockedSessionIds, setLockedSessionIds] = useState<string[]>([]);
  const [metrics, setMetricsState] = useState<AthleteMetrics>(defaultMetrics);
  const [coachRatings, setCoachRatings] = useState<CoachRatingEvent[]>([]);
  const [adaptivePlans, setAdaptivePlans] = useState<PersistedAdaptivePlan[]>([]);
  const [readinessHistory, setReadinessHistory] = useState<DailyReadiness[]>([]);
  const [stravaConnection, setStravaConnection] = useState<StravaConnection | null>(null);
  const [stravaOperation, setStravaOperation] = useState<StravaOperation>("idle");
  const [stravaError, setStravaError] = useState("");
  const [stravaStatusReady, setStravaStatusReady] = useState(!isSupabaseConfigured);
  const [stravaSyncResumeAt, setStravaSyncResumeAt] = useState<number | null>(null);
  const [stravaContinuationVersion, setStravaContinuationVersion] = useState(0);
  const [backfillRetryVersion, setBackfillRetryVersion] = useState(0);
  const hyroxSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const latestHyroxMutationRef = useRef(0);
  const optimisticHyroxDayRef = useRef<HyroxDay>("sat");
  const latestLockMutationRef = useRef(0);
  const optimisticLockedSessionIdsRef = useRef<string[]>([]);
  const processingActivitiesRef = useRef(new Set<string>());
  const backfillRetriesRef = useRef(new Map<string, BackfillRetry>());
  const uploadsRef = useRef<ActivityRecord[]>([]);
  const activityLinkQueuesRef = useRef(new Map<string, Promise<void>>());
  const activityLinkVersionsRef = useRef(new Map<string, number>());
  const stravaSyncCursorRef = useRef<Record<StravaSyncMode, StravaSyncCursor | null>>({
    sync: null,
    reanalyze: null,
  });
  const stravaConnectionRef = useRef<StravaConnection | null>(null);
  const stravaOperationQueueRef = useRef<Promise<void>>(Promise.resolve());
  const automaticStravaContinuationRef = useRef(new Set<string>());
  const stravaSyncResumeAtRef = useRef<number | null>(null);
  const pendingSaveCountRef = useRef(0);
  const pendingSaveErrorRef = useRef("");
  const loadGenerationRef = useRef(0);
  const mutationEpochRef = useRef(0);
  const activeUserIdRef = useRef<string | null>(null);

  const updateMutationIdentity = useCallback((nextSession: Session | null) => {
    const nextUserId = nextSession?.user.id ?? null;
    if (activeUserIdRef.current === nextUserId) return;
    mutationEpochRef.current += 1;
    activeUserIdRef.current = nextUserId;
  }, []);

  const mutationContextFor = useCallback((userId: string): MutationContext => ({
    epoch: mutationEpochRef.current,
    userId,
  }), []);

  const mutationIsCurrent = useCallback((context: MutationContext) =>
    context.epoch === mutationEpochRef.current
    && context.userId === activeUserIdRef.current, []);

  const setStravaResumeAt = useCallback((value: number | null) => {
    stravaSyncResumeAtRef.current = value;
    setStravaSyncResumeAt(value);
  }, []);

  const persistStravaSyncState = useCallback((
    userId: string,
    connectedAt: string | null | undefined,
  ) => {
    if (typeof window === "undefined" || !connectedAt) return;
    const state: PersistedStravaSyncState = {
      ...emptyPersistedStravaSyncState(connectedAt),
      cursors: { ...stravaSyncCursorRef.current },
      syncResumeAt: stravaSyncResumeAtRef.current,
    };
    try {
      savePersistedStravaSyncState(window.localStorage, userId, state);
    } catch {
      // Storage can be disabled or full. The in-memory cursor remains valid for
      // this visit, and the server still validates every continuation cursor.
    }
  }, []);

  const applyStravaConnection = useCallback((
    userId: string,
    connection: StravaConnection | null,
    hydrateCursors = false,
  ) => {
    stravaConnectionRef.current = connection;
    setStravaConnection(connection);
    if (!hydrateCursors) return;

    if (
      typeof window === "undefined"
      || !connection?.connectedAt
      || connection.status !== "connected"
    ) {
      stravaSyncCursorRef.current = { sync: null, reanalyze: null };
      setStravaResumeAt(null);
      return;
    }
    const persisted = loadPersistedStravaSyncState(
      window.localStorage,
      userId,
      connection.connectedAt,
    );
    const nextPersisted = connection.historyBackfilledAt
      ? {
          ...persisted,
          cursors: { ...persisted.cursors, sync: null },
          syncResumeAt: null,
        }
      : persisted;
    stravaSyncCursorRef.current = { ...nextPersisted.cursors };
    setStravaResumeAt(nextPersisted.syncResumeAt);
    try {
      savePersistedStravaSyncState(window.localStorage, userId, nextPersisted);
    } catch {
      // See persistStravaSyncState: localStorage is only a continuation aid.
    }
  }, [setStravaResumeAt]);

  const enqueueStravaOperation = useCallback(function enqueue<T>(
    operation: StravaOperation,
    context: MutationContext,
    action: () => Promise<T>,
  ): Promise<T> {
    const execution = stravaOperationQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (!mutationIsCurrent(context)) {
          throw new Error("session เปลี่ยนระหว่างทำรายการ Strava");
        }
        setStravaOperation(operation);
        return action();
      });
    const settled = execution.then(() => undefined, () => undefined);
    stravaOperationQueueRef.current = settled;
    return execution.finally(() => {
      if (
        stravaOperationQueueRef.current === settled
        && mutationIsCurrent(context)
      ) {
        setStravaOperation("idle");
      }
    });
  }, [mutationIsCurrent]);

  useEffect(() => {
    uploadsRef.current = uploads;
  }, [uploads]);

  useEffect(() => {
    if (!supabase) return;
    let active = true;

    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) setCloudError(error.message);
      updateMutationIdentity(data.session);
      setSession(data.session);
      setAuthReady(true);
      if (!data.session) {
        setDataReady(true);
        setSyncState("synced");
      }
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      const identityChanged = activeUserIdRef.current !== (nextSession?.user.id ?? null);
      updateMutationIdentity(nextSession);
      setSession(nextSession);
      setAuthReady(true);
      if (identityChanged && nextSession) {
        loadGenerationRef.current += 1;
        setCheckIns({});
        setUploads([]);
        setProcessingActivityIds([]);
        processingActivitiesRef.current.clear();
        backfillRetriesRef.current.clear();
        setBackfillRetryVersion((current) => current + 1);
        activityLinkQueuesRef.current.clear();
        activityLinkVersionsRef.current.clear();
        stravaSyncCursorRef.current = { sync: null, reanalyze: null };
        stravaConnectionRef.current = null;
        automaticStravaContinuationRef.current.clear();
        setStravaResumeAt(null);
        hyroxSaveQueueRef.current = Promise.resolve();
        latestHyroxMutationRef.current = 0;
        latestLockMutationRef.current = 0;
        pendingSaveCountRef.current = 0;
        pendingSaveErrorRef.current = "";
        setCoachRatings([]);
        setAdaptivePlans([]);
        setReadinessHistory([]);
        setStravaConnection(null);
        setStravaOperation("idle");
        setStravaError("");
        setStravaStatusReady(false);
        setMetricsState(defaultMetrics);
        optimisticHyroxDayRef.current = "sat";
        optimisticLockedSessionIdsRef.current = [];
        setHyroxDayState("sat");
        setHyroxDaysByWeek({});
        setLockedSessionIds([]);
        setDataReady(false);
        setSyncState("loading");
      }
      if (!nextSession) {
        loadGenerationRef.current += 1;
        setCheckIns({});
        setUploads([]);
        setProcessingActivityIds([]);
        processingActivitiesRef.current.clear();
        backfillRetriesRef.current.clear();
        setBackfillRetryVersion((current) => current + 1);
        activityLinkQueuesRef.current.clear();
        activityLinkVersionsRef.current.clear();
        stravaSyncCursorRef.current = { sync: null, reanalyze: null };
        stravaConnectionRef.current = null;
        automaticStravaContinuationRef.current.clear();
        setStravaResumeAt(null);
        hyroxSaveQueueRef.current = Promise.resolve();
        latestHyroxMutationRef.current = 0;
        pendingSaveCountRef.current = 0;
        pendingSaveErrorRef.current = "";
        setCoachRatings([]);
        setAdaptivePlans([]);
        setReadinessHistory([]);
        setStravaConnection(null);
        setStravaOperation("idle");
        setStravaError("");
        setStravaStatusReady(true);
        setMetricsState(defaultMetrics);
        optimisticHyroxDayRef.current = "sat";
        latestLockMutationRef.current = 0;
        optimisticLockedSessionIdsRef.current = [];
        setHyroxDayState("sat");
        setHyroxDaysByWeek({});
        setLockedSessionIds([]);
        setDataReady(true);
        setSyncState("synced");
      }
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [defaultMetrics, setStravaResumeAt, updateMutationIdentity]);

  const loadCloudData = useCallback(async (user: User, generation: number) => {
    const client = supabase;
    if (!client) return;
    if (generation !== loadGenerationRef.current) return;
    setDataReady(false);
    setSyncState("loading");
    setCloudError("");

    try {
      const loadActivityRows = async () => {
        const rows: Record<string, unknown>[] = [];
        const seenIds = new Set<string>();

        for (let from = 0; ; from += ACTIVITY_LOAD_PAGE_SIZE) {
          if (generation !== loadGenerationRef.current) return rows;
          const result = await client
            .from("activity_files")
            .select("*")
            .eq("user_id", user.id)
            .order("uploaded_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, from + ACTIVITY_LOAD_PAGE_SIZE - 1);
          if (result.error) throw result.error;

          const page = (result.data || []) as Record<string, unknown>[];
          page.forEach((row) => {
            const id = String(row.id);
            if (seenIds.has(id)) return;
            seenIds.add(id);
            rows.push(row);
          });
          if (page.length < ACTIVITY_LOAD_PAGE_SIZE) return rows;
        }
      };

      const loadStravaActivityRows = async () => {
        const rows: Record<string, unknown>[] = [];
        const seenIds = new Set<string>();

        for (let from = 0; ; from += ACTIVITY_LOAD_PAGE_SIZE) {
          if (generation !== loadGenerationRef.current) return rows;
          const result = await client
            .from("strava_activities")
            .select("*")
            .eq("user_id", user.id)
            .is("deleted_at", null)
            .order("start_date", { ascending: false })
            .order("id", { ascending: false })
            .range(from, from + ACTIVITY_LOAD_PAGE_SIZE - 1);
          if (result.error) throw result.error;

          const page = (result.data || []) as Record<string, unknown>[];
          page.forEach((row) => {
            const id = String(row.id);
            if (seenIds.has(id)) return;
            seenIds.add(id);
            rows.push(row);
          });
          if (page.length < ACTIVITY_LOAD_PAGE_SIZE) return rows;
        }
      };

      let profileResult = await client
        .from("athlete_profiles")
        .select("*")
        .eq("user_id", user.id)
        .maybeSingle();

      if (profileResult.error) throw profileResult.error;
      if (!profileResult.data) {
        const seeded = await client
          .from("athlete_profiles")
          .upsert(profileSeed(user.id, defaultMetrics), { onConflict: "user_id" })
          .select("*")
          .single();
        if (seeded.error) throw seeded.error;
        profileResult = seeded;
      }

      const [
        checkInResult,
        uploadRows,
        stravaRows,
        ratingResult,
        readinessResult,
        weeklyPreferenceHistoryResult,
        adaptivePlanResult,
      ] = await Promise.all([
        client.from("workout_checkins").select("*").eq("user_id", user.id).order("completed_at"),
        loadActivityRows(),
        loadStravaActivityRows(),
        client.from("coach_ratings").select("*").eq("user_id", user.id).order("created_at"),
        client.from("daily_readiness").select("*").eq("user_id", user.id).order("readiness_date", { ascending: false }).limit(90),
        client
          .from("weekly_plan_preferences")
          .select("week_start,hyrox_day,locked_session_ids")
          .eq("user_id", user.id)
          .gte("week_start", TRAINING_PLAN_START_DATE)
          .lte("week_start", currentWeekStart)
          .order("week_start"),
        client
          .from("coach_recommendations")
          .select("*")
          .eq("user_id", user.id)
          .eq("engine", "adaptive-plan")
          .eq("week_start", currentWeekStart)
          .order("updated_at", { ascending: false }),
      ]);

      if (checkInResult.error) throw checkInResult.error;
      if (ratingResult.error) throw ratingResult.error;
      if (readinessResult.error) throw readinessResult.error;
      if (weeklyPreferenceHistoryResult.error) throw weeklyPreferenceHistoryResult.error;
      if (adaptivePlanResult.error) throw adaptivePlanResult.error;

      const nextCheckIns = Object.fromEntries(
        (checkInResult.data || []).map((row) => {
          const checkIn = checkInFromRow(row as Record<string, unknown>);
          return [checkIn.sessionId, checkIn];
        }),
      );

      if (generation !== loadGenerationRef.current) return;
      setMetricsState(metricsFromProfile(profileResult.data as ProfileRow, defaultMetrics));
      const profileHyroxDay: HyroxDay = profileResult.data.hyrox_day === "sun" ? "sun" : "sat";
      const nextHyroxDaysByWeek: Record<string, HyroxDay> = {};
      for (
        let weekStart = TRAINING_PLAN_START_DATE;
        weekStart <= currentWeekStart;
        weekStart = addIsoDateDays(weekStart, 7)
      ) {
        nextHyroxDaysByWeek[weekStart] = profileHyroxDay;
      }
      (weeklyPreferenceHistoryResult.data || []).forEach((row) => {
        const weekStart = String(row.week_start || "");
        if (!isCalendarIsoDate(weekStart)) return;
        nextHyroxDaysByWeek[weekStart] = row.hyrox_day === "sun" ? "sun" : "sat";
      });
      const currentWeeklyPreference = (weeklyPreferenceHistoryResult.data || []).find(
        (row) => String(row.week_start) === currentWeekStart,
      );
      const nextHyroxDay = nextHyroxDaysByWeek[currentWeekStart] ?? profileHyroxDay;
      optimisticHyroxDayRef.current = nextHyroxDay;
      setHyroxDayState(nextHyroxDay);
      setHyroxDaysByWeek(nextHyroxDaysByWeek);
      const nextLockedSessionIds = Array.isArray(currentWeeklyPreference?.locked_session_ids)
        ? currentWeeklyPreference.locked_session_ids.map(String)
        : [];
      optimisticLockedSessionIdsRef.current = nextLockedSessionIds;
      setLockedSessionIds(nextLockedSessionIds);
      setCheckIns(nextCheckIns);
      setUploads(withCrossSourceDuplicates(sortActivitiesByStartTime([
        ...uploadRows.map(activityFromRow),
        ...stravaRows.map(stravaActivityFromRow),
      ])));
      setCoachRatings((ratingResult.data || []).map((row) => ({
        recommendationId: row.recommendation_id,
        rating: row.rating,
        createdAt: row.created_at,
      })));
      setAdaptivePlans(
        (adaptivePlanResult.data || [])
          .map((row) => adaptivePlanFromRow(row as Record<string, unknown>))
          .filter((plan): plan is PersistedAdaptivePlan => plan !== null),
      );
      setReadinessHistory(sortReadinessHistory(
        (readinessResult.data || []).map((row) => readinessFromRow(row as Record<string, unknown>)),
      ));
      setSyncState("synced");
    } catch (error) {
      if (generation !== loadGenerationRef.current) return;
      setCloudError(errorMessage(error));
      setSyncState("error");
    } finally {
      if (generation === loadGenerationRef.current) setDataReady(true);
    }
  }, [currentWeekStart, defaultMetrics]);

  const refreshStravaConnection = useCallback(() => {
    const cloudSession = session;
    if (!cloudSession) {
      stravaConnectionRef.current = null;
      setStravaConnection(null);
      setStravaOperation("idle");
      setStravaError("");
      setStravaStatusReady(true);
      return Promise.resolve(null);
    }
    const context = mutationContextFor(cloudSession.user.id);
    setStravaStatusReady(false);
    return enqueueStravaOperation("loading", context, async () => {
      setStravaError("");
      try {
        const payload = await authenticatedApi(
          "/api/strava/status",
          cloudSession.access_token,
        );
        if (!mutationIsCurrent(context)) return null;
        const connection = stravaConnectionFromPayload(
          payload.connection ?? (payload.connected ? payload : null),
        );
        applyStravaConnection(cloudSession.user.id, connection, true);
        return connection;
      } catch (error) {
        if (mutationIsCurrent(context)) setStravaError(errorMessage(error));
        return null;
      } finally {
        if (mutationIsCurrent(context)) setStravaStatusReady(true);
      }
    }).catch(() => null);
  }, [
    applyStravaConnection,
    enqueueStravaOperation,
    mutationContextFor,
    mutationIsCurrent,
    session,
  ]);

  useEffect(() => {
    if (!session?.user) return;
    const generation = loadGenerationRef.current + 1;
    loadGenerationRef.current = generation;
    void loadCloudData(session.user, generation);
    return () => {
      if (loadGenerationRef.current === generation) loadGenerationRef.current += 1;
    };
  }, [loadCloudData, session?.user.id]);

  useEffect(() => {
    if (!session?.user) return;
    void refreshStravaConnection();
  }, [refreshStravaConnection, session?.user.id]);

  useEffect(() => {
    const client = supabase;
    const userId = session?.user.id;
    if (!client || !userId) return;

    const channel = client
      .channel(`strava-activities:${userId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "strava_activities",
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const nextRow = payload.new && typeof payload.new === "object"
            ? payload.new as Record<string, unknown>
            : null;
          const oldRow = payload.old && typeof payload.old === "object"
            ? payload.old as Record<string, unknown>
            : null;
          const rowId = String(nextRow?.id || oldRow?.id || "");
          if (!rowId) return;

          setUploads((current) => {
            const withoutChangedActivity = current.filter(
              (activity) => !(activity.source === "strava" && activity.id === rowId),
            );
            if (payload.eventType === "DELETE" || nextRow?.deleted_at) {
              return withCrossSourceDuplicates(
                sortActivitiesByStartTime(withoutChangedActivity),
              );
            }
            if (!nextRow || String(nextRow.user_id || "") !== userId) return current;
            return withCrossSourceDuplicates(sortActivitiesByStartTime([
              ...withoutChangedActivity,
              stravaActivityFromRow(nextRow),
            ]));
          });

          if (nextRow?.last_synced_at) {
            setStravaConnection((current) => {
              const next = current
                ? { ...current, lastSyncedAt: String(nextRow.last_synced_at) }
                : current;
              stravaConnectionRef.current = next;
              return next;
            });
          }
        },
      )
      .subscribe();

    return () => {
      void client.removeChannel(channel);
    };
  }, [session?.user.id]);

  const withSavingState = useCallback(async (
    mutation: () => Promise<void>,
    context: MutationContext,
  ) => {
    if (!mutationIsCurrent(context)) return;
    if (pendingSaveCountRef.current === 0) {
      pendingSaveErrorRef.current = "";
      setCloudError("");
    }
    pendingSaveCountRef.current += 1;
    setSyncState("saving");
    try {
      await mutation();
    } catch (error) {
      if (mutationIsCurrent(context)) {
        pendingSaveErrorRef.current = errorMessage(error);
        setCloudError(pendingSaveErrorRef.current);
      }
      throw error;
    } finally {
      if (mutationIsCurrent(context)) {
        pendingSaveCountRef.current = Math.max(0, pendingSaveCountRef.current - 1);
        if (pendingSaveCountRef.current === 0) {
          setSyncState(pendingSaveErrorRef.current ? "error" : "synced");
        }
      }
    }
  }, [mutationIsCurrent]);

  async function signInWithEmail(email: string) {
    if (!supabase) throw new Error("ยังไม่ได้ตั้งค่า Supabase");
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: window.location.origin },
    });
    if (error) throw error;
  }

  async function signOut() {
    if (!supabase) return;
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  }

  async function connectStrava() {
    const cloudSession = session;
    if (!cloudSession) throw new Error("ต้องเข้าสู่ระบบก่อนเชื่อม Strava");
    const context = mutationContextFor(cloudSession.user.id);
    return enqueueStravaOperation("connecting", context, async () => {
      setStravaError("");
      try {
        const payload = await authenticatedApi(
          "/api/strava/connect",
          cloudSession.access_token,
          {
            method: "POST",
            body: JSON.stringify({ redirectPath: "/?view=profile" }),
          },
        );
        if (!mutationIsCurrent(context)) return;
        const authorizeUrl = typeof payload.authorizeUrl === "string"
          ? payload.authorizeUrl
          : "";
        const parsedUrl = new URL(authorizeUrl);
        if (
          parsedUrl.protocol !== "https:"
          || parsedUrl.hostname !== "www.strava.com"
          || parsedUrl.pathname !== "/oauth/authorize"
        ) {
          throw new Error("เซิร์ฟเวอร์ส่ง URL เชื่อม Strava ที่ไม่ถูกต้อง");
        }
        window.location.assign(parsedUrl.toString());
      } catch (error) {
        if (mutationIsCurrent(context)) setStravaError(errorMessage(error));
        throw error;
      }
    });
  }

  const syncStrava = useCallback((
    options: StravaSyncOptions = {},
  ): Promise<StravaSyncOutcome> => {
    const cloudSession = session;
    if (!cloudSession) return Promise.reject(new Error("ต้องเข้าสู่ระบบก่อนซิงก์ Strava"));
    const mode = options.mode ?? "sync";
    const context = mutationContextFor(cloudSession.user.id);
    return enqueueStravaOperation("syncing", context, async () => {
      setStravaError("");
      let cursor = stravaSyncCursorRef.current[mode];
      let aggregate = stravaSyncResultFromPayload({});
      let latestProgress: StravaSyncProgress | null = null;
      let latestConnection: StravaConnection | null = null;
      const maximumBatches = mode === "reanalyze"
        ? MAX_STRAVA_REANALYSIS_BATCHES_PER_ACTION
        : MAX_STRAVA_SYNC_BATCHES_PER_ACTION;

      if (
        mode === "sync"
        && stravaSyncResumeAtRef.current
        && stravaSyncResumeAtRef.current > Date.now()
      ) {
        const availableAt = new Date(stravaSyncResumeAtRef.current);
        throw new Error(
          `Strava จำกัดจำนวนคำขอ ระบบจะซิงก์ต่อหลัง ${availableAt.toLocaleTimeString("th-TH", {
            hour: "2-digit",
            minute: "2-digit",
          })}`,
        );
      }

      try {
        for (
          let batch = 0;
          batch < maximumBatches;
          batch += 1
        ) {
          const payload = await authenticatedApi(
            "/api/strava/sync",
            cloudSession.access_token,
            {
              method: "POST",
              body: JSON.stringify({
                mode,
                maxActivities: 10,
                cursor,
              }),
            },
          );
          if (!mutationIsCurrent(context)) {
            return { ...aggregate, progress: latestProgress };
          }

          aggregate = addStravaSyncResult(
            aggregate,
            stravaSyncResultFromPayload(payload.sync ?? payload),
          );
          latestProgress = stravaSyncProgressFromPayload(payload.progress, mode);
          latestConnection = stravaConnectionFromPayload(payload.connection)
            ?? latestConnection;
          cursor = latestProgress?.hasMore
            ? latestProgress.nextCursor
            : null;
          stravaSyncCursorRef.current[mode] = cursor;

          if (mode === "sync") {
            setStravaResumeAt(
              cursor ? Date.now() + STRAVA_SYNC_RESUME_DELAY_MS : null,
            );
          }
          persistStravaSyncState(
            cloudSession.user.id,
            latestConnection?.connectedAt
              ?? stravaConnectionRef.current?.connectedAt,
          );
          if (!cursor) break;
        }

        const generation = loadGenerationRef.current + 1;
        loadGenerationRef.current = generation;
        await loadCloudData(cloudSession.user, generation);
        if (latestConnection && mutationIsCurrent(context)) {
          applyStravaConnection(cloudSession.user.id, latestConnection);
        }

        return { ...aggregate, progress: latestProgress };
      } catch (error) {
        if (mode === "sync") {
          setStravaResumeAt(Date.now() + STRAVA_SYNC_RESUME_DELAY_MS);
          persistStravaSyncState(
            cloudSession.user.id,
            latestConnection?.connectedAt
              ?? stravaConnectionRef.current?.connectedAt,
          );
        }
        if (mutationIsCurrent(context)) setStravaError(errorMessage(error));
        throw error;
      }
    });
  }, [
    applyStravaConnection,
    enqueueStravaOperation,
    loadCloudData,
    mutationContextFor,
    mutationIsCurrent,
    persistStravaSyncState,
    session,
    setStravaResumeAt,
  ]);

  useEffect(() => {
    if (!stravaSyncResumeAt) return;
    const delay = stravaSyncResumeAt - Date.now();
    if (delay <= 0) {
      setStravaContinuationVersion((current) => current + 1);
      return;
    }
    const timer = window.setTimeout(() => {
      setStravaContinuationVersion((current) => current + 1);
    }, delay + 100);
    return () => window.clearTimeout(timer);
  }, [stravaSyncResumeAt]);

  useEffect(() => {
    const userId = session?.user.id;
    const reanalysisPending = Boolean(stravaSyncCursorRef.current.reanalyze);
    const historyPending = Boolean(
      stravaSyncCursorRef.current.sync
      || (
        stravaConnection?.status === "connected"
        && !stravaConnection.historyBackfilledAt
      ),
    );
    const mode: StravaSyncMode | null = reanalysisPending
      ? "reanalyze"
      : historyPending
        ? "sync"
        : null;
    const continuationKey = userId && mode ? `${userId}:${mode}` : "";
    if (
      !userId
      || !mode
      || !dataReady
      || !stravaStatusReady
      || stravaConnection?.status !== "connected"
      || stravaOperation !== "idle"
      || new URL(window.location.href).searchParams.has("strava")
      || (
        mode === "sync"
        && Boolean(stravaSyncResumeAt && stravaSyncResumeAt > Date.now())
      )
      || automaticStravaContinuationRef.current.has(continuationKey)
    ) {
      return;
    }
    automaticStravaContinuationRef.current.add(continuationKey);
    void syncStrava({ mode })
      .then(() => {
        automaticStravaContinuationRef.current.delete(continuationKey);
        setStravaContinuationVersion((current) => current + 1);
      })
      .catch(() => {
        // Sync failures receive a persisted cooldown and can safely retry later.
        // Reanalysis failures stay attempted for this visit to avoid a hot loop;
        // their persisted cursor resumes on the next visit.
        if (mode === "sync") {
          automaticStravaContinuationRef.current.delete(continuationKey);
          setStravaContinuationVersion((current) => current + 1);
        }
      });
  }, [
    dataReady,
    session?.user.id,
    stravaConnection?.historyBackfilledAt,
    stravaConnection?.status,
    stravaContinuationVersion,
    stravaOperation,
    stravaStatusReady,
    stravaSyncResumeAt,
    syncStrava,
  ]);

  async function disconnectStrava() {
    const cloudSession = session;
    if (!cloudSession) throw new Error("ต้องเข้าสู่ระบบก่อนยกเลิก Strava");
    const context = mutationContextFor(cloudSession.user.id);
    return enqueueStravaOperation("disconnecting", context, async () => {
      setStravaError("");
      try {
        await authenticatedApi(
          "/api/strava/disconnect",
          cloudSession.access_token,
          { method: "POST" },
        );
        if (mutationIsCurrent(context)) {
          stravaSyncCursorRef.current = { sync: null, reanalyze: null };
          automaticStravaContinuationRef.current.clear();
          setStravaResumeAt(null);
          applyStravaConnection(cloudSession.user.id, null);
          try {
            clearPersistedStravaSyncState(
              window.localStorage,
              cloudSession.user.id,
            );
          } catch {
            // The server-side disconnect is authoritative.
          }
        }
      } catch (error) {
        if (mutationIsCurrent(context)) setStravaError(errorMessage(error));
        throw error;
      }
    });
  }

  async function saveHyroxDay(day: HyroxDay) {
    const previous = optimisticHyroxDayRef.current;
    const mutationId = latestHyroxMutationRef.current + 1;
    latestHyroxMutationRef.current = mutationId;
    optimisticHyroxDayRef.current = day;
    setHyroxDayState(day);
    setHyroxDaysByWeek((current) => ({ ...current, [currentWeekStart]: day }));
    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) return;
    const context = mutationContextFor(cloudSession.user.id);

    const queuedSave = hyroxSaveQueueRef.current
      .catch(() => undefined)
      .then(() => withSavingState(async () => {
        if (!mutationIsCurrent(context)) return;
        const { error } = await client.from("weekly_plan_preferences").upsert({
          user_id: cloudSession.user.id,
          week_start: currentWeekStart,
          hyrox_day: day,
        }, { onConflict: "user_id,week_start" });
        if (error) throw error;
      }, context));
    hyroxSaveQueueRef.current = queuedSave;

    try {
      await queuedSave;
    } catch (error) {
      if (
        mutationIsCurrent(context)
        && latestHyroxMutationRef.current === mutationId
      ) {
        optimisticHyroxDayRef.current = previous;
        setHyroxDayState(previous);
        setHyroxDaysByWeek((current) => ({ ...current, [currentWeekStart]: previous }));
      }
      throw error;
    }
  }

  async function setSessionLocked(sessionId: string, shouldLock: boolean) {
    const plannedFor = sessionId.slice(0, 10);
    if (
      !isCalendarIsoDate(plannedFor)
      || startOfIsoWeek(plannedFor) !== currentWeekStart
    ) {
      throw new Error("ล็อกได้เฉพาะ session ในสัปดาห์ปัจจุบัน");
    }
    const previous = optimisticLockedSessionIdsRef.current;
    const mutationId = latestLockMutationRef.current + 1;
    latestLockMutationRef.current = mutationId;
    const next = shouldLock
      ? [...new Set([...previous, sessionId])].sort()
      : previous.filter((id) => id !== sessionId);
    optimisticLockedSessionIdsRef.current = next;
    setLockedSessionIds(next);
    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) return;
    const context = mutationContextFor(cloudSession.user.id);

    const queuedSave = hyroxSaveQueueRef.current
      .catch(() => undefined)
      .then(() => withSavingState(async () => {
        if (!mutationIsCurrent(context)) return;
        const { error } = await client.from("weekly_plan_preferences").upsert({
          user_id: cloudSession.user.id,
          week_start: currentWeekStart,
          hyrox_day: optimisticHyroxDayRef.current,
          locked_session_ids: next,
        }, { onConflict: "user_id,week_start" });
        if (error) throw error;
      }, context));
    hyroxSaveQueueRef.current = queuedSave;

    try {
      await queuedSave;
    } catch (error) {
      if (
        mutationIsCurrent(context)
        && latestLockMutationRef.current === mutationId
      ) {
        optimisticLockedSessionIdsRef.current = previous;
        setLockedSessionIds(previous);
      }
      throw error;
    }
  }

  async function saveAdaptivePlanDecision(
    proposal: AdaptivePlanProposal,
    status: AdaptivePlanStatus,
  ) {
    if (proposal.weekStart !== currentWeekStart) {
      throw new Error("ข้อเสนอปรับแผนนี้ไม่ได้อยู่ในสัปดาห์ปัจจุบัน");
    }
    if (!/^[0-9a-f]{64}$/.test(proposal.baseFingerprint)) {
      throw new Error("Plan fingerprint ไม่ถูกต้อง");
    }
    const previous = adaptivePlans;
    const existing = adaptivePlans.find(
      (plan) => plan.proposal.recommendationKey === proposal.recommendationKey,
    );
    const now = new Date().toISOString();
    const optimistic: PersistedAdaptivePlan = {
      id: existing?.id ?? `local:${proposal.recommendationKey}`,
      status,
      proposal,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      acceptedAt: status === "accepted" ? now : existing?.acceptedAt ?? null,
      dismissedAt: status === "dismissed" ? now : null,
      revertedAt: status === "reverted" ? now : null,
    };
    setAdaptivePlans((current) => [
      optimistic,
      ...current.filter(
        (plan) => plan.proposal.recommendationKey !== proposal.recommendationKey,
      ),
    ]);

    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) return optimistic;
    const context = mutationContextFor(cloudSession.user.id);
    try {
      let saved: PersistedAdaptivePlan | null = null;
      await withSavingState(async () => {
        if (!mutationIsCurrent(context)) return;
        const { data, error } = await client.from("coach_recommendations").upsert({
          user_id: cloudSession.user.id,
          engine: "adaptive-plan",
          engine_version: proposal.engineVersion,
          recommendation_key: proposal.recommendationKey,
          week_start: proposal.weekStart,
          status,
          base_fingerprint: proposal.baseFingerprint,
          confidence: proposal.confidence,
          inputs: {
            sourceActivityIds: proposal.sourceActivityIds,
            missingInputs: proposal.missingInputs,
            reasons: proposal.reasons,
          },
          recommendation: proposal,
          safety_locked: proposal.safetyLocked,
          accepted_at: status === "accepted" ? now : existing?.acceptedAt ?? null,
          dismissed_at: status === "dismissed" ? now : null,
          reverted_at: status === "reverted" ? now : null,
        }, { onConflict: "user_id,recommendation_key" }).select("*").single();
        if (error) throw error;
        saved = adaptivePlanFromRow(data as Record<string, unknown>);
        if (!saved) throw new Error("ผลบันทึก Adaptive Plan ไม่ถูกต้อง");
      }, context);
      const savedPlan = saved as PersistedAdaptivePlan | null;
      if (!mutationIsCurrent(context) || !savedPlan) return optimistic;
      setAdaptivePlans((current) => [
        savedPlan,
        ...current.filter(
          (plan) => plan.proposal.recommendationKey !== proposal.recommendationKey,
        ),
      ]);
      return savedPlan;
    } catch (error) {
      if (mutationIsCurrent(context)) setAdaptivePlans(previous);
      throw error;
    }
  }

  async function saveThreshold(nextMetrics: AthleteMetrics) {
    const previous = metrics;
    setMetricsState(nextMetrics);
    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) return;
    const context = mutationContextFor(cloudSession.user.id);
    try {
      await withSavingState(async () => {
        if (!mutationIsCurrent(context)) return;
        const { error } = await client.rpc("record_threshold", {
          p_hr_max: nextMetrics.hrMax,
          p_lt_hr: nextMetrics.ltHr,
          p_lt_pace_seconds: nextMetrics.ltPaceSeconds,
          p_lt_power: nextMetrics.ltPower,
          p_measured_at: nextMetrics.measuredAt,
          p_source: nextMetrics.source,
          p_vo2_max: nextMetrics.vo2Max,
          p_vt1_hr: nextMetrics.vt1Hr ?? null,
          p_vt1_pace_seconds: nextMetrics.vt1PaceSeconds ?? null,
          p_vt2_hr: nextMetrics.vt2Hr ?? null,
          p_vt2_pace_seconds: nextMetrics.vt2PaceSeconds ?? null,
          p_weight_kg: nextMetrics.weightKg,
        });
        if (error) throw error;
      }, context);
      if (!mutationIsCurrent(context)) return;
      // Clear only after the profile mutation commits. The activity effect will
      // then re-run against the new threshold snapshot rather than claiming a
      // still-current analysis while this mutation is in flight.
      backfillRetriesRef.current.clear();
      setBackfillRetryVersion((current) => current + 1);
      if (stravaConnection?.status === "connected") {
        stravaSyncCursorRef.current.reanalyze = null;
        persistStravaSyncState(
          cloudSession.user.id,
          stravaConnection.connectedAt,
        );
        void syncStrava({ mode: "reanalyze" }).catch(() => undefined);
      }
    } catch (error) {
      if (mutationIsCurrent(context)) setMetricsState(previous);
      throw error;
    }
  }

  async function saveBenchmark(nextMetrics: AthleteMetrics) {
    const previous = metrics;
    setMetricsState(nextMetrics);
    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) return;
    const context = mutationContextFor(cloudSession.user.id);
    try {
      await withSavingState(async () => {
        if (!mutationIsCurrent(context)) return;
        const { error } = await client.from("athlete_profiles").update({
          benchmark_date: nextMetrics.benchmarkDate ?? null,
          benchmark_distance_km: nextMetrics.benchmarkDistanceKm ?? null,
          benchmark_time_seconds: nextMetrics.benchmarkTimeSeconds ?? null,
        }).eq("user_id", cloudSession.user.id);
        if (error) throw error;
      }, context);
    } catch (error) {
      if (mutationIsCurrent(context)) setMetricsState(previous);
      throw error;
    }
  }

  async function saveCheckIn(sessionId: string, checkIn: CheckIn) {
    if (sessionId !== checkIn.sessionId) {
      throw new Error("รหัส session ของ check-in ไม่ตรงกับตาราง");
    }
    if (sessionId !== `${checkIn.plannedFor}:${checkIn.workoutKind}`) {
      throw new Error("วันที่หรือชนิดการซ้อมไม่ตรงกับรหัส session");
    }
    if (checkIn.plannedFor > toBangkokIsoDate(new Date())) {
      throw new Error("ยังเช็กอินหลังซ้อมสำหรับ session ในอนาคตไม่ได้");
    }

    const previous = checkIns[sessionId];
    setCheckIns((current) => ({ ...current, [sessionId]: checkIn }));
    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) return;
    const context = mutationContextFor(cloudSession.user.id);
    try {
      await withSavingState(async () => {
        if (!mutationIsCurrent(context)) return;
        const { error } = await client.from("workout_checkins").upsert({
          user_id: cloudSession.user.id,
          session_id: sessionId,
          planned_for: checkIn.plannedFor,
          workout_kind: checkIn.workoutKind,
          rpe: checkIn.rpe,
          soreness: checkIn.soreness,
          sleep_hours: checkIn.sleep ? Number(checkIn.sleep) : null,
          pain: checkIn.pain,
          note: checkIn.note || null,
          actual_minutes: checkIn.actualMinutes ? Number(checkIn.actualMinutes) : null,
          distance_km: checkIn.distanceKm ? Number(checkIn.distanceKm) : null,
          completed_at: checkIn.completedAt || new Date().toISOString(),
        }, { onConflict: "user_id,planned_for,workout_kind" });
        if (error) throw error;
      }, context);
    } catch (error) {
      if (mutationIsCurrent(context)) {
        setCheckIns((current) => {
          const next = { ...current };
          if (previous) next[sessionId] = previous;
          else delete next[sessionId];
          return next;
        });
      }
      throw error;
    }
  }

  async function saveCoachRating(event: CoachRatingEvent | null, recommendationId: string) {
    const previous = coachRatings;
    const next = event
      ? [...coachRatings.filter((item) => item.recommendationId !== recommendationId), event]
      : coachRatings.filter((item) => item.recommendationId !== recommendationId);
    setCoachRatings(next);
    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) return;
    const context = mutationContextFor(cloudSession.user.id);
    try {
      await withSavingState(async () => {
        if (!mutationIsCurrent(context)) return;
        if (!event) {
          const { error } = await client.from("coach_ratings").delete().eq("user_id", cloudSession.user.id).eq("recommendation_id", recommendationId);
          if (error) throw error;
          return;
        }
        const { error } = await client.from("coach_ratings").upsert({
          user_id: cloudSession.user.id,
          recommendation_id: event.recommendationId,
          rating: event.rating,
          created_at: event.createdAt,
        }, { onConflict: "user_id,recommendation_id" });
        if (error) throw error;
      }, context);
    } catch (error) {
      if (mutationIsCurrent(context)) setCoachRatings(previous);
      throw error;
    }
  }

  const refreshActivity = useCallback(async (activityId: string) => {
    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) return null;
    const context = mutationContextFor(cloudSession.user.id);
    if (!mutationIsCurrent(context)) return null;
    const existing = uploadsRef.current.find((activity) => activity.id === activityId);
    const source = existing?.source ?? "upload";
    const { data, error } = await client
      .from(source === "strava" ? "strava_activities" : "activity_files")
      .select("*")
      .eq("user_id", cloudSession.user.id)
      .eq("id", activityId)
      .single();
    if (error) throw error;
    if (!mutationIsCurrent(context)) return null;
    const activity = source === "strava"
      ? stravaActivityFromRow(data as Record<string, unknown>)
      : activityFromRow(data as Record<string, unknown>);
    const next = withCrossSourceDuplicates(
      uploadsRef.current.map((item) => item.id === activityId ? activity : item),
    );
    uploadsRef.current = next;
    setUploads(next);
    return activity;
  }, [mutationContextFor, mutationIsCurrent, session]);

  const processActivity = useCallback(async (activityId: string) => {
    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) throw new Error("ต้องเข้าสู่ระบบก่อนวิเคราะห์กิจกรรม");
    const context = mutationContextFor(cloudSession.user.id);
    if (!mutationIsCurrent(context)) return;
    const existing = uploadsRef.current.find((activity) => activity.id === activityId);
    if (existing?.source === "strava") {
      await syncStrava();
      return;
    }
    if (processingActivitiesRef.current.has(activityId)) return;

    processingActivitiesRef.current.add(activityId);
    setProcessingActivityIds((current) => current.includes(activityId) ? current : [...current, activityId]);
    try {
      const response = await fetch("/api/activity/process", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cloudSession.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ fileId: activityId }),
      });
      const body = await response.json().catch(() => ({})) as {
        error?: string;
        activity?: {
          id?: string;
          status?: string;
          summary?: ActivitySummary;
          processedAt?: string;
        };
      };
      if (!mutationIsCurrent(context)) return;
      let responseApplied = false;
      if (
        response.ok
        && body.activity?.id === activityId
        && body.activity.status === "ready"
        && body.activity.summary
      ) {
        responseApplied = true;
        setUploads((current) => current.map((activity) =>
          activity.id === activityId
            ? {
                ...activity,
                status: "ready",
                summary: body.activity!.summary!,
                processedAt: body.activity!.processedAt ?? new Date().toISOString(),
                parseError: null,
                processingStartedAt: null,
                processingLeaseExpiresAt: null,
              }
            : activity));
      }
      const refreshed = await refreshActivity(activityId).catch(() => null);
      if (!response.ok) {
        if (refreshed?.status === "ready") return;
        throw new Error(body.error || "วิเคราะห์กิจกรรมไม่สำเร็จ");
      }
      if (!responseApplied && !refreshed) {
        throw new Error("วิเคราะห์สำเร็จ แต่ยังดึงผลกลับมาแสดงไม่ได้ กรุณาลองใหม่");
      }
    } catch (error) {
      if (!mutationIsCurrent(context)) return;
      await refreshActivity(activityId).catch(() => null);
      throw error;
    } finally {
      if (mutationIsCurrent(context)) {
        processingActivitiesRef.current.delete(activityId);
        setProcessingActivityIds((current) => current.filter((id) => id !== activityId));
      }
    }
  }, [mutationContextFor, mutationIsCurrent, refreshActivity, session]);

  const retryActivity = useCallback(async (activityId: string) => {
    backfillRetriesRef.current.delete(activityId);
    setBackfillRetryVersion((current) => current + 1);
    await processActivity(activityId);
  }, [processActivity]);

  const linkActivityToSession = useCallback(async (
    activityId: string,
    sessionId: string | null,
    options: ActivityLinkOptions = {},
  ) => {
    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) throw new Error("ต้องเข้าสู่ระบบก่อนจับคู่ session");
    const context = mutationContextFor(cloudSession.user.id);
    if (!mutationIsCurrent(context)) return;
    const requestedSource = options.source ?? "manual";
    const source = sessionId ? requestedSource : null;
    const confidence = source === "auto" ? options.confidence ?? null : null;
    const reason = source === "auto" ? options.reason ?? null : null;
    const previousActivity = uploadsRef.current.find((activity) => activity.id === activityId) ?? null;
    const version = (activityLinkVersionsRef.current.get(activityId) ?? 0) + 1;
    activityLinkVersionsRef.current.set(activityId, version);
    const matchedAt = sessionId ? new Date().toISOString() : null;
    const autoMatchDismissedAt = !sessionId && requestedSource === "manual"
      ? new Date().toISOString()
      : null;
    const applyOptimisticLink = (activity: ActivityRecord) => activity.id === activityId
      ? {
          ...activity,
          linkedSessionId: sessionId,
          linkSource: source,
          matchConfidence: confidence,
          matchReason: reason,
          matchedAt,
          autoMatchDismissedAt,
        }
      : activity;
    uploadsRef.current = uploadsRef.current.map(applyOptimisticLink);
    setUploads((current) => current.map(applyOptimisticLink));

    const previousRequest = activityLinkQueuesRef.current.get(activityId) ?? Promise.resolve();
    const request = previousRequest.catch(() => undefined).then(async () => {
      if (!mutationIsCurrent(context)) return;
      const isStrava = previousActivity?.source === "strava";
      const { data, error } = isStrava
        ? await client.rpc("set_strava_activity_session", {
            p_activity_id: activityId,
            p_planned_session_id: sessionId,
            p_link_source: requestedSource,
            p_match_confidence: confidence === null ? null : Math.round(confidence),
            p_match_reason: reason,
          })
        : await client.rpc("set_activity_file_session", {
            p_file_id: activityId,
            p_planned_session_id: sessionId,
            p_link_source: requestedSource,
            p_match_confidence: confidence,
            p_match_reason: reason,
          });
      if (error) throw error;
      if (data !== true) throw new Error("จับคู่กิจกรรมกับ session ไม่สำเร็จ");
    });
    activityLinkQueuesRef.current.set(activityId, request);

    try {
      await request;
    } catch (error) {
      if (
        !mutationIsCurrent(context)
        || activityLinkVersionsRef.current.get(activityId) !== version
      ) return;
      const refreshed = await refreshActivity(activityId).catch(() => null);
      if (!refreshed && previousActivity && mutationIsCurrent(context)) {
        uploadsRef.current = uploadsRef.current.map((activity) =>
          activity.id === activityId ? previousActivity : activity);
        setUploads((current) => current.map((activity) =>
          activity.id === activityId ? previousActivity : activity));
      }
      throw error;
    } finally {
      if (
        mutationIsCurrent(context)
        && activityLinkQueuesRef.current.get(activityId) === request
      ) {
        activityLinkQueuesRef.current.delete(activityId);
      }
    }
  }, [
    mutationContextFor,
    mutationIsCurrent,
    refreshActivity,
    session,
  ]);

  const runBackfillActivity = useCallback(async (
    activity: ActivityRecord,
    kind: BackfillRetry["kind"],
  ) => {
    const cloudSession = session;
    if (!cloudSession) return;
    const context = mutationContextFor(cloudSession.user.id);
    if (!mutationIsCurrent(context)) return;
    if (!activityHasProcessingAttemptRemaining(activity, metrics)) return;

    const previous = backfillRetriesRef.current.get(activity.id);
    const attempt = (previous?.attempts ?? 0) + 1;
    if (attempt > MAX_BACKFILL_ATTEMPTS) return;
    const retryKind = previous?.kind ?? kind;
    backfillRetriesRef.current.set(activity.id, {
      attempts: attempt,
      kind: retryKind,
      nextRetryAt: Number.POSITIVE_INFINITY,
    });

    try {
      await processActivity(activity.id);
      if (!mutationIsCurrent(context)) return;
      // Keep the attempt count until React has received the refreshed row.
      // If the API returned an analysis made with an older threshold snapshot,
      // the effect can retry it without resetting into an unbounded loop.
      backfillRetriesRef.current.set(activity.id, {
        attempts: attempt,
        kind: retryKind,
        nextRetryAt: Date.now() + 1_000,
      });
    } catch {
      if (!mutationIsCurrent(context)) return;
      const retryDelay = BACKFILL_RETRY_DELAYS_MS[attempt - 1];
      backfillRetriesRef.current.set(activity.id, {
        attempts: attempt,
        kind: retryKind,
        nextRetryAt: retryDelay === undefined
          ? Number.POSITIVE_INFINITY
          : Date.now() + retryDelay,
      });
    } finally {
      if (mutationIsCurrent(context)) {
        setBackfillRetryVersion((current) => current + 1);
      }
    }
  }, [metrics, mutationContextFor, mutationIsCurrent, processActivity, session]);

  useEffect(() => {
    if (!session || !dataReady || syncState === "saving") return;
    const now = Date.now();
    const needsAutomaticProcessing = (activity: ActivityRecord) => {
      if (activity.source !== "upload") return false;
      if (activity.status === "uploaded" || activity.status === "failed") {
        return activityHasProcessingAttemptRemaining(activity, metrics);
      }
      if (activity.status === "processing") {
        return processingLeaseExpired(activity)
          && activityHasProcessingAttemptRemaining(activity, metrics);
      }
      return activityAnalysisIsStale(activity, metrics)
        && activityHasProcessingAttemptRemaining(activity, metrics);
    };
    const retryIsReady = (activity: ActivityRecord) => {
      const retry = backfillRetriesRef.current.get(activity.id);
      return !retry
        || (
          retry.attempts < MAX_BACKFILL_ATTEMPTS
          && retry.nextRetryAt <= now
        );
    };
    const pending = uploads
      .filter((activity) =>
        needsAutomaticProcessing(activity)
        && retryIsReady(activity)
        && !processingActivitiesRef.current.has(activity.id))
      .slice(0, 2);
    if (pending.length === 0) {
      const nextWakeAt = uploads
        .filter((activity) =>
          !processingActivitiesRef.current.has(activity.id)
          && (
            needsAutomaticProcessing(activity)
            || activity.status === "processing"
          ))
        .flatMap((activity) => {
          const retry = backfillRetriesRef.current.get(activity.id);
          const wakeTimes: number[] = [];
          if (
            retry
            && retry.attempts < MAX_BACKFILL_ATTEMPTS
            && Number.isFinite(retry.nextRetryAt)
            && retry.nextRetryAt > now
          ) {
            wakeTimes.push(retry.nextRetryAt);
          }
          if (activity.status === "processing") {
            const leaseExpiry = Date.parse(activity.processingLeaseExpiresAt || "");
            if (Number.isFinite(leaseExpiry) && leaseExpiry > now) {
              wakeTimes.push(leaseExpiry + 100);
            }
          }
          return wakeTimes;
        })
        .sort((left, right) => left - right)[0];
      if (!nextWakeAt) return;
      const timer = window.setTimeout(() => {
        setBackfillRetryVersion((current) => current + 1);
      }, Math.max(100, nextWakeAt - Date.now()));
      return () => window.clearTimeout(timer);
    }

    pending.forEach((activity) => {
      const kind: BackfillRetry["kind"] = activityAnalysisIsStale(activity, metrics)
        || backfillRetriesRef.current.get(activity.id)?.kind === "threshold"
        ? "threshold"
        : activity.status === "processing"
          ? "lease"
          : "initial";
      void runBackfillActivity(activity, kind);
    });
  }, [
    backfillRetryVersion,
    dataReady,
    metrics,
    runBackfillActivity,
    session,
    syncState,
    uploads,
  ]);

  async function uploadActivityFiles(files: File[]) {
    const accepted = files.filter((file) => /\.(fit|gpx|tcx)$/i.test(file.name));
    if (!accepted.length) throw new Error("รองรับเฉพาะไฟล์ FIT, GPX และ TCX");
    if (accepted.some((file) => file.size > 50 * 1024 * 1024)) throw new Error("แต่ละไฟล์ต้องมีขนาดไม่เกิน 50 MB");

    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) {
      const uploadedAt = new Date().toISOString();
      setUploads((current) => [
        ...accepted.map((file): ActivityRecord => ({
          id: crypto.randomUUID(),
          source: "upload",
          externalActivityId: null,
          name: file.name,
          size: file.size,
          uploadedAt,
          status: "uploaded",
          fileType: activityFileTypes.has(file.name.split(".").pop()?.toLowerCase() as ActivityFileType)
            ? file.name.split(".").pop()?.toLowerCase() as ActivityFileType
            : null,
        })),
        ...current,
      ]);
      return;
    }
    const context = mutationContextFor(cloudSession.user.id);

    const records: ActivityRecord[] = [];
    const revealAndProcessUploadedRecords = () => {
      if (!records.length || !mutationIsCurrent(context)) return;
      setUploads((current) => {
        const known = new Set(current.map((activity) => activity.id));
        return [
          ...records.filter((record) => !known.has(record.id)).slice().reverse(),
          ...current,
        ];
      });
      records.forEach((record) => {
        void runBackfillActivity(record, "initial");
      });
    };

    try {
      await withSavingState(async () => {
        for (const file of accepted) {
          if (!mutationIsCurrent(context)) return;
          const extension = file.name.split(".").pop()?.toLowerCase() as ActivityFileType;
          const id = crypto.randomUUID();
          const storagePath = `${cloudSession.user.id}/${id}.${extension}`;
          const { error: uploadError } = await client.storage.from("activity-files").upload(storagePath, file, {
            cacheControl: "3600",
            contentType: file.type || "application/octet-stream",
            upsert: false,
          });
          if (uploadError) throw uploadError;
          if (!mutationIsCurrent(context)) return;

          const uploadedAt = new Date().toISOString();
          const { error: rowError } = await client.from("activity_files").insert({
            id,
            user_id: cloudSession.user.id,
            original_name: file.name,
            size_bytes: file.size,
            storage_path: storagePath,
            file_type: extension,
            status: "uploaded",
            uploaded_at: uploadedAt,
          });
          if (rowError) {
            await client.storage.from("activity-files").remove([storagePath]);
            throw rowError;
          }
          if (!mutationIsCurrent(context)) return;
          records.push({
            id,
            source: "upload",
            externalActivityId: null,
            name: file.name,
            size: file.size,
            uploadedAt,
            status: "uploaded",
            fileType: extension,
          });
        }
      }, context);
    } catch (error) {
      revealAndProcessUploadedRecords();
      throw error;
    }

    revealAndProcessUploadedRecords();
  }

  async function uploadReadinessScreenshot(file: File): Promise<ReadinessDraft> {
    const originalName = file.name || "morning-readiness";
    const capturedOn = localDateString();
    const prepared = await prepareReadinessScreenshot(file);
    const client = supabase;
    const cloudSession = session;

    if (!client || !cloudSession) {
      return {
        ...emptyReadinessDraft(capturedOn),
        imageName: originalName,
        parseError: "Preview mode ยังเรียก AI ไม่ได้ กรุณากรอกค่าจากภาพด้วยตนเอง",
      };
    }
    const context = mutationContextFor(cloudSession.user.id);
    if (!mutationIsCurrent(context)) {
      throw new Error("session เปลี่ยนระหว่างเตรียมภาพ กรุณาลองใหม่");
    }

    const importId = crypto.randomUUID();
    const extension = prepared.type === "image/png" ? "png" : prepared.type === "image/jpeg" ? "jpg" : "webp";
    const storagePath = `${cloudSession.user.id}/${capturedOn}/${importId}.${extension}`;
    let parsedDraft: ReadinessDraft | null = null;

    await withSavingState(async () => {
      if (!mutationIsCurrent(context)) return;
      const { error: uploadError } = await client.storage
        .from("readiness-screenshots")
        .upload(storagePath, prepared, {
          cacheControl: "3600",
          contentType: prepared.type,
          upsert: false,
        });
      if (uploadError) throw uploadError;
      if (!mutationIsCurrent(context)) {
        throw new Error("session เปลี่ยนระหว่างอัปโหลดภาพ");
      }

      const { error: insertError } = await client.from("readiness_imports").insert({
        id: importId,
        user_id: cloudSession.user.id,
        captured_on: capturedOn,
        storage_path: storagePath,
        original_name: originalName,
        size_bytes: prepared.size,
        mime_type: prepared.type,
        status: "uploaded",
      });
      if (insertError) {
        await client.storage.from("readiness-screenshots").remove([storagePath]);
        throw insertError;
      }

      try {
        const response = await fetch("/api/readiness/parse", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cloudSession.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ importId }),
        });
        const body = await response.json().catch(() => ({})) as {
          error?: string;
          parsed?: Partial<ParsedReadinessPayload>;
          data?: Partial<ParsedReadinessPayload>;
        };
        if (!response.ok) throw new Error(body.error || "AI อ่านภาพไม่สำเร็จ");
        parsedDraft = draftFromParsed(
          body.parsed || body.data || null,
          capturedOn,
          importId,
          originalName,
        );
      } catch (parseError) {
        const message = errorMessage(parseError);
        parsedDraft = {
          ...emptyReadinessDraft(capturedOn),
          importId,
          imageName: originalName,
          parseError: `${message} — ภาพถูกเก็บแล้วและยังกรอกค่าเองได้`,
        };
      }
    }, context);

    const result = parsedDraft as ReadinessDraft | null;
    if (!result) {
      throw new Error("session เปลี่ยนระหว่างอ่านภาพ กรุณาลองใหม่");
    }
    return result;
  }

  async function confirmReadiness(draft: ReadinessDraft) {
    if (!isReadinessDate(draft.readinessDate)) throw new Error("วันที่ Readiness ไม่ถูกต้อง");
    assertRange("Training Readiness", draft.readinessScore, 1, 100);
    assertRange("Sleep score", draft.sleepScore, 0, 100);
    assertRange("Recovery time", draft.recoveryHours, 0, 240);
    assertRange("Energy", draft.energy, 1, 5);
    assertRange("Leg soreness", draft.legSoreness, 0, 5);
    assertRange("Work stress", draft.workStress, 1, 5);

    const client = supabase;
    const cloudSession = session;
    if (!client || !cloudSession) {
      const previewRow: DailyReadiness = {
        ...draft,
        id: `preview:${draft.readinessDate}`,
        sourceImportId: draft.importId,
        source: draft.importId ? "garmin_screenshot" : "manual",
        confirmedAt: new Date().toISOString(),
      };
      setReadinessHistory((current) => sortReadinessHistory([
        previewRow,
        ...current.filter((item) => item.readinessDate !== draft.readinessDate),
      ]));
      return;
    }
    const context = mutationContextFor(cloudSession.user.id);

    await withSavingState(async () => {
      if (!mutationIsCurrent(context)) return;
      const confirmedAt = new Date().toISOString();
      const { data, error } = await client.from("daily_readiness").upsert({
        user_id: cloudSession.user.id,
        readiness_date: draft.readinessDate,
        readiness_score: draft.readinessScore,
        readiness_label: draft.readinessLabel,
        sleep_score: draft.sleepScore,
        recovery_hours: draft.recoveryHours,
        hrv_status: draft.hrvStatus || null,
        acute_load_status: draft.acuteLoadStatus || null,
        sleep_history_status: draft.sleepHistoryStatus || null,
        stress_history_status: draft.stressHistoryStatus || null,
        energy: draft.energy,
        leg_soreness: draft.legSoreness,
        pain: draft.pain,
        illness: draft.illness,
        work_stress: draft.workStress,
        notes: draft.notes || null,
        source_import_id: draft.importId || null,
        source: draft.importId ? "garmin_screenshot" : "manual",
        confirmed_at: confirmedAt,
      }, { onConflict: "user_id,readiness_date" }).select("*").single();
      if (error) throw error;

      if (draft.importId) {
        if (!mutationIsCurrent(context)) return;
        const { data: importConfirmed, error: importError } = await client.rpc("confirm_readiness_import", {
          p_import_id: draft.importId,
        });
        if (importError) throw importError;
        if (importConfirmed !== true) throw new Error("ไม่พบภาพ Readiness ที่ต้องการยืนยัน");
      }

      if (!mutationIsCurrent(context)) return;
      const saved = readinessFromRow(data as Record<string, unknown>);
      setReadinessHistory((current) => sortReadinessHistory([
        saved,
        ...current.filter((item) => item.readinessDate !== saved.readinessDate),
      ]));
    }, context);
  }

  return {
    authReady,
    adaptivePlans,
    cloudError,
    coachRatings,
    checkIns,
    configured: isSupabaseConfigured,
    dataReady,
    hyroxDay,
    hyroxDaysByWeek,
    lockedSessionIds,
    metrics,
    processingActivityIds,
    readinessHistory,
    session,
    signInWithEmail,
    signOut,
    connectStrava,
    disconnectStrava,
    refreshStravaConnection,
    stravaConnection,
    stravaError,
    stravaOperation,
    stravaStatusReady,
    syncStrava,
    saveBenchmark,
    saveCheckIn,
    saveCoachRating,
    saveHyroxDay,
    saveAdaptivePlanDecision,
    setSessionLocked,
    saveThreshold,
    confirmReadiness,
    syncState,
    linkActivityToSession,
    processActivity,
    retryActivity,
    uploadActivityFiles,
    uploadReadinessScreenshot,
    uploads,
  };
}

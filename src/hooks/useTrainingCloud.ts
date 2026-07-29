import type { Session, User } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";
import { prepareReadinessScreenshot } from "../lib/readiness-image";
import { isSupabaseConfigured, supabase } from "../lib/supabase";
import { isIsoDate as isCalendarIsoDate, type IsoDate } from "../lib/training-calendar";
import type {
  ActivityFileType,
  ActivityProcessingStatus,
  ActivityRecord,
  ActivitySummary,
} from "../types/activity";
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

const readinessLabels = new Set<ReadinessLabel>(["poor", "low", "moderate", "high", "prime", "unknown"]);
const workoutKinds = new Set<WorkoutKind>(["rest", "easy", "quality", "hyrox", "long", "race"]);
const activityStatuses = new Set<ActivityProcessingStatus>(["uploaded", "processing", "ready", "failed"]);
const activityFileTypes = new Set<ActivityFileType>(["fit", "gpx", "tcx"]);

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
    name: String(row.original_name || "activity"),
    size: requiredNumber(row.size_bytes, 0),
    uploadedAt: String(row.uploaded_at || new Date().toISOString()),
    status,
    fileType,
    processedAt: row.processed_at ? String(row.processed_at) : null,
    processingStartedAt: row.processing_started_at ? String(row.processing_started_at) : null,
    processingLeaseExpiresAt: row.processing_lease_expires_at ? String(row.processing_lease_expires_at) : null,
    processingAttemptCount: requiredNumber(row.processing_attempt_count, 0),
    parseError: row.parse_error ? String(row.parse_error) : null,
    summary,
    linkedSessionId: row.planned_session_id ? String(row.planned_session_id) : null,
    duplicateOfFileId: row.duplicate_of_file_id ? String(row.duplicate_of_file_id) : null,
  };
}

function activityThresholdsAreStale(activity: ActivityRecord, metrics: AthleteMetrics) {
  if (activity.status !== "ready" || !activity.summary || activity.duplicateOfFileId) return false;
  const snapshot = activity.summary.thresholds;
  return snapshot.hrMax !== metrics.hrMax
    || snapshot.ltHr !== metrics.ltHr
    || snapshot.ltPower !== metrics.ltPower
    || snapshot.vt1Hr !== (metrics.vt1Hr ?? null);
}

function processingLeaseExpired(activity: ActivityRecord) {
  if (activity.status !== "processing") return false;
  const expiresAt = Date.parse(activity.processingLeaseExpiresAt || "");
  return !Number.isFinite(expiresAt) || expiresAt <= Date.now();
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
  const [metrics, setMetricsState] = useState<AthleteMetrics>(defaultMetrics);
  const [coachRatings, setCoachRatings] = useState<CoachRatingEvent[]>([]);
  const [readinessHistory, setReadinessHistory] = useState<DailyReadiness[]>([]);
  const hyroxSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const latestHyroxMutationRef = useRef(0);
  const optimisticHyroxDayRef = useRef<HyroxDay>("sat");
  const processingActivitiesRef = useRef(new Set<string>());
  const backfillAttemptedRef = useRef(new Set<string>());

  useEffect(() => {
    if (!supabase) return;
    let active = true;

    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) setCloudError(error.message);
      setSession(data.session);
      setAuthReady(true);
      if (!data.session) {
        setDataReady(true);
        setSyncState("synced");
      }
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      setAuthReady(true);
      if (!nextSession) {
        setCheckIns({});
        setUploads([]);
        setProcessingActivityIds([]);
        processingActivitiesRef.current.clear();
        backfillAttemptedRef.current.clear();
        setCoachRatings([]);
        setReadinessHistory([]);
        setMetricsState(defaultMetrics);
        optimisticHyroxDayRef.current = "sat";
        setHyroxDayState("sat");
        setDataReady(true);
        setSyncState("synced");
      }
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [defaultMetrics]);

  const loadCloudData = useCallback(async (user: User) => {
    if (!supabase) return;
    setDataReady(false);
    setSyncState("loading");
    setCloudError("");

    try {
      let profileResult = await supabase
        .from("athlete_profiles")
        .select("*")
        .eq("user_id", user.id)
        .maybeSingle();

      if (profileResult.error) throw profileResult.error;
      if (!profileResult.data) {
        const seeded = await supabase
          .from("athlete_profiles")
          .upsert(profileSeed(user.id, defaultMetrics), { onConflict: "user_id" })
          .select("*")
          .single();
        if (seeded.error) throw seeded.error;
        profileResult = seeded;
      }

      const [checkInResult, uploadResult, ratingResult, readinessResult, weeklyPreferenceResult] = await Promise.all([
        supabase.from("workout_checkins").select("*").eq("user_id", user.id).order("completed_at"),
        supabase.from("activity_files").select("*").eq("user_id", user.id).order("uploaded_at", { ascending: false }),
        supabase.from("coach_ratings").select("*").eq("user_id", user.id).order("created_at"),
        supabase.from("daily_readiness").select("*").eq("user_id", user.id).order("readiness_date", { ascending: false }).limit(90),
        supabase.from("weekly_plan_preferences").select("hyrox_day").eq("user_id", user.id).eq("week_start", currentWeekStart).maybeSingle(),
      ]);

      if (checkInResult.error) throw checkInResult.error;
      if (uploadResult.error) throw uploadResult.error;
      if (ratingResult.error) throw ratingResult.error;
      if (readinessResult.error) throw readinessResult.error;
      if (weeklyPreferenceResult.error) throw weeklyPreferenceResult.error;

      const nextCheckIns = Object.fromEntries(
        (checkInResult.data || []).map((row) => {
          const checkIn = checkInFromRow(row as Record<string, unknown>);
          return [checkIn.sessionId, checkIn];
        }),
      );

      setMetricsState(metricsFromProfile(profileResult.data as ProfileRow, defaultMetrics));
      const nextHyroxDay: HyroxDay = weeklyPreferenceResult.data?.hyrox_day === "sun"
        ? "sun"
        : weeklyPreferenceResult.data?.hyrox_day === "sat"
          ? "sat"
          : profileResult.data.hyrox_day === "sun"
            ? "sun"
            : "sat";
      optimisticHyroxDayRef.current = nextHyroxDay;
      setHyroxDayState(nextHyroxDay);
      setCheckIns(nextCheckIns);
      setUploads((uploadResult.data || []).map((row) => activityFromRow(row as Record<string, unknown>)));
      setCoachRatings((ratingResult.data || []).map((row) => ({
        recommendationId: row.recommendation_id,
        rating: row.rating,
        createdAt: row.created_at,
      })));
      setReadinessHistory(sortReadinessHistory(
        (readinessResult.data || []).map((row) => readinessFromRow(row as Record<string, unknown>)),
      ));
      setSyncState("synced");
    } catch (error) {
      setCloudError(errorMessage(error));
      setSyncState("error");
    } finally {
      setDataReady(true);
    }
  }, [currentWeekStart, defaultMetrics]);

  useEffect(() => {
    if (session?.user) void loadCloudData(session.user);
  }, [loadCloudData, session?.user.id]);

  const withSavingState = useCallback(async (mutation: () => Promise<void>) => {
    setSyncState("saving");
    setCloudError("");
    try {
      await mutation();
      setSyncState("synced");
    } catch (error) {
      setCloudError(errorMessage(error));
      setSyncState("error");
      throw error;
    }
  }, []);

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

  async function saveHyroxDay(day: HyroxDay) {
    const previous = optimisticHyroxDayRef.current;
    const mutationId = latestHyroxMutationRef.current + 1;
    latestHyroxMutationRef.current = mutationId;
    optimisticHyroxDayRef.current = day;
    setHyroxDayState(day);
    const client = supabase;
    if (!client || !session) return;

    const queuedSave = hyroxSaveQueueRef.current
      .catch(() => undefined)
      .then(() => withSavingState(async () => {
        const { error } = await client.from("weekly_plan_preferences").upsert({
          user_id: session.user.id,
          week_start: currentWeekStart,
          hyrox_day: day,
        }, { onConflict: "user_id,week_start" });
        if (error) throw error;
      }));
    hyroxSaveQueueRef.current = queuedSave;

    try {
      await queuedSave;
    } catch (error) {
      if (latestHyroxMutationRef.current === mutationId) {
        optimisticHyroxDayRef.current = previous;
        setHyroxDayState(previous);
      }
      throw error;
    }
  }

  async function saveThreshold(nextMetrics: AthleteMetrics) {
    const previous = metrics;
    // A successful threshold change makes every persisted zone/easy-range
    // projection eligible for a fresh server-side analysis.
    backfillAttemptedRef.current.clear();
    setMetricsState(nextMetrics);
    const client = supabase;
    if (!client || !session) return;
    try {
      await withSavingState(async () => {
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
      });
    } catch (error) {
      setMetricsState(previous);
      throw error;
    }
  }

  async function saveBenchmark(nextMetrics: AthleteMetrics) {
    const previous = metrics;
    setMetricsState(nextMetrics);
    const client = supabase;
    if (!client || !session) return;
    try {
      await withSavingState(async () => {
        const { error } = await client.from("athlete_profiles").update({
          benchmark_date: nextMetrics.benchmarkDate ?? null,
          benchmark_distance_km: nextMetrics.benchmarkDistanceKm ?? null,
          benchmark_time_seconds: nextMetrics.benchmarkTimeSeconds ?? null,
        }).eq("user_id", session.user.id);
        if (error) throw error;
      });
    } catch (error) {
      setMetricsState(previous);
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

    const previous = checkIns[sessionId];
    setCheckIns((current) => ({ ...current, [sessionId]: checkIn }));
    const client = supabase;
    if (!client || !session) return;
    try {
      await withSavingState(async () => {
        const { error } = await client.from("workout_checkins").upsert({
          user_id: session.user.id,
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
      });
    } catch (error) {
      setCheckIns((current) => {
        const next = { ...current };
        if (previous) next[sessionId] = previous;
        else delete next[sessionId];
        return next;
      });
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
    if (!client || !session) return;
    try {
      await withSavingState(async () => {
        if (!event) {
          const { error } = await client.from("coach_ratings").delete().eq("user_id", session.user.id).eq("recommendation_id", recommendationId);
          if (error) throw error;
          return;
        }
        const { error } = await client.from("coach_ratings").upsert({
          user_id: session.user.id,
          recommendation_id: event.recommendationId,
          rating: event.rating,
          created_at: event.createdAt,
        }, { onConflict: "user_id,recommendation_id" });
        if (error) throw error;
      });
    } catch (error) {
      setCoachRatings(previous);
      throw error;
    }
  }

  const refreshActivity = useCallback(async (activityId: string) => {
    const client = supabase;
    if (!client || !session) return null;
    const { data, error } = await client
      .from("activity_files")
      .select("*")
      .eq("user_id", session.user.id)
      .eq("id", activityId)
      .single();
    if (error) throw error;
    const activity = activityFromRow(data as Record<string, unknown>);
    setUploads((current) => current.map((item) => item.id === activityId ? activity : item));
    return activity;
  }, [session]);

  const processActivity = useCallback(async (activityId: string) => {
    const client = supabase;
    if (!client || !session) throw new Error("ต้องเข้าสู่ระบบก่อนวิเคราะห์กิจกรรม");
    if (processingActivitiesRef.current.has(activityId)) return;

    processingActivitiesRef.current.add(activityId);
    setProcessingActivityIds((current) => current.includes(activityId) ? current : [...current, activityId]);
    try {
      const response = await fetch("/api/activity/process", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ fileId: activityId }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      await refreshActivity(activityId).catch(() => null);
      if (!response.ok) throw new Error(body.error || "วิเคราะห์กิจกรรมไม่สำเร็จ");
    } catch (error) {
      await refreshActivity(activityId).catch(() => null);
      throw error;
    } finally {
      processingActivitiesRef.current.delete(activityId);
      setProcessingActivityIds((current) => current.filter((id) => id !== activityId));
    }
  }, [refreshActivity, session]);

  const retryActivity = useCallback(async (activityId: string) => {
    backfillAttemptedRef.current.add(activityId);
    await processActivity(activityId);
  }, [processActivity]);

  const linkActivityToSession = useCallback(async (activityId: string, sessionId: string | null) => {
    const client = supabase;
    if (!client || !session) throw new Error("ต้องเข้าสู่ระบบก่อนจับคู่ session");
    const previous = uploads.find((activity) => activity.id === activityId)?.linkedSessionId ?? null;
    setUploads((current) => current.map((activity) =>
      activity.id === activityId ? { ...activity, linkedSessionId: sessionId } : activity));
    try {
      const { data, error } = await client.rpc("set_activity_file_session", {
        p_file_id: activityId,
        p_planned_session_id: sessionId,
      });
      if (error) throw error;
      if (data !== true) throw new Error("จับคู่กิจกรรมกับ session ไม่สำเร็จ");
    } catch (error) {
      setUploads((current) => current.map((activity) =>
        activity.id === activityId ? { ...activity, linkedSessionId: previous } : activity));
      throw error;
    }
  }, [session, uploads]);

  useEffect(() => {
    if (!session || !dataReady || syncState === "saving") return;
    const pending = uploads
      .filter((activity) =>
        (
          activity.status === "uploaded"
          || processingLeaseExpired(activity)
          || activityThresholdsAreStale(activity, metrics)
        )
        && !backfillAttemptedRef.current.has(activity.id)
        && !processingActivitiesRef.current.has(activity.id))
      .slice(0, 2);
    if (pending.length === 0) {
      const nextLease = uploads
        .filter((activity) =>
          activity.status === "processing"
          && !backfillAttemptedRef.current.has(activity.id)
          && !processingActivitiesRef.current.has(activity.id))
        .map((activity) => ({
          id: activity.id,
          expiresAt: Date.parse(activity.processingLeaseExpiresAt || ""),
        }))
        .filter((lease) => Number.isFinite(lease.expiresAt))
        .sort((left, right) => left.expiresAt - right.expiresAt)[0];
      if (!nextLease) return;
      const timer = window.setTimeout(() => {
        if (processingActivitiesRef.current.has(nextLease.id)) return;
        backfillAttemptedRef.current.add(nextLease.id);
        void processActivity(nextLease.id).catch(() => undefined);
      }, Math.max(100, nextLease.expiresAt - Date.now() + 100));
      return () => window.clearTimeout(timer);
    }

    pending.forEach((activity) => backfillAttemptedRef.current.add(activity.id));
    void Promise.allSettled(pending.map((activity) => processActivity(activity.id)));
  }, [dataReady, metrics, processActivity, session, syncState, uploads]);

  async function uploadActivityFiles(files: File[]) {
    const accepted = files.filter((file) => /\.(fit|gpx|tcx)$/i.test(file.name));
    if (!accepted.length) throw new Error("รองรับเฉพาะไฟล์ FIT, GPX และ TCX");
    if (accepted.some((file) => file.size > 50 * 1024 * 1024)) throw new Error("แต่ละไฟล์ต้องมีขนาดไม่เกิน 50 MB");

    const client = supabase;
    if (!client || !session) {
      const uploadedAt = new Date().toISOString();
      setUploads((current) => [
        ...accepted.map((file): ActivityRecord => ({
          id: crypto.randomUUID(),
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

    const records: ActivityRecord[] = [];
    const revealAndProcessUploadedRecords = () => {
      if (!records.length) return;
      setUploads((current) => {
        const known = new Set(current.map((activity) => activity.id));
        return [
          ...records.filter((record) => !known.has(record.id)).slice().reverse(),
          ...current,
        ];
      });
      records.forEach((record) => backfillAttemptedRef.current.add(record.id));
      void Promise.allSettled(records.map((record) => processActivity(record.id)));
    };

    try {
      await withSavingState(async () => {
        for (const file of accepted) {
          const extension = file.name.split(".").pop()?.toLowerCase() as ActivityFileType;
          const id = crypto.randomUUID();
          const storagePath = `${session.user.id}/${id}.${extension}`;
          const { error: uploadError } = await client.storage.from("activity-files").upload(storagePath, file, {
            cacheControl: "3600",
            contentType: file.type || "application/octet-stream",
            upsert: false,
          });
          if (uploadError) throw uploadError;

          const uploadedAt = new Date().toISOString();
          const { error: rowError } = await client.from("activity_files").insert({
            id,
            user_id: session.user.id,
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
          records.push({
            id,
            name: file.name,
            size: file.size,
            uploadedAt,
            status: "uploaded",
            fileType: extension,
          });
        }
      });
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

    if (!client || !session) {
      return {
        ...emptyReadinessDraft(capturedOn),
        imageName: originalName,
        parseError: "Preview mode ยังเรียก AI ไม่ได้ กรุณากรอกค่าจากภาพด้วยตนเอง",
      };
    }

    setSyncState("saving");
    setCloudError("");
    const importId = crypto.randomUUID();
    const extension = prepared.type === "image/png" ? "png" : prepared.type === "image/jpeg" ? "jpg" : "webp";
    const storagePath = `${session.user.id}/${capturedOn}/${importId}.${extension}`;

    try {
      const { error: uploadError } = await client.storage
        .from("readiness-screenshots")
        .upload(storagePath, prepared, {
          cacheControl: "3600",
          contentType: prepared.type,
          upsert: false,
        });
      if (uploadError) throw uploadError;

      const { error: insertError } = await client.from("readiness_imports").insert({
        id: importId,
        user_id: session.user.id,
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
            Authorization: `Bearer ${session.access_token}`,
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
        setSyncState("synced");
        return draftFromParsed(body.parsed || body.data || null, capturedOn, importId, originalName);
      } catch (parseError) {
        const message = errorMessage(parseError);
        setSyncState("synced");
        return {
          ...emptyReadinessDraft(capturedOn),
          importId,
          imageName: originalName,
          parseError: `${message} — ภาพถูกเก็บแล้วและยังกรอกค่าเองได้`,
        };
      }
    } catch (error) {
      setCloudError(errorMessage(error));
      setSyncState("error");
      throw error;
    }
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
    if (!client || !session) {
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

    await withSavingState(async () => {
      const confirmedAt = new Date().toISOString();
      const { data, error } = await client.from("daily_readiness").upsert({
        user_id: session.user.id,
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
        const { data: importConfirmed, error: importError } = await client.rpc("confirm_readiness_import", {
          p_import_id: draft.importId,
        });
        if (importError) throw importError;
        if (importConfirmed !== true) throw new Error("ไม่พบภาพ Readiness ที่ต้องการยืนยัน");
      }

      const saved = readinessFromRow(data as Record<string, unknown>);
      setReadinessHistory((current) => sortReadinessHistory([
        saved,
        ...current.filter((item) => item.readinessDate !== saved.readinessDate),
      ]));
    });
  }

  return {
    authReady,
    cloudError,
    coachRatings,
    checkIns,
    configured: isSupabaseConfigured,
    dataReady,
    hyroxDay,
    metrics,
    processingActivityIds,
    readinessHistory,
    session,
    signInWithEmail,
    signOut,
    saveBenchmark,
    saveCheckIn,
    saveCoachRating,
    saveHyroxDay,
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

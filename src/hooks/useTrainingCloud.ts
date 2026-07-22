import type { Session, User } from "@supabase/supabase-js";
import { useCallback, useEffect, useState } from "react";
import { isSupabaseConfigured, supabase } from "../lib/supabase";
import type {
  AthleteMetrics,
  CheckIn,
  CoachRatingEvent,
  HyroxDay,
  UploadRecord,
} from "../types/training";

type SyncState = "preview" | "loading" | "synced" | "saving" | "error";

type ProfileRow = Record<string, unknown>;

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

export function useTrainingCloud(defaultMetrics: AthleteMetrics) {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(!isSupabaseConfigured);
  const [dataReady, setDataReady] = useState(!isSupabaseConfigured);
  const [syncState, setSyncState] = useState<SyncState>(isSupabaseConfigured ? "loading" : "preview");
  const [cloudError, setCloudError] = useState("");
  const [checkIns, setCheckIns] = useState<Record<string, CheckIn>>({});
  const [uploads, setUploads] = useState<UploadRecord[]>([]);
  const [hyroxDay, setHyroxDayState] = useState<HyroxDay>("sat");
  const [metrics, setMetricsState] = useState<AthleteMetrics>(defaultMetrics);
  const [coachRatings, setCoachRatings] = useState<CoachRatingEvent[]>([]);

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
        setCoachRatings([]);
        setMetricsState(defaultMetrics);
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

      const [checkInResult, uploadResult, ratingResult] = await Promise.all([
        supabase.from("workout_checkins").select("*").eq("user_id", user.id).order("completed_at"),
        supabase.from("activity_files").select("*").eq("user_id", user.id).order("uploaded_at", { ascending: false }),
        supabase.from("coach_ratings").select("*").eq("user_id", user.id).order("created_at"),
      ]);

      if (checkInResult.error) throw checkInResult.error;
      if (uploadResult.error) throw uploadResult.error;
      if (ratingResult.error) throw ratingResult.error;

      const nextCheckIns = Object.fromEntries(
        (checkInResult.data || []).map((row) => [
          row.session_id,
          {
            sessionId: row.session_id,
            rpe: row.rpe,
            soreness: row.soreness,
            sleep: String(row.sleep_hours ?? ""),
            pain: row.pain,
            note: row.note || "",
            actualMinutes: row.actual_minutes === null ? "" : String(row.actual_minutes),
            distanceKm: row.distance_km === null ? "" : String(row.distance_km),
            completedAt: row.completed_at,
          } satisfies CheckIn,
        ]),
      );

      setMetricsState(metricsFromProfile(profileResult.data as ProfileRow, defaultMetrics));
      setHyroxDayState(profileResult.data.hyrox_day === "sun" ? "sun" : "sat");
      setCheckIns(nextCheckIns);
      setUploads((uploadResult.data || []).map((row) => ({
        id: row.id,
        name: row.original_name,
        size: Number(row.size_bytes),
        uploadedAt: row.uploaded_at,
        status: row.status,
      })));
      setCoachRatings((ratingResult.data || []).map((row) => ({
        recommendationId: row.recommendation_id,
        rating: row.rating,
        createdAt: row.created_at,
      })));
      setSyncState("synced");
    } catch (error) {
      setCloudError(errorMessage(error));
      setSyncState("error");
    } finally {
      setDataReady(true);
    }
  }, [defaultMetrics]);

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
    const previous = hyroxDay;
    setHyroxDayState(day);
    const client = supabase;
    if (!client || !session) return;
    try {
      await withSavingState(async () => {
        const { error } = await client.from("athlete_profiles").update({ hyrox_day: day }).eq("user_id", session.user.id);
        if (error) throw error;
      });
    } catch (error) {
      setHyroxDayState(previous);
      throw error;
    }
  }

  async function saveThreshold(nextMetrics: AthleteMetrics) {
    const previous = metrics;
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
    const previous = checkIns[sessionId];
    setCheckIns((current) => ({ ...current, [sessionId]: checkIn }));
    const client = supabase;
    if (!client || !session) return;
    try {
      await withSavingState(async () => {
        const { error } = await client.from("workout_checkins").upsert({
          user_id: session.user.id,
          session_id: sessionId,
          rpe: checkIn.rpe,
          soreness: checkIn.soreness,
          sleep_hours: checkIn.sleep ? Number(checkIn.sleep) : null,
          pain: checkIn.pain,
          note: checkIn.note || null,
          actual_minutes: checkIn.actualMinutes ? Number(checkIn.actualMinutes) : null,
          distance_km: checkIn.distanceKm ? Number(checkIn.distanceKm) : null,
          completed_at: checkIn.completedAt || new Date().toISOString(),
        }, { onConflict: "user_id,session_id" });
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

  async function uploadActivityFiles(files: File[]) {
    const accepted = files.filter((file) => /\.(fit|gpx|tcx)$/i.test(file.name));
    if (!accepted.length) throw new Error("รองรับเฉพาะไฟล์ FIT, GPX และ TCX");
    if (accepted.some((file) => file.size > 50 * 1024 * 1024)) throw new Error("แต่ละไฟล์ต้องมีขนาดไม่เกิน 50 MB");

    const client = supabase;
    if (!client || !session) {
      setUploads((current) => [
        ...accepted.map((file) => ({ name: file.name, size: file.size, uploadedAt: new Date().toISOString(), status: "uploaded" as const })),
        ...current,
      ]);
      return;
    }

    await withSavingState(async () => {
      const records: UploadRecord[] = [];
      for (const file of accepted) {
        const extension = file.name.split(".").pop()?.toLowerCase() || "fit";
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
        if (rowError) throw rowError;
        records.push({ id, name: file.name, size: file.size, uploadedAt, status: "uploaded" });
      }
      setUploads((current) => [...records.reverse(), ...current]);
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
    session,
    signInWithEmail,
    signOut,
    saveBenchmark,
    saveCheckIn,
    saveCoachRating,
    saveHyroxDay,
    saveThreshold,
    syncState,
    uploadActivityFiles,
    uploads,
  };
}

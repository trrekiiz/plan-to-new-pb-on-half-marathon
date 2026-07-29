import { randomUUID } from "node:crypto";
import { basename, extname } from "node:path";
import { readFile, stat } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { parseActivityFile } from "../api/_lib/activity-parser";
import type {
  ActivityFileType,
  ActivitySummary,
  ActivityThresholds,
} from "../src/types/activity";

const ACTIVITY_BUCKET = "activity-files";
const SUPPORTED_TYPES = new Set<ActivityFileType>(["fit", "gpx", "tcx"]);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ImportArguments = {
  userId: string;
  dryRun: boolean;
  filePaths: string[];
};

function parseArguments(argv: string[]): ImportArguments {
  let userId = "";
  let dryRun = false;
  const filePaths: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--user-id") {
      userId = argv[index + 1] || "";
      index += 1;
    } else if (argument === "--dry-run") {
      dryRun = true;
    } else {
      filePaths.push(argument);
    }
  }

  if (!UUID_PATTERN.test(userId)) {
    throw new Error("Pass a valid Supabase user UUID with --user-id.");
  }
  if (filePaths.length === 0) {
    throw new Error("Pass at least one FIT, GPX, or TCX file path.");
  }
  return { userId, dryRun, filePaths };
}

function requiredEnvironment(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function fileTypeFor(path: string): ActivityFileType {
  const extension = extname(path).slice(1).toLowerCase() as ActivityFileType;
  if (!SUPPORTED_TYPES.has(extension)) {
    throw new Error(`Unsupported activity extension: ${extension || "(none)"}`);
  }
  return extension;
}

function finiteNumber(value: unknown) {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function inferredSessionKind(summary: ActivitySummary) {
  const sport = `${summary.sport} ${summary.subSport ?? ""}`.toLowerCase();
  if (
    sport.includes("training")
    || sport.includes("cardio")
    || sport.includes("fitness")
  ) {
    return "hyrox";
  }
  if (!sport.includes("run")) return null;
  if (summary.distanceMeters >= 18_000) return "race";
  if (summary.durationSeconds >= 75 * 60) return "long";
  if ((summary.analysis.aboveEasyHeartRatePercent ?? 0) >= 25) return "quality";
  return "easy";
}

function compactSummary(summary: ActivitySummary) {
  return {
    activityDate: summary.activityDate,
    sport: summary.sport,
    durationMinutes: Math.round(summary.durationSeconds / 60),
    distanceKm: Number((summary.distanceMeters / 1000).toFixed(2)),
    averagePaceSecondsPerKm: summary.averagePaceSecondsPerKm,
    averageHeartRate: summary.heartRate.average,
    maximumHeartRate: summary.heartRate.maximum,
    averagePower: summary.power.average,
    edwardsLoad: summary.analysis.edwards.load,
    easyHeartRatePercent: summary.analysis.easyHeartRatePercent,
    aboveEasyHeartRatePercent: summary.analysis.aboveEasyHeartRatePercent,
    heartRateDriftPercent: summary.analysis.heartRateDrift?.percent ?? null,
  };
}

async function main() {
  const { userId, dryRun, filePaths } = parseArguments(process.argv.slice(2));
  const url = requiredEnvironment("SUPABASE_URL");
  const serviceRoleKey = requiredEnvironment("SUPABASE_SERVICE_ROLE_KEY");
  const supabase = createClient(url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });

  const [{ data: authUser, error: authError }, { data: profile, error: profileError }] =
    await Promise.all([
      supabase.auth.admin.getUserById(userId),
      supabase
        .from("athlete_profiles")
        .select("hr_max,lt_hr,lt_power,vt1_hr")
        .eq("user_id", userId)
        .single(),
    ]);
  if (authError || !authUser.user) throw authError || new Error("User not found.");
  if (profileError || !profile) throw profileError || new Error("Athlete profile not found.");

  const thresholds: ActivityThresholds = {
    hrMax: finiteNumber(profile.hr_max) ?? 0,
    ltHr: finiteNumber(profile.lt_hr) ?? 0,
    ltPower: finiteNumber(profile.lt_power) ?? 0,
    vt1Hr: finiteNumber(profile.vt1_hr),
  };
  if (thresholds.hrMax <= 0 || thresholds.ltHr <= 0 || thresholds.ltPower <= 0) {
    throw new Error("Athlete thresholds are incomplete.");
  }

  for (const filePath of filePaths) {
    const type = fileTypeFor(filePath);
    const [bytes, fileStats] = await Promise.all([readFile(filePath), stat(filePath)]);
    const summary = parseActivityFile(type, new Uint8Array(bytes), thresholds);
    const plannedKind = inferredSessionKind(summary);
    const plannedSessionId = plannedKind
      ? `${summary.activityDate}:${plannedKind}`
      : null;

    const { data: existing, error: existingError } = await supabase
      .from("activity_files")
      .select("id,original_name,status,analysis_revision")
      .eq("user_id", userId)
      .eq("content_sha256", summary.sourceSha256)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existing) {
      console.log(JSON.stringify({
        action: "skipped_existing",
        file: basename(filePath),
        activityId: existing.id,
        status: existing.status,
        analysisRevision: existing.analysis_revision,
        analysis: compactSummary(summary),
      }));
      continue;
    }

    if (dryRun) {
      console.log(JSON.stringify({
        action: "dry_run",
        file: basename(filePath),
        plannedSessionId,
        analysis: compactSummary(summary),
      }));
      continue;
    }

    const activityId = randomUUID();
    const storagePath = `${userId}/${activityId}.${type}`;
    const now = new Date().toISOString();
    const uploadedAt = fileStats.birthtimeMs > 0
      ? fileStats.birthtime.toISOString()
      : now;

    const { error: uploadError } = await supabase.storage
      .from(ACTIVITY_BUCKET)
      .upload(storagePath, bytes, {
        cacheControl: "3600",
        contentType: "application/octet-stream",
        upsert: false,
      });
    if (uploadError) throw uploadError;

    try {
      const { error: rowError } = await supabase.from("activity_files").insert({
        id: activityId,
        user_id: userId,
        original_name: basename(filePath),
        size_bytes: bytes.byteLength,
        storage_path: storagePath,
        file_type: type,
        status: "ready",
        parse_error: null,
        summary,
        uploaded_at: uploadedAt,
        processed_at: now,
        planned_session_id: plannedSessionId,
        content_sha256: summary.sourceSha256,
        duplicate_of_file_id: null,
        analysis_version: summary.analyzerVersion,
        analysis_revision: 1,
        processing_attempt_count: 1,
        processing_lease_token: null,
        processing_lease_expires_at: null,
        processing_started_at: null,
        link_source: plannedSessionId ? "manual" : null,
        match_confidence: null,
        match_reason: null,
        matched_at: plannedSessionId ? now : null,
        auto_match_dismissed_at: null,
        updated_at: now,
      });
      if (rowError) throw rowError;

      const { error: analysisError } = await supabase.from("activity_analyses").insert({
        activity_file_id: activityId,
        user_id: userId,
        analysis_revision: 1,
        analyzer_version: summary.analyzerVersion,
        analysis_schema_version: summary.schemaVersion,
        threshold_snapshot: summary.thresholds,
        source_sha256: summary.sourceSha256,
        result: summary,
        analyzed_at: now,
      });
      if (analysisError) throw analysisError;
    } catch (error) {
      await supabase.from("activity_files").delete().eq("id", activityId);
      await supabase.storage.from(ACTIVITY_BUCKET).remove([storagePath]);
      throw error;
    }

    console.log(JSON.stringify({
      action: "imported",
      file: basename(filePath),
      activityId,
      plannedSessionId,
      analysis: compactSummary(summary),
    }));
  }
}

await main();

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AUTO_ACTIVITY_MATCH_MIN_CONFIDENCE,
  matchActivityToSession,
  type ActivitySessionMatch,
} from "../../src/lib/activity-matching.js";
import type { AdaptiveSession } from "../../src/lib/adaptive-plan.js";
import {
  TRAINING_PLAN_END_DATE,
  TRAINING_PLAN_START_DATE,
  isIsoDate,
  startOfIsoWeek,
  type IsoDate,
} from "../../src/lib/training-calendar.js";
import { buildWeekSessions } from "../../src/lib/training-plan.js";
import type { ActivityRecord, ActivitySummary } from "../../src/types/activity.js";
import type { HyroxDay } from "../../src/types/training.js";

export type StravaAutoMatchRow = {
  id: unknown;
  user_id?: unknown;
  strava_activity_id?: unknown;
  activity_date?: unknown;
  name?: unknown;
  summary?: unknown;
  planned_session_id?: unknown;
  auto_match_dismissed_at?: unknown;
  deleted_at?: unknown;
};

export type ServerAutoMatchInput = {
  id: string;
  source: "strava";
  externalActivityId: string | null;
  canonicalActivityDate: string;
  name: string;
  summary: ActivitySummary;
  plannedSessionId: string | null;
  autoMatchDismissedAt: string | null;
  deletedAt: string | null;
};

export type ServerAutoMatchResult = {
  status: "matched" | "ineligible" | "no_match" | "race_lost";
  sessionId: string | null;
  confidence: number | null;
  reason: string | null;
};

function optionalString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function stravaAutoMatchInput(
  row: StravaAutoMatchRow,
): ServerAutoMatchInput | null {
  const id = optionalString(row.id);
  const activityDate = optionalString(row.activity_date);
  const summary = row.summary;
  if (
    !id
    || !activityDate
    || !isIsoDate(activityDate)
    || !summary
    || typeof summary !== "object"
    || Array.isArray(summary)
    || (summary as Partial<ActivitySummary>).schemaVersion !== 1
  ) {
    return null;
  }
  return {
    id,
    source: "strava",
    externalActivityId: row.strava_activity_id === null
      || row.strava_activity_id === undefined
      ? null
      : String(row.strava_activity_id),
    canonicalActivityDate: activityDate,
    name: optionalString(row.name) ?? "Strava activity",
    summary: summary as ActivitySummary,
    plannedSessionId: optionalString(row.planned_session_id),
    autoMatchDismissedAt: optionalString(row.auto_match_dismissed_at),
    deletedAt: optionalString(row.deleted_at),
  };
}

export function activityRecordForServerMatch(
  input: ServerAutoMatchInput,
): ActivityRecord {
  return {
    id: input.id,
    source: input.source,
    externalActivityId: input.externalActivityId,
    name: input.name,
    size: 0,
    uploadedAt: input.summary.startTime,
    status: "ready",
    fileType: null,
    summary: {
      ...input.summary,
      // Strava's persisted local date is canonical for plan identity and for
      // the DB constraint, even if an older analyzer inferred another date.
      activityDate: input.canonicalActivityDate,
    },
    linkedSessionId: input.plannedSessionId,
    autoMatchDismissedAt: input.autoMatchDismissedAt,
    duplicateOfFileId: null,
  };
}

export function serverMatchEligibility(input: ServerAutoMatchInput) {
  return (
    input.plannedSessionId === null
    && input.autoMatchDismissedAt === null
    && input.deletedAt === null
    && isIsoDate(input.canonicalActivityDate)
    && input.canonicalActivityDate >= TRAINING_PLAN_START_DATE
    && input.canonicalActivityDate <= TRAINING_PLAN_END_DATE
  );
}

export function matchServerActivityToSessions(
  input: ServerAutoMatchInput,
  sessions: readonly AdaptiveSession[],
): ActivitySessionMatch {
  if (!serverMatchEligibility(input)) {
    return { session: null, confidence: null, reason: null, candidateCount: 0 };
  }
  return matchActivityToSession(activityRecordForServerMatch(input), sessions);
}

async function profileHyroxDay(
  serviceClient: SupabaseClient,
  userId: string,
): Promise<HyroxDay> {
  const { data, error } = await serviceClient
    .from("athlete_profiles")
    .select("hyrox_day")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data?.hyrox_day === "sun" ? "sun" : "sat";
}

export function createServerActivityAutoMatcher(
  serviceClient: SupabaseClient,
  userId: string,
) {
  let fallbackHyroxDay: Promise<HyroxDay> | null = null;
  const sessionsByWeek = new Map<IsoDate, Promise<AdaptiveSession[]>>();

  function sessionsForActivityDate(activityDate: IsoDate) {
    const weekStart = startOfIsoWeek(activityDate);
    const cached = sessionsByWeek.get(weekStart);
    if (cached) return cached;
    const sessions = (async () => {
      const [{ data, error }, fallback] = await Promise.all([
        serviceClient
          .from("weekly_plan_preferences")
          .select("hyrox_day")
          .eq("user_id", userId)
          .eq("week_start", weekStart)
          .maybeSingle(),
        fallbackHyroxDay ??= profileHyroxDay(serviceClient, userId),
      ]);
      if (error) throw error;
      const hyroxDay: HyroxDay = data?.hyrox_day === "sun"
        ? "sun"
        : data?.hyrox_day === "sat"
          ? "sat"
          : fallback;
      return buildWeekSessions({ weekStart, hyroxDay });
    })();
    sessionsByWeek.set(weekStart, sessions);
    return sessions;
  }

  async function matchStravaRow(
    row: StravaAutoMatchRow,
  ): Promise<ServerAutoMatchResult> {
    const input = stravaAutoMatchInput(row);
    if (!input || !serverMatchEligibility(input)) {
      return {
        status: "ineligible",
        sessionId: null,
        confidence: null,
        reason: null,
      };
    }
    const sessions = await sessionsForActivityDate(
      input.canonicalActivityDate as IsoDate,
    );
    const match = matchServerActivityToSessions(input, sessions);
    if (
      !match.session
      || match.confidence === null
      || match.confidence < AUTO_ACTIVITY_MATCH_MIN_CONFIDENCE
      || !match.reason
    ) {
      return {
        status: "no_match",
        sessionId: null,
        confidence: match.confidence,
        reason: match.reason,
      };
    }

    const confidence = Math.round(match.confidence);
    const reason = match.reason.slice(0, 500);
    const linkedAt = new Date().toISOString();
    const { data, error } = await serviceClient
      .from("strava_activities")
      .update({
        planned_session_id: match.session.id,
        link_source: "auto",
        match_confidence: confidence,
        match_reason: reason,
        linked_at: linkedAt,
      })
      .eq("id", input.id)
      .eq("user_id", userId)
      .eq("activity_date", input.canonicalActivityDate)
      .is("planned_session_id", null)
      .is("auto_match_dismissed_at", null)
      .is("deleted_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    return data
      ? {
          status: "matched",
          sessionId: match.session.id,
          confidence,
          reason,
        }
      : {
          status: "race_lost",
          sessionId: null,
          confidence: null,
          reason: null,
        };
  }

  return { matchStravaRow };
}

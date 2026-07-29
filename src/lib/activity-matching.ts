import type { AdaptiveSession } from "./adaptive-plan";
import type { ActivityRecord } from "../types/activity";

export const AUTO_ACTIVITY_MATCH_MIN_CONFIDENCE = 95;

export type ActivitySessionMatch = {
  session: AdaptiveSession | null;
  confidence: number | null;
  reason: string | null;
  candidateCount: number;
};

type ActivityClass = "run" | "hyrox" | "other";

const RUN_SESSION_KINDS = new Set(["easy", "quality", "long", "race"]);
const HYROX_ACTIVITY_PATTERN =
  /\b(?:hyrox|training|workout|functional|hiit|strength|crossfit|weight|gym|circuit|cardio|fitness)\b/i;

function activityText(activity: ActivityRecord) {
  if (!activity.summary) return "";
  return [
    activity.summary.sport,
    activity.summary.subSport,
    activity.summary.name,
    activity.name,
  ].filter(Boolean).join(" ");
}

function classifyActivity(activity: ActivityRecord): ActivityClass {
  const value = activityText(activity);
  if (/\brun(?:ning)?\b/i.test(value)) return "run";
  if (HYROX_ACTIVITY_PATTERN.test(value)) return "hyrox";
  return "other";
}

function effectiveSessionKind(session: AdaptiveSession) {
  return session.adaptation?.decision === "deintensify" ? "easy" : session.kind;
}

export function isActivitySessionCompatible(
  activity: ActivityRecord,
  session: AdaptiveSession,
) {
  if (
    !activity.summary
    || activity.summary.activityDate !== session.plannedFor
    || session.kind === "rest"
  ) {
    return false;
  }

  const activityClass = classifyActivity(activity);
  const sessionKind = effectiveSessionKind(session);
  if (activityClass === "run") return RUN_SESSION_KINDS.has(sessionKind);
  if (activityClass === "hyrox") return sessionKind === "hyrox";
  return false;
}

function identityConfidence(activity: ActivityRecord, session: AdaptiveSession) {
  if (!activity.summary) return 0;
  const plannedMinutes = session.prescription.durationRangeMinutes
    ? (
        session.prescription.durationRangeMinutes[0]
        + session.prescription.durationRangeMinutes[1]
      ) / 2
    : session.prescription.durationMinutes;
  const actualMinutes =
    (activity.summary.movingSeconds || activity.summary.durationSeconds) / 60;

  // Date + activity class + a single compatible slot establish identity.
  // Effort compliance (HR zones, drift, pace) is deliberately evaluated by
  // activity feedback and the Adaptive Coach, not by the matcher.
  let confidence = 96;
  if (plannedMinutes && actualMinutes > 0) {
    const durationRatio = actualMinutes / plannedMinutes;
    if (durationRatio >= 0.65 && durationRatio <= 1.4) confidence += 2;
    else if (durationRatio < 0.25 || durationRatio > 3) confidence -= 8;
  }
  return Math.min(98, confidence);
}

export function matchActivityToSession(
  activity: ActivityRecord,
  sessions: readonly AdaptiveSession[],
): ActivitySessionMatch {
  if (activity.status !== "ready" || !activity.summary || activity.duplicateOfFileId) {
    return { session: null, confidence: null, reason: null, candidateCount: 0 };
  }

  const candidates = sessions.filter((session) =>
    isActivitySessionCompatible(activity, session));
  if (candidates.length !== 1) {
    return {
      session: null,
      confidence: null,
      reason: null,
      candidateCount: candidates.length,
    };
  }

  const session = candidates[0];
  return {
    session,
    confidence: identityConfidence(activity, session),
    reason:
      "วันที่และชนิดกิจกรรมตรงกับ session เดียวในตาราง โดยประเมิน effort แยกใน Adaptive Coach",
    candidateCount: 1,
  };
}

import * as Dialog from "@radix-ui/react-dialog";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import {
  Activity,
  CalendarDays,
  Check,
  ChevronRight,
  Cloud,
  CloudOff,
  Clock3,
  Database,
  Dumbbell,
  Flag,
  Footprints,
  Gauge,
  HeartPulse,
  LayoutDashboard,
  Link2,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sunrise,
  TrendingUp,
  Unplug,
  UnlockKeyhole,
  UserRound,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ActivityCenter } from "./components/ActivityCenter";
import { getReadinessSuggestion, MorningReadinessView } from "./components/MorningReadinessView";
import { useTrainingCloud } from "./hooks/useTrainingCloud";
import { getActivityFeedback } from "./lib/activity-feedback";
import {
  appViewFromHref,
  hrefForAppView,
  hrefWithoutStravaCallback,
  stravaCallbackFromHref,
  type AppView,
} from "./lib/app-route";
import {
  applyAdaptivePlan,
  activityUsesCurrentThresholds,
  buildAdaptivePlanProposal,
  type AdaptivePlanProposal,
  type AdaptivePlanStatus,
  type AdaptiveSession,
  type PersistedAdaptivePlan,
} from "./lib/adaptive-plan";
import {
  addIsoDateDays,
  differenceInIsoDateDays,
  formatThaiDate,
  formatThaiDateRange,
  formatThaiWeekRange,
  formatThaiWeekdayDate,
  getRaceCountdowns,
  getTrainingPhases,
  isIsoDate,
  millisecondsUntilBangkokDateChange,
  startOfIsoWeek,
  toBangkokIsoDate,
  type IsoDate,
  type TrainingPhase,
} from "./lib/training-calendar";
import { buildWeekSessions, getTodaySession, type SessionPrescription } from "./lib/training-plan";
import { cn } from "./lib/utils";
import { emptyReadinessDraft, type DailyReadiness } from "./types/readiness";
import type { ActivityPlannedSession, ActivityRecord } from "./types/activity";
import type {
  StravaConnection,
  StravaOperation,
  StravaSyncResult,
} from "./types/integrations";
import type {
  AthleteMetrics,
  CheckIn,
  CoachRating,
  CoachRatingEvent,
  HyroxDay,
  WorkoutKind,
} from "./types/training";

type View = AppView;
type Session = AdaptiveSession;
type SessionKind = Session["kind"];

type CoachPreferenceModel = {
  feedbackCount: number;
  intensityBias: number;
  alignmentRate: number | null;
  label: string;
};

type TrainingTargets = {
  easyHrLow: number;
  easyHrHigh: number;
  easyPowerLow: number;
  easyPowerHigh: number;
  vdot: number | null;
  paces: null | {
    easySlow: number;
    easyFast: number;
    marathon: number;
    threshold: number;
    interval: number;
  };
};

type StravaAnalysisStats = {
  analyzed: number;
  runs: number;
  workouts: number;
  withHeartRate: number;
  withPower: number;
  runDistanceKm: number;
  latestActivityDate: IsoDate | null;
};

const defaultMetrics: AthleteMetrics = {
  measuredAt: "2026-06-10",
  source: "Garmin Threshold",
  vo2Max: 41,
  hrMax: 209,
  ltHr: 192,
  ltPaceSeconds: 353,
  ltPower: 299,
  weightKg: 74,
};

const navItems = [
  { id: "today" as const, label: "วันนี้", icon: LayoutDashboard },
  { id: "readiness" as const, label: "เช็กเช้า", icon: Sunrise },
  { id: "plan" as const, label: "ตาราง", icon: CalendarDays },
  { id: "upload" as const, label: "กิจกรรม", icon: Activity },
  { id: "profile" as const, label: "โปรไฟล์", icon: UserRound },
];

const sessionIcon: Record<SessionKind, typeof Activity> = {
  rest: Clock3,
  easy: Footprints,
  quality: Zap,
  hyrox: Dumbbell,
  long: Activity,
  race: Flag,
};

function useBangkokToday(): IsoDate {
  const [today, setToday] = useState<IsoDate>(() => toBangkokIsoDate());

  useEffect(() => {
    let rolloverTimer = 0;

    const refreshToday = () => {
      const nextToday = toBangkokIsoDate();
      setToday((current) => current === nextToday ? current : nextToday);
    };
    const armRollover = () => {
      window.clearTimeout(rolloverTimer);
      rolloverTimer = window.setTimeout(() => {
        refreshToday();
        armRollover();
      }, millisecondsUntilBangkokDateChange() + 50);
    };
    const refreshAndRearm = () => {
      refreshToday();
      armRollover();
    };
    const handleVisibilityChange = () => {
      if (!document.hidden) refreshAndRearm();
    };

    armRollover();
    window.addEventListener("focus", refreshAndRearm);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.clearTimeout(rolloverTimer);
      window.removeEventListener("focus", refreshAndRearm);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  return today;
}

function bangkokNoon(isoDate: IsoDate) {
  return new Date(`${isoDate}T12:00:00+07:00`);
}

function getPhaseWeekLabel(today: IsoDate, phase: TrainingPhase | null) {
  if (!phase) return "นอกช่วงแผน · ตรวจตารางก่อนซ้อม";
  const phaseWeekStart = startOfIsoWeek(phase.startDate);
  const currentWeekStart = startOfIsoWeek(today);
  const weekNumber = Math.floor(differenceInIsoDateDays(phaseWeekStart, currentWeekStart) / 7) + 1;
  return `${phase.title} · week ${String(Math.max(1, weekNumber)).padStart(2, "0")}`;
}

function formatPace(totalSeconds: number) {
  const rounded = Math.round(totalSeconds);
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function parsePace(value: string) {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  return seconds < 60 ? minutes * 60 + seconds : null;
}

function parseDuration(value: string) {
  const parts = value.trim().split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part)) || parts.length < 2 || parts.length > 3) return null;
  const [hours, minutes, seconds] = parts.length === 3 ? parts : [0, parts[0], parts[1]];
  if (minutes >= 60 || seconds >= 60) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

function formatDuration(totalSeconds?: number) {
  if (!totalSeconds) return "";
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function calculateVdot(distanceKm?: number, timeSeconds?: number) {
  if (!distanceKm || !timeSeconds || distanceKm <= 0 || timeSeconds <= 0) return null;
  const minutes = timeSeconds / 60;
  const velocity = (distanceKm * 1000) / minutes;
  const oxygenCost = -4.6 + 0.182258 * velocity + 0.000104 * velocity * velocity;
  const sustainableFraction = 0.8 + 0.1894393 * Math.exp(-0.012778 * minutes) + 0.2989558 * Math.exp(-0.1932605 * minutes);
  const vdot = oxygenCost / sustainableFraction;
  return Number.isFinite(vdot) && vdot > 0 ? vdot : null;
}

function paceAtVdotFraction(vdot: number, fraction: number) {
  const oxygen = vdot * fraction;
  const a = 0.000104;
  const b = 0.182258;
  const c = -(oxygen + 4.6);
  const velocity = (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
  return 60000 / velocity;
}

function getTrainingTargets(metrics: AthleteMetrics): TrainingTargets {
  const easyHrHigh = metrics.vt1Hr || Math.round(metrics.ltHr * 0.875);
  const easyHrLow = metrics.vt1Hr ? Math.max(90, metrics.vt1Hr - 15) : Math.round(metrics.ltHr * 0.81);
  const vdot = calculateVdot(metrics.benchmarkDistanceKm, metrics.benchmarkTimeSeconds);
  return {
    easyHrLow,
    easyHrHigh,
    easyPowerLow: Math.round(metrics.ltPower * 0.7),
    easyPowerHigh: Math.round(metrics.ltPower * 0.79),
    vdot,
    paces: vdot
      ? {
          easySlow: paceAtVdotFraction(vdot, 0.65),
          easyFast: paceAtVdotFraction(vdot, 0.74),
          marathon: paceAtVdotFraction(vdot, 0.8),
          threshold: paceAtVdotFraction(vdot, 0.88),
          interval: paceAtVdotFraction(vdot, 0.98),
        }
      : null,
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function getCoachPreferenceModel(events: CoachRatingEvent[]): CoachPreferenceModel {
  const ordered = [...events].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let intensityBias = 0;
  let aligned = 0;

  ordered.forEach((event, index) => {
    if (event.rating === "right") aligned += 1;
    const direction = event.rating === "too_easy" ? 1 : event.rating === "too_hard" ? -1 : 0;
    const learningRate = 0.06 / Math.sqrt(index + 1);
    intensityBias = clamp(intensityBias + direction * learningRate, -0.15, 0.15);
  });

  return {
    feedbackCount: ordered.length,
    intensityBias,
    alignmentRate: ordered.length ? aligned / ordered.length : null,
    label: intensityBias > 0.025 ? "เอนทางเพิ่มโหลด" : intensityBias < -0.025 ? "เอนทางระวังโหลด" : "สมดุล",
  };
}

function morningCoachFeedback(readiness: DailyReadiness, preferenceNote: string) {
  const suggestion = getReadinessSuggestion(readiness);
  const score = readiness.readinessScore === null ? "ยังไม่มีคะแนน" : `Readiness ${readiness.readinessScore}/100`;
  return {
    recommendationId: `morning:${readiness.readinessDate}:${readiness.confirmedAt}`,
    title: suggestion.title,
    body: `${suggestion.body} สัญญาณเช้า: ${suggestion.reasons.join(" · ")}`,
    action: suggestion.action,
    pace: score,
    confidence: readiness.readinessScore === null ? 76 : 92,
    preferenceNote: `Morning check · ${preferenceNote}`,
    safetyLock: suggestion.level === "hold",
  };
}

function sessionKindFromId(sessionId: string | null | undefined): WorkoutKind | null {
  const kind = sessionId?.split(":").at(-1);
  return kind && ["rest", "easy", "quality", "hyrox", "long", "race"].includes(kind)
    ? kind as WorkoutKind
    : null;
}

function effectiveActivitySessionId(activity: ActivityRecord) {
  if (activity.linkedSessionId) return activity.linkedSessionId;
  return (activity.matchConfidence ?? 0) >= 95 ? activity.suggestedSessionId ?? null : null;
}

function isDuplicateActivity(activity: ActivityRecord) {
  return Boolean(
    (activity as ActivityRecord & { duplicateOfFileId?: string | null }).duplicateOfFileId,
  );
}

function isSessionCompatibleWithActivity(session: Session, activity: ActivityRecord) {
  if (!activity.summary || session.plannedFor !== activity.summary.activityDate || session.kind === "rest") {
    return false;
  }

  const plannedKind = session.adaptation?.decision === "deintensify" ? "easy" : session.kind;
  const activityType = `${activity.summary.sport} ${activity.summary.subSport ?? ""}`.toLowerCase();
  if (activityType.includes("run")) {
    return ["easy", "quality", "long", "race"].includes(plannedKind);
  }
  if (activityType.includes("training") || activityType.includes("cardio") || activityType.includes("fitness")) {
    return plannedKind === "hyrox";
  }
  return false;
}

function getActivityMatchConfidence(session: Session, activity: ActivityRecord) {
  if (!activity.summary) return 0;
  const summary = activity.summary;
  const plannedKind = session.adaptation?.decision === "deintensify" ? "easy" : session.kind;
  const plannedMinutes = session.prescription.durationRangeMinutes
    ? (session.prescription.durationRangeMinutes[0] + session.prescription.durationRangeMinutes[1]) / 2
    : session.prescription.durationMinutes;
  const actualMinutes = (summary.movingSeconds || summary.durationSeconds) / 60;
  const durationRatio = plannedMinutes ? actualMinutes / plannedMinutes : null;
  let confidence = 74;

  if (durationRatio !== null) {
    if (durationRatio >= 0.8 && durationRatio <= 1.25) confidence += 14;
    else if (durationRatio >= 0.65 && durationRatio <= 1.4) confidence += 8;
  }

  const heartRateCoverage = summary.durationSeconds > 0
    ? summary.analysis.recordedHeartRateSeconds / summary.durationSeconds
    : 0;
  if (plannedKind === "easy" || plannedKind === "long") {
    if (
      heartRateCoverage >= 0.6
      && (summary.analysis.easyHeartRatePercent ?? 0) >= 60
      && (summary.analysis.aboveEasyHeartRatePercent ?? 100) <= 20
    ) confidence += 14;
  } else if (plannedKind === "quality") {
    if (
      heartRateCoverage >= 0.6
      && (summary.analysis.aboveEasyHeartRatePercent ?? 0) >= 20
    ) confidence += 12;
  } else if (plannedKind === "hyrox") {
    confidence += durationRatio !== null && durationRatio >= 0.65 && durationRatio <= 1.4 ? 14 : 6;
  } else if (plannedKind === "race") {
    confidence += 10;
  }

  return Math.min(98, confidence);
}

function attachActivityInsights(
  uploads: readonly ActivityRecord[],
  sessions: readonly Session[],
  metrics: AthleteMetrics,
): ActivityRecord[] {
  return uploads.map((activity) => {
    if (activity.status !== "ready" || !activity.summary || isDuplicateActivity(activity)) {
      return activity;
    }
    if (!activityUsesCurrentThresholds(activity, metrics)) {
      return {
        ...activity,
        feedback: null,
        suggestedSessionId: null,
        matchConfidence: null,
      };
    }

    const candidates = activity.linkedSessionId || activity.autoMatchDismissedAt
      ? []
      : sessions.filter((session) => isSessionCompatibleWithActivity(session, activity));
    const suggestion = candidates.length === 1 ? candidates[0] : null;
    const matchConfidence = activity.linkedSessionId
      ? activity.matchConfidence
      : suggestion
        ? getActivityMatchConfidence(suggestion, activity)
        : null;
    const effectiveSessionId = activity.linkedSessionId
      ?? (typeof matchConfidence === "number" && matchConfidence >= 95
        ? suggestion?.id ?? null
        : null);
    const matchedSession = sessions.find((session) => session.id === effectiveSessionId);
    const feedbackKind = matchedSession?.adaptation?.decision === "deintensify"
      ? "easy"
      : matchedSession?.kind ?? sessionKindFromId(effectiveSessionId);
    const feedback = getActivityFeedback(activity.summary, feedbackKind);

    return {
      ...activity,
      feedback,
      suggestedSessionId: suggestion?.id ?? null,
      matchConfidence,
    };
  });
}

const ACTIVITY_MATCHING_HISTORY_DAYS = 42;

type ActivitySessionWindowOptions = {
  today: IsoDate;
  hyroxDay: HyroxDay;
  easyHrLow: number;
  easyHrHigh: number;
};

/**
 * Activity matching needs the plan that existed on the activity date, not
 * only the seven cards currently visible in the plan view. Include the
 * current week so proposal matching can use the same deterministic builder.
 */
export function buildActivitySessionWindow({
  today,
  hyroxDay,
  easyHrLow,
  easyHrHigh,
}: ActivitySessionWindowOptions): AdaptiveSession[] {
  const historyStart = addIsoDateDays(today, -ACTIVITY_MATCHING_HISTORY_DAYS);
  const firstWeekStart = startOfIsoWeek(historyStart);
  const currentWeekStart = startOfIsoWeek(today);
  const sessions: AdaptiveSession[] = [];

  for (
    let weekStart = firstWeekStart;
    weekStart <= currentWeekStart;
    weekStart = addIsoDateDays(weekStart, 7)
  ) {
    sessions.push(...buildWeekSessions({
      weekStart,
      hyroxDay,
      easyHrLow,
      easyHrHigh,
    }));
  }

  return sessions.filter((session) => session.plannedFor >= historyStart);
}

/**
 * Accepted adaptations belong only to the live week. Replace every current
 * calendar slot (rather than merging by workout kind) so matching and manual
 * selection never show a stale base prescription beside an adapted one.
 */
export function replaceCurrentWeekActivitySessions(
  activityWindow: readonly AdaptiveSession[],
  currentSessions: readonly AdaptiveSession[],
): AdaptiveSession[] {
  const currentDates = new Set(currentSessions.map((session) => session.plannedFor));
  return [
    ...activityWindow.filter((session) => !currentDates.has(session.plannedFor)),
    ...currentSessions,
  ].sort((left, right) => left.plannedFor.localeCompare(right.plannedFor));
}

type ActivityActuals = {
  minutes: string;
  distanceKm: string;
};

function getActivityActualsBySession(activities: readonly ActivityRecord[]) {
  const totals = new Map<string, { seconds: number; distanceMeters: number }>();

  activities.forEach((activity) => {
    if (
      activity.status !== "ready"
      || !activity.summary
      || !activity.linkedSessionId
      || isDuplicateActivity(activity)
    ) {
      return;
    }
    const current = totals.get(activity.linkedSessionId) ?? { seconds: 0, distanceMeters: 0 };
    current.seconds += activity.summary.movingSeconds ?? activity.summary.durationSeconds;
    current.distanceMeters += activity.summary.distanceMeters;
    totals.set(activity.linkedSessionId, current);
  });

  return new Map(
    [...totals].map(([sessionId, total]) => [
      sessionId,
      {
        minutes: String(Math.max(1, Math.round(total.seconds / 60))),
        distanceKm: (total.distanceMeters / 1000).toFixed(2),
      },
    ]),
  );
}

function getLocalCoachFeedback(
  checkIns: Record<string, CheckIn>,
  preference: CoachPreferenceModel,
  morningReadiness: DailyReadiness | null,
  activities: readonly ActivityRecord[],
  today: IsoDate,
) {
  const ordered = Object.values(checkIns)
    .filter((checkIn) => checkIn.workoutKind !== "rest")
    .filter((checkIn) => {
      const age = differenceInIsoDateDays(checkIn.plannedFor, today);
      return age >= 0 && age <= 14;
    })
    .sort((left, right) => {
      const leftTime = left.completedAt || `${left.plannedFor}T00:00:00.000Z`;
      const rightTime = right.completedAt || `${right.plannedFor}T00:00:00.000Z`;
      return leftTime.localeCompare(rightTime);
    });
  const latest = ordered[ordered.length - 1];
  const analyzedActivities = activities
    .filter((activity) => activity.status === "ready" && activity.summary && !isDuplicateActivity(activity))
    .sort((left, right) => left.summary!.startTime.localeCompare(right.summary!.startTime));
  const latestActivity = analyzedActivities.at(-1);
  const latestActivityFeedback = latestActivity?.feedback
    ?? (latestActivity?.summary
      ? getActivityFeedback(
        latestActivity.summary,
        sessionKindFromId(effectiveActivitySessionId(latestActivity)),
      )
      : null);
  const recommendationId = latest?.completedAt
    ? `coach:${latest.sessionId}:${latest.completedAt}`
    : latest
      ? `coach:${latest.sessionId}:draft`
      : "coach:initial:v1";
  const learnedConfidence = Math.min(18, preference.feedbackCount * 3);
  const dataConfidence = Math.min(18, ordered.length * 5 + analyzedActivities.length * 2);
  const preferenceNote = preference.feedbackCount
      ? `${preference.feedbackCount} feedback · ${preference.label}`
      : "ยังไม่มี preference feedback";
  const morningSuggestion = morningReadiness ? getReadinessSuggestion(morningReadiness) : null;
  const sleep = Number(latest?.sleep || 0);
  const subjectivePaceSamples = ordered
    .filter((entry) => entry.workoutKind === "easy" || entry.workoutKind === "long")
    .map((entry) => {
      const minutes = Number(entry.actualMinutes || 0);
      const distance = Number(entry.distanceKm || 0);
      return minutes > 0 && distance > 0 && entry.rpe <= 5 && !entry.pain ? (minutes * 60) / distance : null;
    })
    .filter((pace): pace is number => pace !== null && Number.isFinite(pace));
  const objectivePaceSamples = analyzedActivities
    .filter((activity) => {
      const kind = sessionKindFromId(effectiveActivitySessionId(activity));
      return (kind === "easy" || kind === "long")
        && activity.feedback?.level === "on_target";
    })
    .map((activity) => activity.summary?.averagePaceSecondsPerKm ?? null)
    .filter((pace): pace is number => pace !== null && Number.isFinite(pace) && pace > 0);
  const paceSamples = [...subjectivePaceSamples, ...objectivePaceSamples];
  const sortedPaces = [...paceSamples].sort((a, b) => a - b);
  const observedPace = sortedPaces.length ? sortedPaces[Math.floor(sortedPaces.length / 2)] : null;
  const pace = observedPace
    ? `Easy pace ที่สังเกตได้ ${formatPace(observedPace)}/กม. (${paceSamples.length} samples)`
    : "ใส่เวลาและระยะเพื่อเรียนรู้เพซจริง";

  if (latest?.pain) {
    return {
      recommendationId,
      title: "พักการเพิ่มโหลด",
      body: `มี pain flag${latest.note ? `: ${latest.note}` : ""} ระบบจะไม่เสนอเพิ่มระยะหรือความเร็วจนกว่าอาการจะหาย`,
      action: "เปลี่ยน session ถัดไปเป็นพักหรือเดินเบา",
      pace,
      confidence: 96,
      preferenceNote: "Safety rule ล็อกอยู่ · feedback ไม่สามารถเพิ่มโหลดได้",
      safetyLock: true,
    };
  }

  if (morningReadiness && morningSuggestion?.level === "hold") {
    return morningCoachFeedback(morningReadiness, preferenceNote);
  }

  if (latest && (latest.rpe >= 7 || latest.soreness >= 3 || (sleep > 0 && sleep < 6))) {
    const reduction = Math.round(clamp(20 - preference.intensityBias * 40, 15, 25));
    return {
      recommendationId,
      title: "ลดโหลดครั้งถัดไป",
      body: "RPE, ความล้า หรือการนอนอยู่ในระดับที่ไม่ควรเพิ่มงาน แม้หัวใจอาจยังรู้สึกไหว",
      action: `ลดเวลาวิ่ง ${reduction}% และคง Easy effort`,
      pace,
      confidence: Math.min(92, 68 + dataConfidence + learnedConfidence),
      preferenceNote,
      safetyLock: false,
    };
  }

  if (morningReadiness && morningSuggestion?.level !== "go") {
    return morningCoachFeedback(morningReadiness, preferenceNote);
  }

  const latestSubjectiveTime = latest
    ? Date.parse(latest.completedAt || `${latest.plannedFor}T23:59:59+07:00`)
    : Number.NEGATIVE_INFINITY;
  const latestObjectiveTime = latestActivity?.summary
    ? Date.parse(latestActivity.summary.startTime)
    : Number.NEGATIVE_INFINITY;
  const latestActivityAgeMs = Date.now() - latestObjectiveTime;
  const latestActivityIsFresh = latestActivityAgeMs >= -12 * 60 * 60 * 1000
    && latestActivityAgeMs <= 4 * 24 * 60 * 60 * 1000;
  const latestActivityMatchesCheckIn = Boolean(
    latest && latestActivity?.linkedSessionId === latest.sessionId,
  );
  if (
    latestActivity
    && latestActivityFeedback
    && latestActivityIsFresh
    && (latestObjectiveTime >= latestSubjectiveTime || latestActivityMatchesCheckIn)
  ) {
    return {
      recommendationId: `activity:${latestActivity.id}:${latestActivity.processedAt ?? latestActivity.summary!.startTime}`,
      title: latestActivityFeedback.title,
      body: latestActivityFeedback.body,
      action: latestActivityFeedback.action,
      pace,
      confidence: latestActivityFeedback.confidence,
      preferenceNote: `Activity analysis · ${latestActivityFeedback.label} · ${preferenceNote}`,
      safetyLock: false,
    };
  }

  if (ordered.length === 0) {
    if (analyzedActivities.length > 0) {
      return {
        recommendationId: `coach:objective-baseline:${latestActivity?.id ?? analyzedActivities.length}`,
        title: "มี Objective baseline แล้ว",
        body: `อ่านกิจกรรมสำเร็จ ${analyzedActivities.length} ครั้ง ระบบใช้ pace, HR และ load ได้แล้ว แต่ยังต้องมี RPE/pain เพื่อรู้ว่าร่างกายรับงานอย่างไร`,
        action: "กรอก post-session check-in หลังการซ้อมครั้งถัดไป",
        pace,
        confidence: Math.min(78, 54 + dataConfidence + learnedConfidence),
        preferenceNote: `Activity data ${analyzedActivities.length} ครั้ง · ${preferenceNote}`,
        safetyLock: false,
      };
    }
    return {
      recommendationId,
      title: "รอ baseline ครั้งแรก",
      body: "หลังวิ่งให้ใส่เวลา ระยะ RPE การนอน และอาการล้า ระบบจะเริ่มปรับงานครั้งถัดไปโดยไม่ต้องใช้ API",
      action: "เป้าหมายแรก: Easy run 30 นาที",
      pace,
      confidence: 42 + learnedConfidence,
      preferenceNote,
      safetyLock: false,
    };
  }

  if (ordered.length < 3) {
    return {
      recommendationId,
      title: "เก็บ baseline ต่อ",
      body: `ได้รับข้อมูลแล้ว ${ordered.length}/3 ครั้ง ยังเร็วเกินไปที่จะขยับเพซหรือ volume จาก session เดียว`,
      action: "ทำ session ถัดไปตามแผนเดิม",
      pace,
      confidence: Math.min(78, 46 + dataConfidence + learnedConfidence),
      preferenceNote,
      safetyLock: false,
    };
  }

  const progressionAction = preference.intensityBias > 0.04
    ? "เพิ่มเวลา Easy ครั้งถัดไป 5 นาที โดยไม่เพิ่ม effort"
    : "คงเวลาและ effort เดิมอีกหนึ่งสัปดาห์";
  return {
    recommendationId,
    title: "ตอบสนองได้ดี",
    body: "สาม session ล่าสุดไม่พบสัญญาณที่ต้องลดโหลด แต่ระบบยังเน้นความต่อเนื่องก่อนเพิ่มความเร็ว",
    action: progressionAction,
    pace,
    confidence: Math.min(92, 60 + dataConfidence + learnedConfidence),
    preferenceNote,
    safetyLock: false,
  };
}

function App() {
  const [view, setView] = useState<View>(() => appViewFromHref(window.location.href));
  const autoLinkAttemptedRef = useRef(new Set<string>());
  const stravaCallbackHandledRef = useRef(false);
  const today = useBangkokToday();
  const currentWeekStart = startOfIsoWeek(today);
  const calendarNow = useMemo(() => bangkokNoon(today), [today]);
  const cloud = useTrainingCloud(defaultMetrics, currentWeekStart);
  const { checkIns, uploads, hyroxDay, metrics, coachRatings } = cloud;
  const todayReadiness = cloud.readinessHistory.find(
    (entry) => entry.readinessDate === today,
  ) || null;
  const targets = useMemo(() => getTrainingTargets(metrics), [metrics]);
  const baseSessions = useMemo(() => buildWeekSessions({
    weekStart: currentWeekStart,
    hyroxDay,
    easyHrLow: targets.easyHrLow,
    easyHrHigh: targets.easyHrHigh,
  }), [currentWeekStart, hyroxDay, targets.easyHrHigh, targets.easyHrLow]);
  const baseActivitySessions = useMemo(() => buildActivitySessionWindow({
    today,
    hyroxDay,
    easyHrLow: targets.easyHrLow,
    easyHrHigh: targets.easyHrHigh,
  }), [hyroxDay, targets.easyHrHigh, targets.easyHrLow, today]);
  const proposalActivities = useMemo(
    () => attachActivityInsights(uploads as ActivityRecord[], baseActivitySessions, metrics),
    [baseActivitySessions, metrics, uploads],
  );
  const adaptiveProposal = useMemo(() => buildAdaptivePlanProposal({
    sessions: baseSessions,
    activities: proposalActivities,
    checkIns,
    readinessHistory: cloud.readinessHistory,
    metrics,
    today,
    lockedSessionIds: cloud.lockedSessionIds,
  }), [
    baseSessions,
    checkIns,
    cloud.lockedSessionIds,
    cloud.readinessHistory,
    metrics,
    proposalActivities,
    today,
  ]);
  const adaptiveDecision = useMemo(
    () => cloud.adaptivePlans.find(
      (plan) => plan.proposal.recommendationKey === adaptiveProposal.recommendationKey,
    ) ?? null,
    [adaptiveProposal.recommendationKey, cloud.adaptivePlans],
  );
  const latestPlanMutation = useMemo(
    () => [...cloud.adaptivePlans]
      .filter((plan) => plan.status === "accepted" || plan.status === "reverted")
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0] ?? null,
    [cloud.adaptivePlans],
  );
  const activeAcceptedPlan = latestPlanMutation?.status === "accepted"
    && latestPlanMutation.proposal.weekStart === currentWeekStart
    && latestPlanMutation.proposal.baseFingerprint === adaptiveProposal.baseFingerprint
    && latestPlanMutation.proposal.changes.some((change) => change.plannedFor >= today)
    ? latestPlanMutation
    : null;
  const activeMatchesCurrentProposal = activeAcceptedPlan?.proposal.recommendationKey
    === adaptiveProposal.recommendationKey;
  const retainAcceptedRevision = Boolean(
    activeAcceptedPlan
    && (
      activeMatchesCurrentProposal
      || !adaptiveProposal.actionable
      || (
        adaptiveDecision?.status === "dismissed"
        && !adaptiveProposal.safetyLocked
      )
    )
    && adaptiveDecision?.status !== "reverted",
  );
  const acceptedProposal = retainAcceptedRevision ? activeAcceptedPlan?.proposal ?? null : null;
  const showActiveRevision = Boolean(
    acceptedProposal
    && activeAcceptedPlan
    && (
      !adaptiveProposal.actionable
      || adaptiveDecision?.status === "dismissed"
    ),
  );
  const reviewProposal = showActiveRevision ? activeAcceptedPlan!.proposal : adaptiveProposal;
  const reviewDecision = showActiveRevision ? activeAcceptedPlan : adaptiveDecision;
  const sessions = useMemo(
    () => applyAdaptivePlan(baseSessions, acceptedProposal),
    [acceptedProposal, baseSessions],
  );
  const activityMatchingSessions = useMemo(
    () => replaceCurrentWeekActivitySessions(baseActivitySessions, sessions),
    [baseActivitySessions, sessions],
  );
  const activities = useMemo(
    () => attachActivityInsights(uploads as ActivityRecord[], activityMatchingSessions, metrics),
    [activityMatchingSessions, metrics, uploads],
  );
  const stravaAnalysisStats = useMemo<StravaAnalysisStats>(() => {
    const analyzed = activities.filter(
      (activity) =>
        activity.source === "strava"
        && activity.status === "ready"
        && Boolean(activity.summary)
        && !isDuplicateActivity(activity),
    );
    const runs = analyzed.filter((activity) =>
      activity.summary?.sport.toLowerCase().includes("run"));
    const latestActivityDate = analyzed
      .map((activity) => activity.summary?.activityDate ?? "")
      .filter(isIsoDate)
      .sort()
      .at(-1) ?? null;

    return {
      analyzed: analyzed.length,
      runs: runs.length,
      workouts: analyzed.length - runs.length,
      withHeartRate: analyzed.filter(
        (activity) => (activity.summary?.analysis.recordedHeartRateSeconds ?? 0) > 0,
      ).length,
      withPower: analyzed.filter(
        (activity) => (activity.summary?.analysis.recordedPowerSeconds ?? 0) > 0,
      ).length,
      runDistanceKm: runs.reduce(
        (sum, activity) => sum + (activity.summary?.distanceMeters ?? 0),
        0,
      ) / 1_000,
      latestActivityDate,
    };
  }, [activities]);
  const decisionActivities = useMemo(
    () => activities.filter(
      (activity) =>
        !cloud.processingActivityIds.includes(activity.id)
        && activityUsesCurrentThresholds(activity, metrics),
    ),
    [activities, cloud.processingActivityIds, metrics],
  );
  const activityPlannedSessions = useMemo<ActivityPlannedSession[]>(
    () => activityMatchingSessions.map(({ id, plannedFor, title, kind, detail }) => ({
      id,
      plannedFor,
      title,
      kind,
      detail,
    })),
    [activityMatchingSessions],
  );
  const activityActualsBySession = useMemo(
    () => getActivityActualsBySession(activities),
    [activities],
  );
  const completedSessionIds = useMemo(() => {
    const completed = new Set<string>(Object.keys(checkIns));
    activities.forEach((activity) => {
      if (
        activity.status === "ready"
        && activity.summary
        && activity.linkedSessionId
        && !isDuplicateActivity(activity)
      ) {
        completed.add(activity.linkedSessionId);
      }
    });
    return completed;
  }, [activities, checkIns]);
  const todaySession = useMemo(() => getTodaySession(sessions, calendarNow), [calendarNow, sessions]);
  const currentPhase = useMemo(
    () => getTrainingPhases(calendarNow).find((phase) => phase.status === "active") ?? null,
    [calendarNow],
  );
  const phaseWeekLabel = getPhaseWeekLabel(today, currentPhase);

  useEffect(() => {
    const stravaResult = stravaCallbackFromHref(window.location.href);
    if (
      !stravaResult
      || stravaCallbackHandledRef.current
      || !cloud.authReady
      || !cloud.dataReady
      || !cloud.stravaStatusReady
      || !cloud.session
    ) {
      return;
    }

    stravaCallbackHandledRef.current = true;
    window.history.replaceState(
      {},
      "",
      hrefWithoutStravaCallback(window.location.href),
    );

    if (stravaResult === "connected") {
      toast.success("เชื่อม Strava แล้ว กำลังนำเข้ากิจกรรมล่าสุด");
      void cloud.syncStrava()
        .then((result: StravaSyncResult) => {
          const analyzed = result.imported + result.updated;
          toast.success(
            analyzed > 0
              ? `นำเข้าและวิเคราะห์กิจกรรมแล้ว ${analyzed} รายการ`
              : "ข้อมูล Strava เป็นเวอร์ชันล่าสุดแล้ว",
          );
        })
        .catch(reportSaveError);
    } else if (stravaResult === "denied") {
      toast.error("ยังไม่ได้อนุญาตให้แอปอ่านกิจกรรมจาก Strava");
    } else {
      toast.error("เชื่อม Strava ไม่สำเร็จ กรุณาลองใหม่");
    }
  }, [
    cloud.authReady,
    cloud.dataReady,
    cloud.session,
    cloud.stravaStatusReady,
    cloud.syncStrava,
  ]);

  const completedRuns = useMemo(
    () => sessions
      .filter((session) => ["easy", "long", "quality", "race"].includes(session.kind))
      .filter(
        (session) =>
          session.prescription.execution === "scheduled"
          || (session.kind === "long" && session.prescription.execution === "optional"),
      )
      .filter((session) => completedSessionIds.has(session.id))
      .length,
    [completedSessionIds, sessions],
  );
  const weeklyRunGoal = useMemo(
    () => sessions.filter(
      (session) =>
        ["easy", "long", "quality", "race"].includes(session.kind)
        && (
          session.prescription.execution === "scheduled"
          || (session.kind === "long" && session.prescription.execution === "optional")
        ),
    ).length,
    [sessions],
  );

  useEffect(() => {
    if (!cloud.session || !cloud.dataReady) return;
    const eligible = decisionActivities.filter((activity) =>
      activity.status === "ready"
      && Boolean(activity.summary)
      && !activity.linkedSessionId
      && !activity.autoMatchDismissedAt
      && !isDuplicateActivity(activity)
      && Boolean(activity.suggestedSessionId)
      && (activity.matchConfidence ?? 0) >= 95
      && !autoLinkAttemptedRef.current.has(activity.id));

    eligible.forEach((activity) => {
      const sessionId = activity.suggestedSessionId;
      if (!sessionId) return;
      autoLinkAttemptedRef.current.add(activity.id);
      void cloud.linkActivityToSession(activity.id, sessionId, {
        source: "auto",
        confidence: activity.matchConfidence,
        reason: "วันที่ ชนิดกิจกรรม เวลา และ effort ตรงกับ prescription เดียวในตาราง",
      }).catch((error) => {
        reportSaveError(error);
      });
    });
  }, [cloud.dataReady, cloud.linkActivityToSession, cloud.session, decisionActivities]);

  function handleNavigate(nextView: View) {
    setView(nextView);
    window.history.replaceState(
      {},
      "",
      hrefForAppView(window.location.href, nextView),
    );
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
  }

  function reportSaveError(error: unknown) {
    toast.error(error instanceof Error ? error.message : "บันทึกขึ้น cloud ไม่สำเร็จ");
  }

  async function handleAdaptiveDecision(proposal: AdaptivePlanProposal, status: AdaptivePlanStatus) {
    try {
      await cloud.saveAdaptivePlanDecision(proposal, status);
      if (status === "accepted") toast.success("ใช้แผนที่ปรับแล้ว");
      if (status === "dismissed") toast.success("คงแผนเดิมสำหรับข้อเสนอนี้");
      if (status === "reverted") toast.success("ย้อนกลับเป็นแผนเดิมแล้ว");
    } catch (error) {
      reportSaveError(error);
      throw error;
    }
  }

  if (!cloud.authReady || (cloud.configured && cloud.session && !cloud.dataReady)) {
    return <LoadingScreen label={cloud.session ? "กำลังโหลดข้อมูลการซ้อม" : "กำลังตรวจบัญชีผู้ใช้"} />;
  }

  if (cloud.configured && !cloud.session) {
    return <AuthScreen onSignIn={cloud.signInWithEmail} />;
  }

  return (
    <div className="min-h-dvh bg-paper text-ink lg:grid lg:grid-cols-[17rem_minmax(0,1fr)]">
      <Sidebar currentView={view} today={today} onNavigate={handleNavigate} />

      <main className="min-w-0 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-10">
        <header className="flex items-center justify-between border-b border-ink/15 px-5 py-4 sm:px-8 lg:px-10">
          <div>
            <p className="font-display text-xs font-semibold uppercase text-ink/50">Road to Bangsaen21</p>
            <h1 className="font-display text-xl font-semibold text-balance sm:text-2xl">
              {view === "today" && "กลับมาวิ่งอย่างฉลาด"}
              {view === "readiness" && "Morning Readiness"}
              {view === "plan" && "แผนฝึก 22 สัปดาห์"}
              {view === "upload" && "กิจกรรม"}
              {view === "profile" && "ข้อมูลนักวิ่ง"}
            </h1>
          </div>
          <div className="hidden items-center gap-3 sm:flex">
            <div className="text-right">
              <p className="text-sm font-medium">อ๊อฟ</p>
              <p className="max-w-48 truncate text-xs text-ink/55">{cloud.session?.user.email || "Preview mode"}</p>
            </div>
            <div className="grid size-11 place-items-center rounded-full bg-ink font-display font-semibold text-sheet">OF</div>
            {cloud.session && (
              <button
                type="button"
                onClick={() => void cloud.signOut().catch(reportSaveError)}
                className="grid size-11 place-items-center border border-ink/20 outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral"
                aria-label="ออกจากระบบ"
              >
                <LogOut aria-hidden="true" className="size-5" />
              </button>
            )}
          </div>
        </header>

        <CloudStatusBar configured={cloud.configured} state={cloud.syncState} error={cloud.cloudError} />

        {view === "today" && <TodayView today={today} todaySession={todaySession} phaseWeekLabel={phaseWeekLabel} sessions={sessions} targets={targets} hyroxDay={hyroxDay} setHyroxDay={(day) => void cloud.saveHyroxDay(day).catch(reportSaveError)} completedRuns={completedRuns} weeklyRunGoal={weeklyRunGoal} completedSessionIds={completedSessionIds} activityActualsBySession={activityActualsBySession} activities={decisionActivities} checkIns={checkIns} onSaveCheckIn={(sessionId, value) => cloud.saveCheckIn(sessionId, value)} coachRatings={coachRatings} onSaveCoachRating={cloud.saveCoachRating} morningReadiness={todayReadiness} adaptiveProposal={reviewProposal} adaptiveDecision={reviewDecision} onNavigate={handleNavigate} />}
        {view === "readiness" && <MorningReadinessView cloudEnabled={cloud.configured} latest={cloud.readinessHistory[0] || null} history={cloud.readinessHistory} loading={cloud.syncState === "loading"} onUpload={cloud.uploadReadinessScreenshot} onCreateManualDraft={emptyReadinessDraft} onConfirm={cloud.confirmReadiness} />}
        {view === "plan" && <PlanView today={today} sessions={sessions} targets={targets} hyroxDay={hyroxDay} setHyroxDay={(day) => void cloud.saveHyroxDay(day).catch(reportSaveError)} checkIns={checkIns} completedSessionIds={completedSessionIds} activityActualsBySession={activityActualsBySession} onSaveCheckIn={(sessionId, value) => cloud.saveCheckIn(sessionId, value)} morningReadiness={todayReadiness} adaptiveProposal={reviewProposal} adaptiveDecision={reviewDecision} lockedSessionIds={new Set(cloud.lockedSessionIds)} onAdaptiveDecision={(status) => handleAdaptiveDecision(reviewProposal, status)} onToggleSessionLock={(sessionId, locked) => void cloud.setSessionLocked(sessionId, locked).catch(reportSaveError)} />}
        {view === "upload" && <ActivityCenter activities={activities} plannedSessions={activityPlannedSessions} processingIds={cloud.processingActivityIds} loading={cloud.syncState === "loading"} error={cloud.cloudError} cloudEnabled={cloud.configured} adaptiveProposal={adaptiveProposal} onOpenPlan={() => handleNavigate("plan")} onUpload={cloud.uploadActivityFiles} onProcess={cloud.processActivity} onLinkSession={cloud.linkActivityToSession} onRetry={cloud.retryActivity} />}
        {view === "profile" && <ProfileView today={today} metrics={metrics} onSaveThreshold={cloud.saveThreshold} onSaveBenchmark={cloud.saveBenchmark} targets={targets} stravaConnection={cloud.stravaConnection} stravaAnalysisStats={stravaAnalysisStats} stravaOperation={cloud.stravaOperation} stravaError={cloud.stravaError} onConnectStrava={cloud.connectStrava} onSyncStrava={cloud.syncStrava} onDisconnectStrava={cloud.disconnectStrava} onOpenActivities={() => handleNavigate("upload")} onSignOut={cloud.session ? () => void cloud.signOut().catch(reportSaveError) : undefined} />}
      </main>

      <MobileNav currentView={view} onNavigate={handleNavigate} />
    </div>
  );
}

function LoadingScreen({ label }: { label: string }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-paper p-6 text-ink">
      <div className="border border-ink bg-sheet p-8 text-center shadow-sm">
        <LoaderCircle aria-hidden="true" className="mx-auto size-8 text-coral" />
        <h1 className="mt-5 font-display text-2xl font-semibold text-balance">{label}</h1>
        <p className="mt-2 text-sm text-pretty text-ink/55">กำลังเชื่อมข้อมูลจาก Supabase</p>
      </div>
    </main>
  );
}

function AuthScreen({ onSignIn }: { onSignIn: (email: string) => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await onSignIn(email.trim());
      setSent(true);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "ส่งลิงก์เข้าสู่ระบบไม่สำเร็จ");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="grid min-h-dvh bg-paper text-ink lg:grid-cols-[minmax(0,1.1fr)_minmax(22rem,0.9fr)]">
      <section className="paper-grid order-2 flex flex-col justify-between border-t border-ink p-5 sm:p-10 lg:order-none lg:min-h-dvh lg:border-r lg:border-t-0 lg:p-16">
        <div className="flex items-center gap-3">
          <div className="grid size-11 place-items-center bg-coral"><Footprints aria-hidden="true" className="size-5" /></div>
          <div><p className="font-display text-xl font-semibold">SUB/2</p><p className="text-xs text-ink/50">Personal run lab</p></div>
        </div>
        <div className="max-w-3xl py-8 sm:py-12 lg:py-16">
          <p className="font-display text-xs font-semibold uppercase text-coral">Road to Bangsaen21</p>
          <h1 className="mt-5 font-display text-4xl font-semibold text-balance sm:text-6xl lg:text-7xl">ข้อมูลการซ้อมอยู่กับคุณทุกอุปกรณ์</h1>
          <p className="mt-6 max-w-xl text-base leading-7 text-pretty text-ink/60">เข้าสู่ระบบด้วยลิงก์ทางอีเมล เพื่อบันทึก Threshold, check-in และไฟล์กิจกรรมลงพื้นที่ส่วนตัวบน Supabase</p>
        </div>
        <p className="text-sm text-ink/45">Vercel · Supabase Auth · Private Storage</p>
      </section>
      <section className="order-1 grid min-h-dvh place-items-center bg-ink p-6 text-sheet sm:p-10 lg:order-none lg:min-h-0 lg:p-12">
        <div className="w-full max-w-md">
          <Database aria-hidden="true" className="size-8 text-coral" />
          <h2 className="mt-6 font-display text-3xl font-semibold text-balance">เข้าสู่ Run Lab</h2>
          <p className="mt-3 text-sm leading-6 text-pretty text-sheet/60">ไม่ต้องตั้งรหัสผ่าน ระบบจะส่ง Magic Link ที่ใช้ได้ครั้งเดียวไปยังอีเมล</p>
          {sent ? (
            <div className="mt-8 border border-coral bg-coral p-5 text-ink" role="status">
              <p className="font-display font-semibold">ส่งลิงก์แล้ว</p>
              <p className="mt-1 break-words text-sm text-pretty">เปิดอีเมลของ {email} แล้วกดลิงก์เพื่อกลับมาที่แอป</p>
              <button type="button" onClick={() => setSent(false)} className="mt-4 min-h-11 text-sm font-semibold underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ink">ใช้อีเมลอื่น</button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-8 grid gap-4">
              <label className="grid gap-2 text-sm font-medium">อีเมล<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} aria-invalid={Boolean(error)} aria-describedby={error ? "auth-email-error" : undefined} className="min-h-12 border border-sheet/25 bg-transparent px-3 text-base outline-none focus:border-sheet focus:ring-2 focus:ring-coral" placeholder="you@example.com" /></label>
              {error && <p id="auth-email-error" role="alert" className="break-words border-l-4 border-coral bg-sheet/10 px-4 py-3 text-sm text-sheet">{error}</p>}
              <button type="submit" disabled={submitting} className="min-h-12 bg-coral px-5 font-display text-sm font-semibold text-ink outline-none hover:bg-coral/90 focus-visible:ring-2 focus-visible:ring-sheet disabled:cursor-not-allowed disabled:opacity-60">{submitting ? "กำลังส่ง…" : "ส่ง Magic Link"}</button>
            </form>
          )}
        </div>
      </section>
    </main>
  );
}

function CloudStatusBar({ configured, state, error }: { configured: boolean; state: "preview" | "loading" | "synced" | "saving" | "error"; error: string }) {
  const isError = state === "error";
  const label = !configured
    ? "Preview mode · เพิ่ม Supabase environment variables เพื่อเปิด cloud sync"
    : state === "saving"
      ? "กำลังบันทึกขึ้น Supabase"
      : isError
        ? `Cloud sync มีปัญหา · ${error}`
        : "ข้อมูลล่าสุดอยู่บน Supabase แล้ว";
  const Icon = !configured || isError ? CloudOff : Cloud;
  return (
    <div className={cn("flex min-h-10 items-center gap-2 border-b px-5 py-2 text-xs sm:px-8 lg:px-10", isError ? "border-coral bg-coral/10 text-ink" : "border-ink/10 bg-sheet text-ink/55")} role={isError ? "alert" : "status"}>
      <Icon aria-hidden="true" className={cn("size-4 shrink-0", configured && !isError && "text-moss")} />
      <span className="min-w-0 break-words">{label}</span>
    </div>
  );
}

function Sidebar({ currentView, today, onNavigate }: { currentView: View; today: IsoDate; onNavigate: (view: View) => void }) {
  const races = getRaceCountdowns(bangkokNoon(today));
  const goalRace = races.find((race) => race.role === "Race A") ?? races.at(-1);
  const phases = getTrainingPhases(bangkokNoon(today));
  const planStart = phases[0]?.startDate ?? today;
  const totalPlanDays = goalRace ? Math.max(1, differenceInIsoDateDays(planStart, goalRace.date)) : 1;
  const daysUntilRace = goalRace ? Math.max(0, goalRace.daysUntil) : 0;
  const planProgress = Math.max(0, Math.min(100, ((totalPlanDays - daysUntilRace) / totalPlanDays) * 100));
  return (
    <aside className="hidden min-h-dvh flex-col bg-ink px-5 py-6 text-sheet lg:flex">
      <div className="flex items-center gap-3 border-b border-sheet/15 pb-6">
        <div className="grid size-10 place-items-center border border-coral bg-coral text-ink">
          <Footprints aria-hidden="true" className="size-5" />
        </div>
        <div>
          <p className="font-display text-lg font-semibold">SUB/2</p>
          <p className="text-xs text-sheet/55">Personal run lab</p>
        </div>
      </div>

      <nav className="mt-8 grid gap-2" aria-label="เมนูหลัก">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = item.id === currentView;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-11 items-center gap-3 px-3 text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-coral",
                active ? "bg-sheet text-ink" : "text-sheet/65 hover:bg-sheet/10 hover:text-sheet",
              )}
            >
              <Icon aria-hidden="true" className="size-5" />
              {item.label}
            </button>
          );
        })}
      </nav>

      <div className="mt-auto border-t border-sheet/15 pt-6">
        <p className="font-display text-xs font-semibold uppercase text-coral">Race day</p>
        <p className="mt-2 font-display text-4xl font-semibold tabular-nums">{daysUntilRace}</p>
        <p className="text-sm text-sheet/55">วันถึง Bangsaen21</p>
        <div
          className="mt-5 h-1.5 bg-sheet/15"
          role="progressbar"
          aria-label="ความคืบหน้าสู่วันแข่ง"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(planProgress)}
        >
          <div className="h-full bg-coral" style={{ width: `${planProgress}%` }} />
        </div>
        <p className="mt-2 text-xs text-sheet/40">{goalRace ? formatThaiDate(goalRace.date) : "รอวันแข่ง"}</p>
      </div>
    </aside>
  );
}

function MobileNav({ currentView, onNavigate }: { currentView: View; onNavigate: (view: View) => void }) {
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 overflow-hidden border-t border-sheet/15 bg-ink text-sheet lg:hidden"
      style={{
        paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))",
        paddingLeft: "max(0.25rem, env(safe-area-inset-left))",
        paddingRight: "max(0.25rem, env(safe-area-inset-right))",
      }}
      aria-label="เมนูมือถือ"
    >
      {navItems.map((item) => {
        const Icon = item.icon;
        const active = item.id === currentView;
        return (
          <button
            type="button"
            key={item.id}
            onClick={() => onNavigate(item.id)}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative flex min-h-14 min-w-0 touch-manipulation flex-col items-center justify-center gap-1 overflow-hidden px-1 py-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral",
              active ? "bg-sheet/10 text-coral" : "text-sheet/55",
            )}
          >
            {active && <span aria-hidden="true" className="absolute inset-x-3 top-0 h-0.5 bg-coral" />}
            <Icon aria-hidden="true" className="size-5 shrink-0" />
            <span className="max-w-full truncate whitespace-nowrap">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

type TodayMetric = {
  label: string;
  value: string;
  unit: string;
  icon: typeof Activity;
};

function getTodayGuidance(session: Session | null, targets: TrainingTargets): {
  badge: string;
  title: string;
  body: string;
  metrics: TodayMetric[];
  rules: string[];
} {
  if (!session) {
    return {
      badge: "ยังไม่มีเซสชัน",
      title: "ตรวจตารางก่อนเริ่มซ้อม",
      body: "วันนี้อยู่นอกตารางที่สร้างไว้ จึงยังไม่ควรเดางานซ้อมจากวันอื่น",
      metrics: [
        { label: "สถานะ", value: "รอตาราง", unit: "ไม่เดางานเอง", icon: CalendarDays },
        { label: "ความหนัก", value: "—", unit: "RPE", icon: Gauge },
        { label: "หัวใจ", value: "—", unit: "bpm", icon: HeartPulse },
      ],
      rules: [
        "เปิดตารางเพื่อตรวจช่วงแผนและวันที่",
        "ไม่ใช้เซสชันของเมื่อวานแทนวันนี้",
        "หากมีอาการเจ็บให้พักและประเมินอาการก่อน",
      ],
    };
  }

  if (session.prescription.execution === "skip") {
    return {
      badge: "Safety hold",
      title: "พัก session นี้ก่อน",
      body: `${session.detail} ระบบพักงานตาม pain / illness signal ที่บันทึกไว้ ไม่ต้องชดเชยในวันเดียวกัน`,
      metrics: [
        { label: "การซ้อม", value: "พัก", unit: "ตาม safety gate", icon: ShieldCheck },
        { label: "งานหนัก", value: "0", unit: "ครั้งวันนี้", icon: Zap },
        { label: "เช็กอาการ", value: "ก่อน", unit: "กลับมาซ้อม", icon: HeartPulse },
      ],
      rules: [
        "ไม่เริ่ม HYROX, race หรือ run ตาม session เดิม",
        "ไม่ย้ายงานนี้ไปพรุ่งนี้โดยอัตโนมัติ",
        "บันทึกอาการซ้ำเมื่อสถานะเปลี่ยน",
        "อาการเจ็บเฉียบพลันหรือผิดปกติควรประเมินกับผู้เชี่ยวชาญ",
      ],
    };
  }

  if (session.adaptation?.decision === "deintensify") {
    return {
      badge: "Adapted · Easy only",
      title: `${session.title} ลดเป็น Easy`,
      body: `${session.detail} วันนี้ตัดเป้าความเร็วเดิมออกและคุม effort เพื่อเว้นระยะจากงานหนัก`,
      metrics: [
        { label: "หัวใจ", value: `${targets.easyHrLow}–${targets.easyHrHigh}`, unit: "bpm", icon: HeartPulse },
        { label: "กำลัง", value: `${targets.easyPowerLow}–${targets.easyPowerHigh}`, unit: "watt", icon: Zap },
        { label: "ความรู้สึก", value: "2–3", unit: "RPE", icon: Gauge },
      ],
      rules: [
        "ไม่ทำ rep, tempo หรือเร่งปิดงาน",
        "พูดเป็นประโยคยาวได้ตลอด",
        `HR เกิน ${targets.easyHrHigh + 2} ต่อเนื่อง ให้เดิน 1 นาที`,
        "จบตามเวลาที่ปรับแล้ว แม้รู้สึกว่ายังทำต่อได้",
      ],
    };
  }

  if (session.kind === "rest") {
    return {
      badge: "Recovery day",
      title: session.title,
      body: `${session.detail} วันพักเป็นส่วนหนึ่งของแผน ไม่ต้องชดเชยงานวิ่งจากวันอื่น`,
      metrics: [
        { label: "การซ้อม", value: "พัก", unit: "ตามแผน", icon: Clock3 },
        { label: "Mobility", value: "10", unit: "นาที (ถ้าสบาย)", icon: Activity },
        { label: "Pain check", value: "0", unit: "เป้าหมาย", icon: HeartPulse },
      ],
      rules: [
        "ไม่ย้ายงานหนักมาใส่วันพักโดยอัตโนมัติ",
        "ทำ mobility เบา ๆ ได้เมื่อไม่มีอาการเจ็บ",
        "เดินสบายได้ แต่ไม่ต้องไล่ระยะหรือแคลอรี",
        "ถ้ามี pain หรือ illness ให้บันทึก Morning Readiness",
      ],
    };
  }

  if (session.kind === "hyrox") {
    return {
      badge: "HYROX today",
      title: session.title,
      body: `${session.detail} วันนี้นับเป็น hard stimulus หลัก จึงไม่เติมงานวิ่งเร็วซ้ำ`,
      metrics: [
        { label: "คลาส", value: "60", unit: "นาที", icon: Dumbbell },
        { label: "ความรู้สึก", value: "7–8", unit: "RPE", icon: Gauge },
        { label: "งานหนัก", value: "1", unit: "ครั้งสัปดาห์นี้", icon: Zap },
      ],
      rules: [
        "วอร์มอัปจนการเคลื่อนไหวลื่นก่อนเพิ่ม effort",
        "รักษาเทคนิคเมื่อหัวใจขึ้นสูง",
        "ไม่เติม interval หรือ tempo หลังคลาส",
        "หยุดและเช็กอาการทันทีเมื่อมี pain เฉพาะจุด",
      ],
    };
  }

  if (session.kind === "race") {
    return {
      badge: "Race day",
      title: session.title,
      body: `${session.detail} วันนี้ทำตาม race plan และใช้สัญญาณร่างกายจริงเหนือเป้าตัวเลข`,
      metrics: [
        { label: "สถานะ", value: "แข่ง", unit: "ตาม race plan", icon: Flag },
        { label: "ความรู้สึก", value: "คุมต้น", unit: "ไม่ไล่ตั้งแต่แรก", icon: Gauge },
        { label: "Safety", value: "อาการ", unit: "มาก่อนเวลา", icon: HeartPulse },
      ],
      rules: [
        "วอร์มอัปและออกตัวตามแผนที่เตรียมไว้",
        "ไม่เปลี่ยนเป้าหมายจากความรู้สึกช่วงกิโลเมตรแรก",
        "รับน้ำและพลังงานตามที่ทดลองมาแล้ว",
        "ถ้ามีอาการผิดปกติ ให้ลด effort หรือหยุดโดยไม่ฝืนเวลา",
      ],
    };
  }

  if (session.kind === "quality") {
    return {
      badge: "Quality run today",
      title: session.title,
      body: `${session.detail} ทำเฉพาะเมื่อ readiness พร้อมและไม่มี pain`,
      metrics: [
        { label: "เป้าหมาย", value: targets.paces ? formatPace(targets.paces.threshold) : "ตาม RPE", unit: targets.paces ? "/กม. reference" : "ยังไม่มี benchmark", icon: Gauge },
        { label: "กำลัง", value: `${Math.round(targets.easyPowerHigh * 1.08)}+`, unit: "watt reference", icon: Zap },
        { label: "ความรู้สึก", value: "6–8", unit: "RPE", icon: HeartPulse },
      ],
      rules: [
        "วอร์มอัป Easy อย่างน้อย 10–15 นาที",
        "หยุดงานเร็วเมื่อฟอร์มเสียหรือ effort กระโดดผิดปกติ",
        "ไม่ไล่ HR peak และไม่เติม rep นอกแผน",
        "คูลดาวน์จนหายใจกลับมาสบาย",
      ],
    };
  }

  const isLong = session.kind === "long";
  return {
    badge: isLong ? "Long run today" : session.title === "Recovery run" ? "Recovery run today" : "Easy run today",
    title: session.title,
    body: `${session.detail} คุม effort ให้สบายและจบโดยยังรู้สึกว่าทำต่อได้`,
    metrics: [
      { label: "หัวใจ", value: `${targets.easyHrLow}–${targets.easyHrHigh}`, unit: "bpm", icon: HeartPulse },
      { label: "กำลัง", value: `${targets.easyPowerLow}–${targets.easyPowerHigh}`, unit: "watt", icon: Zap },
      { label: "ความรู้สึก", value: isLong ? "2–4" : "2–3", unit: "RPE", icon: Gauge },
    ],
    rules: [
      "10 นาทีแรกช้ากว่าที่คิดว่าช้า",
      "พูดเป็นประโยคยาวได้ตลอด",
      `HR เกิน ${targets.easyHrHigh + 2} ต่อเนื่อง ให้เดิน 1 นาที`,
      isLong ? "เช็กขาอีกครั้งก่อนต่อเวลาช่วงท้าย" : "ไม่ดูเพซและไม่เร่งปิดงาน",
    ],
  };
}

function formatPrescription(value: SessionPrescription) {
  if (value.execution === "skip") return "พัก / งด session";
  const duration = value.durationRangeMinutes
    ? `${value.durationRangeMinutes[0]}–${value.durationRangeMinutes[1]} นาที`
    : value.durationMinutes
      ? `${value.durationMinutes} นาที`
      : null;
  const heartRate = value.heartRateRange
    ? `HR ${value.heartRateRange[0]}–${value.heartRateRange[1]}`
    : null;
  const rpe = value.rpeRange ? `RPE ${value.rpeRange[0]}–${value.rpeRange[1]}` : null;
  return [duration, heartRate, rpe].filter(Boolean).join(" · ") || "ทำตาม effort ของ session";
}

function adaptiveDecisionLabel(decision: AdaptivePlanStatus | null) {
  if (decision === "accepted") return "ใช้งานอยู่";
  if (decision === "dismissed") return "คงแผนเดิม";
  if (decision === "reverted") return "ย้อนกลับแล้ว";
  return "รอตรวจสอบ";
}

function AdaptivePlanBanner({
  proposal,
  decision,
  onOpen,
}: {
  proposal: AdaptivePlanProposal;
  decision: PersistedAdaptivePlan | null;
  onOpen: () => void;
}) {
  if (!proposal.actionable || decision?.status === "dismissed" || decision?.status === "reverted") return null;
  const accepted = decision?.status === "accepted";
  return (
    <section
      className={cn(
        "mt-6 grid gap-5 border p-5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center sm:p-6",
        accepted ? "border-moss bg-moss text-sheet" : "border-ink bg-coral text-ink",
      )}
      aria-live="polite"
    >
      <div className={cn("grid size-11 place-items-center border", accepted ? "border-sheet/25" : "border-ink/25")}>
        {accepted
          ? <ShieldCheck aria-hidden="true" className="size-5" />
          : <TrendingUp aria-hidden="true" className="size-5" />}
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-display text-xs font-semibold uppercase">Adaptive revision</p>
          <span className="border border-current/25 px-2 py-0.5 text-xs tabular-nums">
            Confidence {proposal.confidence}%
          </span>
        </div>
        <h2 className="mt-1 font-display text-xl font-semibold text-balance">
          {accepted ? `ปรับแผนแล้ว ${proposal.changes.length} session` : proposal.title}
        </h2>
        <p className="mt-1 text-sm leading-6 text-pretty opacity-75">{proposal.summary}</p>
      </div>
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          "flex min-h-11 items-center justify-between gap-3 border px-4 text-sm font-semibold outline-none focus-visible:ring-2",
          accepted
            ? "border-sheet/30 hover:bg-sheet/10 focus-visible:ring-coral"
            : "border-ink/30 hover:bg-sheet/30 focus-visible:ring-ink",
        )}
      >
        {accepted ? "ดูและย้อนกลับ" : "ดูก่อน / หลัง"}
        <ChevronRight aria-hidden="true" className="size-4" />
      </button>
    </section>
  );
}

function TodayView({
  today,
  todaySession,
  phaseWeekLabel,
  sessions,
  targets,
  hyroxDay,
  setHyroxDay,
  completedRuns,
  weeklyRunGoal,
  completedSessionIds,
  activityActualsBySession,
  activities,
  checkIns,
  onSaveCheckIn,
  coachRatings,
  onSaveCoachRating,
  morningReadiness,
  adaptiveProposal,
  adaptiveDecision,
  onNavigate,
}: {
  today: IsoDate;
  todaySession: Session | null;
  phaseWeekLabel: string;
  sessions: Session[];
  targets: TrainingTargets;
  hyroxDay: HyroxDay;
  setHyroxDay: (day: HyroxDay) => void;
  completedRuns: number;
  weeklyRunGoal: number;
  completedSessionIds: ReadonlySet<string>;
  activityActualsBySession: ReadonlyMap<string, ActivityActuals>;
  activities: readonly ActivityRecord[];
  checkIns: Record<string, CheckIn>;
  onSaveCheckIn: (sessionId: string, value: CheckIn) => Promise<void>;
  coachRatings: CoachRatingEvent[];
  onSaveCoachRating: (event: CoachRatingEvent | null, recommendationId: string) => Promise<void>;
  morningReadiness: DailyReadiness | null;
  adaptiveProposal: AdaptivePlanProposal;
  adaptiveDecision: PersistedAdaptivePlan | null;
  onNavigate: (view: View) => void;
}) {
  const preferenceModel = useMemo(() => getCoachPreferenceModel(coachRatings), [coachRatings]);
  const coachFeedback = getLocalCoachFeedback(checkIns, preferenceModel, morningReadiness, activities, today);
  const currentRating = coachRatings.find((event) => event.recommendationId === coachFeedback.recommendationId)?.rating;
  const guidance = getTodayGuidance(todaySession, targets);

  async function handleCoachRating(rating: CoachRating) {
    try {
      if (currentRating === rating) {
        await onSaveCoachRating(null, coachFeedback.recommendationId);
        toast.success("ยกเลิก feedback แล้ว");
        return;
      }
      await onSaveCoachRating(
        { recommendationId: coachFeedback.recommendationId, rating, createdAt: new Date().toISOString() },
        coachFeedback.recommendationId,
      );
      toast.success("ระบบรับ feedback และบันทึก preference แล้ว");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "บันทึก feedback ไม่สำเร็จ");
    }
  }
  return (
    <div className="paper-grid px-5 py-6 sm:px-8 lg:px-10 lg:py-8">
      <section className="grid overflow-hidden border border-ink bg-sheet xl:grid-cols-[minmax(0,1.4fr)_minmax(18rem,0.6fr)]">
        <div className="p-6 sm:p-8 lg:p-10">
          <div className="flex flex-wrap items-center gap-2">
            <span className="bg-coral px-2.5 py-1 font-display text-xs font-semibold uppercase">{guidance.badge}</span>
            <span className="font-display text-xs font-semibold uppercase text-ink/50">{formatThaiWeekdayDate(today, { weekday: "short" })}</span>
          </div>
          <h2 className="mt-6 max-w-2xl font-display text-4xl font-semibold text-balance sm:text-5xl xl:text-6xl">
            {guidance.title}
          </h2>
          <p className="mt-5 max-w-xl text-base leading-7 text-pretty text-ink/65">
            {guidance.body}
          </p>

          <div className="mt-8 grid grid-cols-2 gap-px border border-ink/20 bg-ink/20 sm:grid-cols-3 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1">
            {guidance.metrics.map((metric) => <Metric key={metric.label} {...metric} />)}
          </div>
        </div>

        <div className="flex flex-col justify-between bg-ink p-6 text-sheet sm:p-8">
          <div>
            <div className="flex items-center justify-between">
              <p className="font-display text-xs font-semibold uppercase text-coral">กติกาของวันนี้</p>
              <span className="font-display text-xs tabular-nums text-sheet/40">{String(guidance.rules.length).padStart(2, "0")} ข้อ</span>
            </div>
            <ol className="mt-8 grid gap-5 text-sm">
              {guidance.rules.map((rule, index) => (
                <li key={rule} className="flex gap-3"><span className="tabular-nums text-coral">{String(index + 1).padStart(2, "0")}</span><span>{rule}</span></li>
              ))}
            </ol>
          </div>
          {todaySession && todaySession.kind !== "rest" ? (
            <CheckInDialog key={todaySession.id} session={todaySession} existing={checkIns[todaySession.id]} objectiveActuals={activityActualsBySession.get(todaySession.id)} onSave={(value) => onSaveCheckIn(todaySession.id, value)}>
              <button type="button" className="mt-10 flex min-h-12 w-full items-center justify-between bg-coral px-4 font-display text-sm font-semibold text-ink outline-none hover:bg-coral/90 focus-visible:ring-2 focus-visible:ring-sheet">
                {checkIns[todaySession.id] ? "แก้ไขเช็กอินวันนี้" : "เช็กอินหลังซ้อม"}
                <ChevronRight aria-hidden="true" className="size-5" />
              </button>
            </CheckInDialog>
          ) : (
            <button type="button" onClick={() => onNavigate("plan")} className="mt-10 flex min-h-12 w-full items-center justify-between border border-sheet/25 px-4 font-display text-sm font-semibold text-sheet outline-none hover:bg-sheet/10 focus-visible:ring-2 focus-visible:ring-coral">
              ดูตารางสัปดาห์นี้
              <ChevronRight aria-hidden="true" className="size-5" />
            </button>
          )}
        </div>
      </section>

      <AdaptivePlanBanner
        proposal={adaptiveProposal}
        decision={adaptiveDecision}
        onOpen={() => onNavigate("plan")}
      />

      <section className="mt-8 grid gap-8 xl:grid-cols-[minmax(0,1.35fr)_minmax(18rem,0.65fr)]">
        <div>
          <div className="flex items-end justify-between gap-4">
            <div>
              <p className="font-display text-xs font-semibold uppercase text-ink/45">{phaseWeekLabel} · adaptive plan</p>
              <h2 className="mt-1 font-display text-2xl font-semibold text-balance">จังหวะของสัปดาห์</h2>
            </div>
            <button type="button" onClick={() => onNavigate("plan")} className="min-h-11 text-sm font-medium underline decoration-ink/30 underline-offset-4 outline-none hover:decoration-ink focus-visible:ring-2 focus-visible:ring-coral">
              ดูทั้งแผน
            </button>
          </div>

          <WeekendPlanner sessions={sessions} hyroxDay={hyroxDay} onChange={setHyroxDay} checkIns={checkIns} completedSessionIds={completedSessionIds} />

          <div className="mt-4 divide-y divide-ink/15 border-y border-ink/20 bg-sheet/70">
            {sessions.map((session) => (
              <SessionRow key={session.id} session={session} complete={completedSessionIds.has(session.id)} isToday={session.plannedFor === today} />
            ))}
          </div>
        </div>

        <aside className="grid content-start gap-4">
          <div className="border border-ink bg-sheet p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-display text-xs font-semibold uppercase text-ink/45">Baseline</p>
                <p className="mt-2 font-display text-4xl font-semibold tabular-nums">2:21:35</p>
                <p className="text-sm text-ink/55">Bangsaen21 รอบก่อน</p>
              </div>
              <Activity aria-hidden="true" className="size-6 text-coral" />
            </div>
            <div className="mt-6 border-t border-ink/15 pt-5">
              <div className="flex justify-between text-sm"><span>เป้าหมาย</span><strong className="font-display font-semibold tabular-nums">1:59:59</strong></div>
              <div className="mt-2 flex justify-between text-sm"><span>ช่องว่าง</span><strong className="font-display font-semibold tabular-nums text-coral">−21:36</strong></div>
            </div>
          </div>

          <div className="border border-ink/20 bg-moss p-6 text-sheet">
            <div className="flex items-center gap-2 text-coral">
              <Sparkles aria-hidden="true" className="size-5" />
              <p className="font-display text-xs font-semibold uppercase">Local coach · preference learning</p>
            </div>
            <h3 className="mt-4 font-display text-xl font-semibold text-balance">{coachFeedback.title}</h3>
            <p className="mt-2 text-sm leading-6 text-pretty text-sheet/75">{coachFeedback.body}</p>
            <div className="mt-4 flex flex-wrap gap-2 text-xs">
              <span className="border border-sheet/20 px-2 py-1 tabular-nums">Confidence {coachFeedback.confidence}%</span>
              <span className="border border-sheet/20 px-2 py-1">{coachFeedback.preferenceNote}</span>
            </div>
            <div className="mt-5 border-t border-sheet/20 pt-4">
              <p className="text-xs text-sheet/45">ข้อเสนอครั้งถัดไป</p>
              <p className="mt-1 text-sm font-medium">{coachFeedback.action}</p>
              <p className="mt-3 text-xs text-coral">{coachFeedback.pace}</p>
            </div>
            <div className="mt-5 border-t border-sheet/20 pt-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-sheet/55">คำแนะนำนี้ตรงแค่ไหน</p>
                {coachFeedback.safetyLock && <span className="text-xs text-coral">Safety locked</span>}
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label="ให้ feedback กับคำแนะนำโค้ช">
                {([
                  ["too_easy", "เบาไป"],
                  ["right", "พอดี"],
                  ["too_hard", "หนักไป"],
                ] as const).map(([rating, label]) => (
                  <button
                    key={rating}
                    type="button"
                    aria-pressed={currentRating === rating}
                    onClick={() => handleCoachRating(rating)}
                    className={cn(
                      "min-h-11 border px-2 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-coral",
                      currentRating === rating ? "border-coral bg-coral text-ink" : "border-sheet/20 text-sheet/70 hover:border-sheet/45 hover:text-sheet",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs text-sheet/40" aria-live="polite">{currentRating ? "บันทึกแล้ว · กดซ้ำเพื่อยกเลิกหรือเลือกใหม่" : "Feedback จะปรับเฉพาะ preference ไม่ข้าม Safety Rules"}</p>
            </div>
            <p className="mt-5 text-sm text-sheet/60">งานวิ่งเป้าหมายสำเร็จ {completedRuns}/{weeklyRunGoal} ครั้ง</p>
            <div
              className="mt-3 h-1.5 bg-sheet/20"
              role="progressbar"
              aria-label="ความคืบหน้าการวิ่งสัปดาห์นี้"
              aria-valuemin={0}
              aria-valuemax={weeklyRunGoal}
              aria-valuenow={completedRuns}
            >
              <div className="h-full bg-coral" style={{ width: `${weeklyRunGoal ? (completedRuns / weeklyRunGoal) * 100 : 0}%` }} />
            </div>
          </div>
        </aside>
      </section>
    </div>
  );
}

function Metric({ label, value, unit, icon: Icon }: { label: string; value: string; unit: string; icon: typeof Activity }) {
  return (
    <div className="min-w-0 bg-sheet p-3 sm:p-4">
      <div className="flex items-center gap-2 text-ink/50">
        <Icon aria-hidden="true" className="hidden size-4 sm:block" />
        <span className="text-xs">{label}</span>
      </div>
      <p className="mt-2 break-words font-display text-base font-semibold leading-tight tabular-nums sm:text-xl">{value}</p>
      <p className="text-xs text-ink/45">{unit}</p>
    </div>
  );
}

function SessionRow({ session, complete, isToday = false }: { session: Session; complete: boolean; isToday?: boolean }) {
  const Icon = sessionIcon[session.kind];
  return (
    <div
      aria-current={isToday ? "date" : undefined}
      className={cn(
        "grid grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-3 px-2 py-4 sm:grid-cols-[4.5rem_2.5rem_minmax(0,1fr)_auto] sm:gap-4",
        isToday && "bg-coral/10",
      )}
    >
      <div className="text-center">
        <p className="text-xs text-ink/45">{session.day}</p>
        <p className="font-display text-xl font-semibold tabular-nums">{session.date}</p>
      </div>
      <div className={cn("hidden size-10 place-items-center sm:grid", session.kind === "hyrox" ? "bg-ink text-sheet" : "border border-ink/20 bg-sheet")}>
        <Icon aria-hidden="true" className="size-5" />
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="line-clamp-2 text-sm font-semibold">{session.title}</p>
          {isToday && <span className="shrink-0 bg-coral px-2 py-0.5 text-xs font-medium text-ink">วันนี้</span>}
          {session.adaptation && (
            <span className="shrink-0 border border-moss px-2 py-0.5 text-xs font-medium text-moss">
              ปรับแล้ว
            </span>
          )}
        </div>
        <p className="line-clamp-2 text-sm text-ink/50 sm:line-clamp-1">{session.detail}</p>
        {session.adaptation && (
          <p className="mt-1 line-clamp-1 text-xs text-ink/40">
            เดิม {formatPrescription(session.adaptation.before)}
          </p>
        )}
      </div>
      <div className={cn("grid size-8 place-items-center rounded-full border", complete ? "border-moss bg-moss text-sheet" : "border-ink/20 text-transparent")} aria-label={complete ? "บันทึกผลการซ้อมแล้ว" : "ยังไม่มีผลการซ้อม"}>
        <Check aria-hidden="true" className="size-4" />
      </div>
    </div>
  );
}

function getWeekendSuggestion(hyroxDay: HyroxDay, checkIns: Record<string, CheckIn>, sessions: Session[]) {
  const saturdaySession = sessions[5];
  const saturdayCheckIn = saturdaySession ? checkIns[saturdaySession.id] : undefined;
  const needsRecovery = Boolean(saturdayCheckIn?.pain || (saturdayCheckIn && (saturdayCheckIn.rpe >= 9 || saturdayCheckIn.soreness >= 3)));

  if (hyroxDay === "sat") {
    if (needsRecovery) {
      return {
        label: "Recovery override",
        title: "อาทิตย์ลดเหลือ Recovery",
        body: saturdayCheckIn?.pain
          ? "มี pain flag จาก HYROX ระบบจึงพัก Long run และเสนอเดินหรือวิ่งเบาไม่เกิน 20 นาที"
          : "HYROX หนักกว่าฐานที่ตั้งไว้ ระบบจึงลดอาทิตย์เป็น 20–30 นาที Easy โดยไม่ไล่เพซ",
      };
    }
    return {
      label: "Back-to-back gate",
      title: "อาทิตย์เริ่มด้วยการเช็กขา 10 นาที",
      body: "ถ้าฟอร์มปกติและ RPE ไม่เกิน 3 ค่อยต่อเป็น Easy long 35–45 นาที ถ้าขาหนักให้จบเป็น Recovery",
    };
  }

  if (needsRecovery) {
    return {
      label: "Load adjustment",
      title: "ลดโหลด HYROX วันอาทิตย์",
      body: saturdayCheckIn?.pain
        ? "Long run มี pain flag ระบบเสนอพักคลาสและประเมินอาการก่อน"
        : "ขาจาก Long run ยังล้าสูง ให้เข้า class แบบ technique/RPE 7–8 และไม่ไล่ HR peak",
    };
  }
  return {
    label: "Long-first pattern",
    title: "เสาร์เก็บ Long ก่อน อาทิตย์ค่อย HYROX",
    body: "Long easy 35–45 นาทีโดยไม่เร่งท้าย แล้วใช้ check-in หลังวิ่งตัดสินว่าจะทำคลาสเต็มหรือปรับโหลด",
  };
}

function WeekendPlanner({
  sessions,
  hyroxDay,
  onChange,
  checkIns,
  completedSessionIds,
}: {
  sessions: Session[];
  hyroxDay: HyroxDay;
  onChange: (day: HyroxDay) => void;
  checkIns: Record<string, CheckIn>;
  completedSessionIds: ReadonlySet<string>;
}) {
  const raceSession = sessions.find((session) => session.kind === "race");
  if (raceSession) {
    return (
      <section className="mt-4 grid border border-ink bg-sheet xl:grid-cols-[minmax(0,1fr)_minmax(16rem,0.85fr)]" aria-labelledby="race-weekend-heading">
        <div className="p-4 sm:p-5">
          <p className="font-display text-xs font-semibold uppercase text-coral">Race weekend · HYROX locked</p>
          <h3 id="race-weekend-heading" className="mt-2 font-display text-xl font-semibold text-balance">{raceSession.title}</h3>
          <p className="mt-1 text-sm text-ink/55">{formatThaiWeekdayDate(raceSession.plannedFor, { weekday: "short" })} · {raceSession.detail}</p>
        </div>
        <div className="border-t border-ink bg-ink p-4 text-sheet sm:p-5 xl:border-l xl:border-t-0">
          <p className="font-display text-xs font-semibold uppercase text-coral">Safety override</p>
          <p className="mt-2 text-sm leading-6 text-pretty text-sheet/70">ระบบพัก HYROX ในสัปดาห์แข่ง เพื่อไม่วาง hard stimulus ทับวัน race หรือวันฟื้นตัว</p>
        </div>
      </section>
    );
  }

  const suggestion = getWeekendSuggestion(hyroxDay, checkIns, sessions);
  const saturdaySession = sessions[5];
  const sundaySession = sessions[6];
  const weekendLocked = Boolean(
    (saturdaySession && completedSessionIds.has(saturdaySession.id))
    || (sundaySession && completedSessionIds.has(sundaySession.id)),
  );
  const options: Array<{ value: HyroxDay; day: string; detail: string }> = [
    { value: "sat", day: "เสาร์", detail: `${saturdaySession ? formatThaiDate(saturdaySession.plannedFor, { includeYear: false }) : ""} · 16:10` },
    { value: "sun", day: "อาทิตย์", detail: `${sundaySession ? formatThaiDate(sundaySession.plannedFor, { includeYear: false }) : ""} · คลาส 60 นาที` },
  ];

  return (
    <section className="mt-4 grid border border-ink/20 bg-sheet xl:grid-cols-[minmax(0,1fr)_minmax(16rem,0.85fr)]" aria-labelledby="weekend-planner-heading">
      <fieldset className="grid gap-3 p-4 sm:p-5">
        <legend id="weekend-planner-heading" className="px-1 font-display text-xs font-semibold uppercase text-ink/45">เลือกวัน HYROX สัปดาห์นี้</legend>
        {weekendLocked && <p id="weekend-plan-lock" className="text-xs text-ink/55">ล็อกวันแล้ว เพราะมีผลการซ้อมของสุดสัปดาห์นี้</p>}
        <div className="grid gap-2 sm:grid-cols-2">
          {options.map((option) => {
            const selected = hyroxDay === option.value;
            return (
              <label key={option.value} className={cn("relative flex min-h-16 items-center justify-between gap-3 border px-4 outline-none", selected ? "border-ink bg-ink text-sheet" : "border-ink/20 bg-paper hover:bg-fog", weekendLocked && !selected ? "cursor-not-allowed opacity-50" : "cursor-pointer")}>
                <input
                  type="radio"
                  name="hyrox-day"
                  value={option.value}
                  checked={selected}
                  disabled={weekendLocked && !selected}
                  aria-describedby={weekendLocked ? "weekend-plan-lock" : undefined}
                  onChange={() => onChange(option.value)}
                  className="peer sr-only"
                />
                <span className="grid gap-0.5">
                  <strong className="font-display text-base font-semibold">{option.day}</strong>
                  <span className={cn("text-xs", selected ? "text-sheet/55" : "text-ink/45")}>{option.detail}</span>
                </span>
                <span className={cn("grid size-6 place-items-center rounded-full border", selected ? "border-coral bg-coral text-ink" : "border-ink/25 text-transparent", "peer-focus-visible:ring-2 peer-focus-visible:ring-coral")}>
                  <Check aria-hidden="true" className="size-4" />
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="border-t border-ink/20 bg-fog p-4 sm:p-5 xl:border-l xl:border-t-0" aria-live="polite">
        <div className="flex items-center gap-2 text-coral">
          <Sparkles aria-hidden="true" className="size-4" />
          <p className="font-display text-xs font-semibold uppercase">{suggestion.label}</p>
        </div>
        <h3 className="mt-2 font-display text-lg font-semibold text-balance">{suggestion.title}</h3>
        <p className="mt-1 text-sm leading-6 text-pretty text-ink/60">{suggestion.body}</p>
      </div>
    </section>
  );
}

function RLRFFramework({ targets, hyroxDay, phaseTitle }: { targets: TrainingTargets; hyroxDay: HyroxDay; phaseTitle: string | null }) {
  const keyRuns = [
    {
      number: "01",
      day: "อังคาร",
      title: "Speed / Intervals",
      detail: "พัฒนา VO₂ และ running economy",
      target: targets.paces ? `I pace ${formatPace(targets.paces.interval)}/กม.` : "รอผล 5K/10K benchmark",
    },
    {
      number: "02",
      day: "ศุกร์",
      title: "Tempo / Threshold",
      detail: "ยกระดับ pace ที่คุมต่อเนื่องได้",
      target: targets.paces ? `T pace ${formatPace(targets.paces.threshold)}/กม.` : "รอผล 5K/10K benchmark",
    },
    {
      number: "03",
      day: hyroxDay === "sat" ? "อาทิตย์" : "เสาร์",
      title: "Long Run",
      detail: "สร้าง endurance สำหรับ Half Marathon",
      target: targets.paces
        ? `Progressive ${formatPace(targets.paces.easyFast)} → ${formatPace(targets.paces.marathon)}/กม.`
        : "รอ benchmark + readiness gate",
    },
  ];

  return (
    <section className="mt-10 border border-ink bg-sheet" aria-labelledby="rlrf-framework-heading">
      <div className="grid border-b border-ink xl:grid-cols-[minmax(0,1.2fr)_minmax(20rem,0.8fr)]">
        <div className="p-6 sm:p-8">
          <p className="font-display text-xs font-semibold uppercase text-coral">Run Less, Run Faster · FIRST 3+2</p>
          <h3 id="rlrf-framework-heading" className="mt-2 font-display text-3xl font-semibold text-balance">ทุก Run ต้องมีหน้าที่ แต่ HYROX ต้องนับเป็นงานหนักด้วย</h3>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-pretty text-ink/55">ต้นฉบับใช้ 3 Key Runs และ aerobic cross-training 2 วัน ส่วนแผนนี้ใช้หลักเดียวกันแต่ไม่คัดลอกตาราง pace จากหนังสือ—เป้าหมายจะมาจาก benchmark และ Threshold ของคุณ</p>
        </div>
        <div className="bg-ink p-6 text-sheet sm:p-8">
          <p className="font-display text-xs font-semibold uppercase text-coral">Current adaptation · {phaseTitle || "outside plan"}</p>
          <ul className="mt-4 grid gap-3 text-sm text-sheet/75">
            <li className="flex gap-3"><span className="text-coral">01</span><span>Speed และ Tempo สลับกัน ไม่ทำคู่ทุกสัปดาห์</span></li>
            <li className="flex gap-3"><span className="text-coral">02</span><span>HYROX {hyroxDay === "sat" ? "เสาร์" : "อาทิตย์"} นับเป็น hard stimulus ไม่ใช่ recovery cross-training</span></li>
            <li className="flex gap-3"><span className="text-coral">03</span><span>{hyroxDay === "sat" ? "Long Run อาทิตย์เป็น conditional ตาม check-in หลัง HYROX" : "Long Run เสาร์ต้องคุม Easy เพื่อไม่สะสมความล้าก่อน HYROX อาทิตย์"}</span></li>
            <li className="flex gap-3"><span className="text-coral">04</span><span>พุธเป็น Recovery optional และไม่ถือเป็น Key Run</span></li>
          </ul>
        </div>
      </div>

      <div className="grid gap-px bg-ink xl:grid-cols-3">
        {keyRuns.map((run) => (
          <article key={run.number} className="bg-sheet p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <span className="font-display text-2xl font-semibold tabular-nums">{run.number}</span>
              <span className="border border-ink/20 px-2 py-1 text-xs">{run.day}</span>
            </div>
            <h4 className="mt-5 font-display text-xl font-semibold text-balance">{run.title}</h4>
            <p className="mt-1 text-sm text-pretty text-ink/50">{run.detail}</p>
            <p className="mt-5 border-t border-ink/15 pt-4 text-xs font-medium tabular-nums text-coral">{run.target}</p>
          </article>
        ))}
      </div>

      <div className="grid gap-4 bg-fog p-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-6">
        <div><p className="font-display text-sm font-semibold">ปลดล็อก RLRF block ใน Phase 03</p><p className="mt-1 text-sm text-pretty text-ink/50">ต้องวิ่งสม่ำเสมอ ไม่มี pain trend และมี benchmark ก่อน ระบบจึงจะใส่ pace ให้ Key Runs</p></div>
        <span className="w-fit bg-coral px-3 py-2 font-display text-xs font-semibold uppercase">RLRF-inspired · HYROX aware</span>
      </div>
    </section>
  );
}

function MorningPlanDecision({ readiness }: { readiness: DailyReadiness }) {
  const suggestion = getReadinessSuggestion(readiness);
  return (
    <section
      className={cn(
        "mt-4 grid gap-4 border p-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center",
        suggestion.level === "hold" && "border-coral bg-coral text-ink",
        suggestion.level === "adjust" && "border-ink bg-ink text-sheet",
        suggestion.level === "check" && "border-ink/25 bg-fog text-ink",
        suggestion.level === "go" && "border-moss bg-moss text-sheet",
      )}
      aria-live="polite"
    >
      <div>
        <p className="font-display text-xs font-semibold uppercase opacity-70">Morning decision layer</p>
        <h4 className="mt-1 font-display text-xl font-semibold text-balance">{suggestion.title}</h4>
        <p className="mt-2 text-sm leading-6 text-pretty opacity-80">{suggestion.action}</p>
      </div>
      <div className="border border-current/25 px-4 py-3 text-center">
        <p className="font-display text-2xl font-semibold tabular-nums">{readiness.readinessScore ?? "—"}</p>
        <p className="text-xs opacity-70">วันนี้ · ไม่เขียนทับตารางฐาน</p>
      </div>
    </section>
  );
}

function AdaptivePlanReview({
  proposal,
  decision,
  onDecision,
}: {
  proposal: AdaptivePlanProposal;
  decision: PersistedAdaptivePlan | null;
  onDecision: (status: AdaptivePlanStatus) => void | Promise<void>;
}) {
  const status = decision?.status ?? null;
  const [pendingDecision, setPendingDecision] = useState<AdaptivePlanStatus | null>(null);
  const [decisionError, setDecisionError] = useState("");

  async function runDecision(nextStatus: AdaptivePlanStatus) {
    if (pendingDecision) return;
    setPendingDecision(nextStatus);
    setDecisionError("");
    try {
      await onDecision(nextStatus);
    } catch (error) {
      setDecisionError(error instanceof Error ? error.message : "บันทึกการปรับแผนไม่สำเร็จ");
    } finally {
      setPendingDecision(null);
    }
  }

  if (!proposal.actionable) {
    return (
      <section className="mt-4 border border-ink/20 bg-sheet" aria-labelledby="adaptive-review-heading">
        <div className="grid gap-5 border-b border-ink/15 p-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-6">
          <div>
            <p className="font-display text-xs font-semibold uppercase text-coral">Adaptive coach · monitoring</p>
            <h4 id="adaptive-review-heading" className="mt-1 font-display text-xl font-semibold text-balance">
              แผนยังเดิม เพราะหลักฐานยังไม่พอ
            </h4>
            <p className="mt-2 text-sm leading-6 text-pretty text-ink/60">{proposal.summary}</p>
          </div>
          <span className="w-fit border border-ink/20 px-3 py-2 text-xs tabular-nums">
            Confidence {proposal.confidence}%
          </span>
        </div>
        <div className="grid gap-px bg-ink/15 sm:grid-cols-3">
          <div className="bg-sheet p-5">
            <p className="font-display text-xs font-semibold uppercase text-ink/45">Workout insight</p>
            <p className="mt-2 text-sm font-semibold tabular-nums">{proposal.sourceActivityIds.length} กิจกรรมพร้อมใช้</p>
            <p className="mt-1 text-xs leading-5 text-pretty text-ink/50">วิเคราะห์โหลดและ effort แล้ว แต่ไม่แก้ session ที่ผ่านมา</p>
          </div>
          <div className="bg-sheet p-5">
            <p className="font-display text-xs font-semibold uppercase text-ink/45">Mileage insight</p>
            <p className="mt-2 text-sm font-semibold">รอแนวโน้ม Easy / Long</p>
            <p className="mt-1 text-xs leading-5 text-pretty text-ink/50">
              {proposal.missingInputs.find((item) => item.startsWith("Easy/Long")) ?? "ข้อมูล volume เพียงพอแล้ว"}
            </p>
          </div>
          <div className="bg-sheet p-5">
            <p className="font-display text-xs font-semibold uppercase text-ink/45">Pace insight</p>
            <p className="mt-2 text-sm font-semibold">ยังไม่เปลี่ยน pace target</p>
            <p className="mt-1 text-xs leading-5 text-pretty text-ink/50">
              {proposal.missingInputs.find((item) => item.startsWith("Quality")) ?? "กำลังตรวจความสม่ำเสมอของงานเร็ว"}
            </p>
          </div>
        </div>
        {proposal.missingInputs.length > 0 && (
          <div className="flex flex-wrap gap-2 border-t border-ink/15 p-5 text-xs text-ink/55 sm:px-6">
            <span className="font-medium text-ink">ข้อมูลที่ยังขาด</span>
            {proposal.missingInputs.map((input) => (
              <span key={input} className="border border-ink/15 px-2 py-1">{input}</span>
            ))}
          </div>
        )}
      </section>
    );
  }

  const accepted = status === "accepted";
  const closed = status === "dismissed" || status === "reverted";
  return (
    <section
      className={cn(
        "mt-4 border",
        accepted ? "border-moss bg-moss text-sheet" : closed ? "border-ink/20 bg-fog" : "border-ink bg-sheet",
      )}
      aria-labelledby="adaptive-review-heading"
      aria-live="polite"
    >
      <div className="grid gap-5 border-b border-current/15 p-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:p-6">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className={cn("font-display text-xs font-semibold uppercase", accepted ? "text-coral" : "text-coral")}>
              Adaptive revision · {adaptiveDecisionLabel(status)}
            </p>
            {proposal.safetyLocked && (
              <span className="inline-flex items-center gap-1 border border-current/25 px-2 py-0.5 text-xs">
                <ShieldCheck aria-hidden="true" className="size-3.5" />
                Safety gate
              </span>
            )}
          </div>
          <h4 id="adaptive-review-heading" className="mt-2 font-display text-2xl font-semibold text-balance">
            {closed ? "คงแผนเดิมสำหรับข้อมูลชุดนี้" : proposal.title}
          </h4>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-pretty opacity-70">{proposal.summary}</p>
        </div>
        <div className="grid grid-cols-2 gap-px border border-current/20 bg-current/20 text-center">
          <div className={cn("px-4 py-3", accepted ? "bg-moss" : closed ? "bg-fog" : "bg-sheet")}>
            <p className="font-display text-xl font-semibold tabular-nums">{proposal.changes.length}</p>
            <p className="text-xs opacity-60">session</p>
          </div>
          <div className={cn("px-4 py-3", accepted ? "bg-moss" : closed ? "bg-fog" : "bg-sheet")}>
            <p className="font-display text-xl font-semibold tabular-nums">{proposal.confidence}%</p>
            <p className="text-xs opacity-60">confidence</p>
          </div>
        </div>
      </div>

      {!closed && (
        <div className="divide-y divide-current/15">
          {proposal.changes.map((change) => (
            <article key={change.sessionId} className="grid gap-4 p-5 sm:grid-cols-[10rem_minmax(0,1fr)] sm:p-6">
              <div>
                <p className="text-xs tabular-nums opacity-55">
                  {formatThaiWeekdayDate(change.plannedFor, { weekday: "short" })}
                </p>
                <h5 className="mt-1 font-display text-lg font-semibold">{change.title}</h5>
              </div>
              <div className="grid gap-px border border-current/20 bg-current/15 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-stretch">
                <div className="bg-sheet p-4 text-ink">
                  <p className="text-xs opacity-50">ก่อน</p>
                  <p className="mt-1 text-sm font-medium tabular-nums">{formatPrescription(change.before)}</p>
                </div>
                <div className={cn("grid min-h-10 place-items-center px-3", accepted ? "bg-moss" : "bg-fog")}>
                  <ChevronRight aria-hidden="true" className="size-4 md:rotate-0 rotate-90" />
                </div>
                <div className={cn("p-4", accepted ? "bg-moss" : "bg-coral/15")}>
                  <p className="text-xs opacity-50">หลัง</p>
                  <p className="mt-1 text-sm font-semibold tabular-nums">{formatPrescription(change.after)}</p>
                </div>
              </div>
              <div className="sm:col-start-2">
                {change.reasons.map((reason) => (
                  <p key={`${change.sessionId}:${reason.code}`} className="text-xs leading-5 text-pretty opacity-60">
                    เพราะ {reason.message}
                  </p>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}

      <div className="border-t border-current/15 p-5 sm:px-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-5 text-pretty opacity-60">
            ใช้กิจกรรม {proposal.sourceActivityIds.length} รายการ · ไม่แตะ session ที่จบแล้วหรือถูกล็อก
          </p>
          <div className="flex flex-col gap-2 sm:flex-row" aria-busy={pendingDecision !== null}>
            {accepted ? (
              <button
                type="button"
                onClick={() => void runDecision("reverted")}
                disabled={pendingDecision !== null}
                className="inline-flex min-h-11 items-center justify-center gap-2 border border-sheet/30 px-4 text-sm font-semibold outline-none hover:bg-sheet/10 focus-visible:ring-2 focus-visible:ring-coral"
              >
                <RotateCcw aria-hidden="true" className="size-4" />
                {pendingDecision === "reverted" ? "กำลังย้อนกลับ…" : "ย้อนกลับแผนเดิม"}
              </button>
            ) : closed ? (
              <button
                type="button"
                onClick={() => void runDecision("proposed")}
                disabled={pendingDecision !== null}
                className="inline-flex min-h-11 items-center justify-center gap-2 border border-ink/25 bg-sheet px-4 text-sm font-semibold text-ink outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60"
              >
                <RotateCcw aria-hidden="true" className="size-4" />
                {pendingDecision === "proposed" ? "กำลังเปิดข้อเสนอ…" : "พิจารณาข้อเสนอนี้อีกครั้ง"}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void runDecision("dismissed")}
                  disabled={pendingDecision !== null}
                  className="min-h-11 border border-ink/25 px-4 text-sm font-semibold outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {pendingDecision === "dismissed" ? "กำลังบันทึก…" : "คงแผนเดิม"}
                </button>
                <button
                  type="button"
                  onClick={() => void runDecision("accepted")}
                  disabled={pendingDecision !== null}
                  className="inline-flex min-h-11 items-center justify-center gap-2 bg-ink px-4 text-sm font-semibold text-sheet outline-none hover:bg-moss focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Check aria-hidden="true" className="size-4" />
                  {pendingDecision === "accepted" ? "กำลังใช้แผน…" : "ใช้แผนที่ปรับ"}
                </button>
              </>
            )}
          </div>
        </div>
        {decisionError && (
          <p className="mt-3 border-l-4 border-coral bg-coral/10 px-3 py-2 text-sm text-current" role="alert">
            {decisionError}
          </p>
        )}
      </div>
    </section>
  );
}

function PlanView({
  today,
  sessions,
  targets,
  hyroxDay,
  setHyroxDay,
  checkIns,
  completedSessionIds,
  activityActualsBySession,
  onSaveCheckIn,
  morningReadiness,
  adaptiveProposal,
  adaptiveDecision,
  lockedSessionIds,
  onAdaptiveDecision,
  onToggleSessionLock,
}: {
  today: IsoDate;
  sessions: Session[];
  targets: TrainingTargets;
  hyroxDay: HyroxDay;
  setHyroxDay: (day: HyroxDay) => void;
  checkIns: Record<string, CheckIn>;
  completedSessionIds: ReadonlySet<string>;
  activityActualsBySession: ReadonlyMap<string, ActivityActuals>;
  onSaveCheckIn: (sessionId: string, value: CheckIn) => Promise<void>;
  morningReadiness: DailyReadiness | null;
  adaptiveProposal: AdaptivePlanProposal;
  adaptiveDecision: PersistedAdaptivePlan | null;
  lockedSessionIds: ReadonlySet<string>;
  onAdaptiveDecision: (status: AdaptivePlanStatus) => void | Promise<void>;
  onToggleSessionLock: (sessionId: string, locked: boolean) => void;
}) {
  const calendarNow = bangkokNoon(today);
  const phases = getTrainingPhases(calendarNow);
  const races = getRaceCountdowns(calendarNow);
  const weekLabel = formatThaiWeekRange(today, { includeYear: false });
  const activePhaseTitle = phases.find((phase) => phase.status === "active")?.title ?? null;
  const plannedRunCount = sessions.filter(
    (session) =>
      ["easy", "long", "quality", "race"].includes(session.kind)
      && session.prescription.execution === "scheduled",
  ).length;
  const optionalRecoveryCount = sessions.filter(
    (session) =>
      session.kind === "easy"
      && session.prescription.execution === "optional",
  ).length;
  const conditionalLongCount = sessions.filter(
    (session) =>
      session.kind === "long"
      && session.prescription.execution === "optional",
  ).length;
  const plannedHyroxCount = sessions.filter((session) => session.kind === "hyrox").length;

  return (
    <div className="px-5 py-6 sm:px-8 lg:px-10 lg:py-8">
      <div className="max-w-6xl">
        <div className="grid gap-6 border-b border-ink pb-8 xl:grid-cols-[minmax(0,1fr)_22rem] xl:items-end">
          <div>
            <p className="font-display text-xs font-semibold uppercase text-coral">22 weeks · one target</p>
            <h2 className="mt-3 max-w-3xl font-display text-4xl font-semibold text-balance sm:text-5xl">ไม่ซ้อม Sub‑2 ตั้งแต่วันแรก แต่สร้างคนที่วิ่ง Sub‑2 ได้</h2>
          </div>
          <p className="text-base leading-7 text-pretty text-ink/60">แผนจะปลดล็อกทีละช่วงจากข้อมูลจริง ทุกปลายสัปดาห์ระบบจะเสนอว่าจะเพิ่ม คง หรือลดโหลด</p>
        </div>

        <div className="grid divide-y divide-ink/20 border-b border-ink/20">
          {phases.map((phase) => (
            <div key={phase.id} className={cn("grid min-w-0 gap-4 py-6 md:grid-cols-[4rem_10rem_minmax(0,1fr)_auto] md:items-center", phase.status === "upcoming" && "text-ink/45", phase.status === "past" && "text-ink/60")}>
              <span className="font-display text-2xl font-semibold tabular-nums">{phase.number}</span>
              <span className="text-sm tabular-nums">{formatThaiDateRange(phase.startDate, phase.endDate, { month: "short", includeYear: false })}</span>
              <div>
                <p className="font-display text-xl font-semibold">{phase.title}</p>
                <p className="mt-1 text-sm text-pretty">{phase.detail}</p>
              </div>
              <span className={cn("w-fit px-2.5 py-1 text-xs font-medium", phase.status === "active" ? "bg-coral text-ink" : "border border-ink/20")}>
                {phase.status === "active" ? "กำลังฝึก" : phase.status === "past" ? "ผ่านแล้ว" : "ล็อกอยู่"}
              </span>
            </div>
          ))}
        </div>

        <RLRFFramework targets={targets} hyroxDay={hyroxDay} phaseTitle={activePhaseTitle} />

        <section className="mt-10" aria-labelledby="race-ladder-heading">
          <div className="flex items-end justify-between gap-4">
            <div><p className="font-display text-xs font-semibold uppercase text-coral">Race ladder</p><h3 id="race-ladder-heading" className="mt-1 font-display text-2xl font-semibold">สามสนาม สามหน้าที่</h3></div>
            <p className="hidden text-sm text-ink/50 sm:block">จาก benchmark → rehearsal → goal</p>
          </div>
          <div className="mt-4 grid gap-px border border-ink bg-ink xl:grid-cols-3">
            {races.map((race) => (
              <article key={race.id} className="bg-sheet p-5 sm:p-6">
                <div className="flex items-start justify-between gap-3"><span className="bg-coral px-2 py-1 font-display text-xs font-semibold uppercase">{race.role}</span><span className="font-display text-sm font-semibold tabular-nums">{race.status === "today" ? "วันนี้" : race.status === "past" ? `ผ่านมา ${Math.abs(race.daysUntil)} วัน` : `อีก ${race.daysUntil} วัน`}</span></div>
                <p className="mt-6 text-sm text-ink/50">{formatThaiDate(race.date)} · {race.distance}</p>
                <h4 className="mt-1 font-display text-xl font-semibold text-balance">{race.name}</h4>
                <p className="mt-3 text-sm text-pretty text-ink/60">{race.purpose}</p>
              </article>
            ))}
          </div>
        </section>

        <div className="mt-10">
          <div className="flex items-end justify-between gap-4">
            <div><p className="font-display text-xs font-semibold uppercase tabular-nums text-ink/45">{weekLabel}</p><h3 className="mt-1 font-display text-2xl font-semibold">สัปดาห์นี้</h3></div>
            <p className="text-sm tabular-nums text-ink/55">
              วิ่งหลัก {plannedRunCount} ครั้ง
              {conditionalLongCount ? ` · Long conditional ${conditionalLongCount} ครั้ง` : ""}
              {optionalRecoveryCount ? ` · Recovery optional ${optionalRecoveryCount} ครั้ง` : ""}
              {" · "}
              {plannedHyroxCount ? `HYROX ${plannedHyroxCount} ครั้ง` : "พัก HYROX"}
            </p>
          </div>
          <AdaptivePlanReview
            proposal={adaptiveProposal}
            decision={adaptiveDecision}
            onDecision={onAdaptiveDecision}
          />
          {morningReadiness && <MorningPlanDecision readiness={morningReadiness} />}
          <WeekendPlanner sessions={sessions} hyroxDay={hyroxDay} onChange={setHyroxDay} checkIns={checkIns} completedSessionIds={completedSessionIds} />
          <div className="mt-4 divide-y divide-ink/15 border-y border-ink/20">
            {sessions.map((session) => (
              <div key={session.id} className="flex flex-wrap items-center justify-end gap-2 py-1 sm:flex-nowrap sm:gap-3 sm:py-0">
                <div className="min-w-0 basis-full sm:basis-auto sm:flex-1"><SessionRow session={session} complete={completedSessionIds.has(session.id)} isToday={session.plannedFor === today} /></div>
                {session.kind !== "rest"
                  && session.kind !== "hyrox"
                  && session.kind !== "race"
                  && session.plannedFor >= today
                  && !completedSessionIds.has(session.id)
                  && !session.adaptation && (
                    <button
                      type="button"
                      aria-pressed={lockedSessionIds.has(session.id)}
                      aria-label={`${lockedSessionIds.has(session.id) ? "ปลดล็อก" : "ล็อก"} ${session.title}`}
                      onClick={() => onToggleSessionLock(session.id, !lockedSessionIds.has(session.id))}
                      className={cn(
                        "grid size-11 shrink-0 place-items-center border outline-none focus-visible:ring-2 focus-visible:ring-coral",
                        lockedSessionIds.has(session.id)
                          ? "border-ink bg-ink text-sheet hover:bg-moss"
                          : "border-ink/20 bg-sheet text-ink/55 hover:bg-fog hover:text-ink",
                      )}
                    >
                      {lockedSessionIds.has(session.id)
                        ? <LockKeyhole aria-hidden="true" className="size-4" />
                        : <UnlockKeyhole aria-hidden="true" className="size-4" />}
                    </button>
                  )}
                {(session.kind === "hyrox" || session.kind === "race") && session.plannedFor >= today && (
                  <div
                    className="grid size-11 shrink-0 place-items-center border border-ink/20 bg-fog text-ink/45"
                    aria-label={`${session.title} ล็อกโดยโครงสร้างแผน`}
                    title="ล็อกโดยโครงสร้างแผน"
                  >
                    <LockKeyhole aria-hidden="true" className="size-4" />
                  </div>
                )}
                {session.kind !== "rest" && session.plannedFor <= today && (
                  <CheckInDialog session={session} existing={checkIns[session.id]} objectiveActuals={activityActualsBySession.get(session.id)} onSave={(value) => onSaveCheckIn(session.id, value)}>
                    <button type="button" className="grid size-11 shrink-0 place-items-center border border-ink/20 bg-sheet outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral" aria-label={`เช็กอิน ${session.title}`}>
                      <Plus aria-hidden="true" className="size-5" />
                    </button>
                  </CheckInDialog>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

type ProfileViewProps = {
  today: IsoDate;
  metrics: AthleteMetrics;
  onSaveThreshold: (metrics: AthleteMetrics) => Promise<void>;
  onSaveBenchmark: (metrics: AthleteMetrics) => Promise<void>;
  targets: TrainingTargets;
  stravaConnection: StravaConnection | null;
  stravaAnalysisStats: StravaAnalysisStats;
  stravaOperation: StravaOperation;
  stravaError: string;
  onConnectStrava: () => Promise<void>;
  onSyncStrava: () => Promise<StravaSyncResult>;
  onDisconnectStrava: () => Promise<void>;
  onOpenActivities: () => void;
  onSignOut?: () => void;
};

function ProfileView({
  today,
  metrics,
  onSaveThreshold,
  onSaveBenchmark,
  targets,
  stravaConnection,
  stravaAnalysisStats,
  stravaOperation,
  stravaError,
  onConnectStrava,
  onSyncStrava,
  onDisconnectStrava,
  onOpenActivities,
  onSignOut,
}: ProfileViewProps) {
  const measuredDate = isIsoDate(metrics.measuredAt) ? metrics.measuredAt : null;
  const daysOld = measuredDate ? Math.max(0, differenceInIsoDateDays(measuredDate, today)) : 0;
  const freshnessLabel = daysOld <= 42 ? "ยังใช้เป็น baseline ได้" : "ควรทบทวนหรือทดสอบใหม่";
  const formattedMeasuredDate = measuredDate ? formatThaiDate(measuredDate) : metrics.measuredAt;
  const wattsPerKg = metrics.weightKg > 0 ? metrics.ltPower / metrics.weightKg : 0;
  const profileRaces = getRaceCountdowns(bangkokNoon(today));
  const facts = [
    ["อายุ", "31 ปี"], ["เพศ", "ชาย"], ["ส่วนสูง / น้ำหนัก", `176 ซม. / ${metrics.weightKg} กก.`], ["VO₂Max", `${metrics.vo2Max}`],
    ["HRmax", `${metrics.hrMax} bpm`], ["LTHR", `${metrics.ltHr} bpm`], ["LT Pace", `${formatPace(metrics.ltPaceSeconds)} /กม.`], ["LT Power", `${metrics.ltPower} W · ${wattsPerKg.toFixed(2)} W/kg`], ["อุปกรณ์", "Forerunner 965 + HRM 600"],
    ["ข้อจำกัด", "งานหนัก 2–3 วัน/สัปดาห์"],
  ];
  return (
    <div className="px-5 py-6 sm:px-8 lg:px-10 lg:py-8">
      <div className="max-w-5xl">
        {onSignOut && (
          <div className="mb-5 flex items-center justify-between gap-4 border-b border-ink/20 pb-5 sm:hidden">
            <div>
              <p className="font-display text-xs font-semibold uppercase text-ink/45">บัญชีผู้ใช้</p>
              <p className="mt-1 text-sm font-medium">ข้อมูลซิงก์กับ Supabase</p>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex min-h-11 items-center gap-2 border border-ink/25 bg-sheet px-4 text-sm font-semibold outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral"
            >
              <LogOut aria-hidden="true" className="size-4" />
              ออกจากระบบ
            </button>
          </div>
        )}
        <section className="grid grid-cols-2 gap-px border border-ink bg-ink lg:grid-cols-4">
          {facts.map(([label, value]) => <div key={label} className="min-w-0 bg-sheet p-4 sm:p-5"><p className="text-xs text-ink/45">{label}</p><p className="mt-2 break-words font-display text-base font-semibold tabular-nums sm:text-lg">{value}</p></div>)}
        </section>
        <ConnectionsPanel
          connection={stravaConnection}
          analysisStats={stravaAnalysisStats}
          operation={stravaOperation}
          error={stravaError}
          onConnect={onConnectStrava}
          onSync={onSyncStrava}
          onDisconnect={onDisconnectStrava}
          onOpenActivities={onOpenActivities}
        />
        <section className="mt-8" aria-labelledby="profile-races-heading">
          <div><p className="font-display text-xs font-semibold uppercase text-coral">2026 race calendar</p><h2 id="profile-races-heading" className="mt-1 font-display text-2xl font-semibold">สนามระหว่างทาง</h2></div>
          <div className="mt-4 divide-y divide-ink/15 border-y border-ink/20">
            {profileRaces.map((race, index) => (
              <div key={race.id} className="grid min-w-0 gap-3 py-5 md:grid-cols-[6rem_9rem_minmax(0,1fr)_auto] md:items-center">
                <span className="font-display text-xl font-semibold tabular-nums">{String(index + 1).padStart(2, "0")}</span>
                <div><p className="text-sm font-medium tabular-nums">{formatThaiDate(race.date)}</p><p className="text-xs text-ink/45">{race.distance}</p></div>
                <div><p className="font-display text-lg font-semibold">{race.name}</p><p className="text-sm text-ink/50">{race.purpose}</p></div>
                <span className={cn("w-fit px-2.5 py-1 text-xs font-medium", race.role === "Race A" ? "bg-coral text-ink" : "border border-ink/20")}>{race.role}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-8 grid gap-6 lg:grid-cols-2">
          <div className="min-w-0 border border-ink bg-sheet p-6 sm:p-8">
            <p className="font-display text-xs font-semibold uppercase text-coral">Primary goal</p>
            <h2 className="mt-3 break-words font-display text-3xl font-semibold">Bangsaen21 Sub‑2</h2>
            <p className="mt-2 text-sm text-ink/55">20 ธันวาคม 2026 · A Race</p>
            <div className="mt-8 flex items-end justify-between border-t border-ink/15 pt-5"><span className="text-sm">เป้าหมายเวลา</span><strong className="font-display text-3xl font-semibold tabular-nums">1:59:59</strong></div>
          </div>
          <div className="min-w-0 border border-ink/20 bg-moss p-6 text-sheet sm:p-8">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-display text-xs font-semibold uppercase text-coral">Data freshness</p>
                <h2 className="mt-3 font-display text-2xl font-semibold text-balance">Threshold ล่าสุด {formattedMeasuredDate}</h2>
              </div>
              <span className="shrink-0 border border-sheet/20 px-2 py-1 text-xs tabular-nums text-sheet/70">{daysOld} วัน</span>
            </div>
            <p className="mt-3 text-sm leading-6 text-pretty text-sheet/65">{freshnessLabel} · แหล่งข้อมูล {metrics.source}</p>
            <div className="mt-5 grid grid-cols-2 gap-px bg-sheet/20 text-sm">
              <div className="bg-moss p-3"><span className="block text-xs text-sheet/45">Easy HR</span><strong className="mt-1 block font-display tabular-nums">{targets.easyHrLow}–{targets.easyHrHigh}</strong></div>
              <div className="bg-moss p-3"><span className="block text-xs text-sheet/45">Easy power</span><strong className="mt-1 block font-display tabular-nums">{targets.easyPowerLow}–{targets.easyPowerHigh} W</strong></div>
              <div className="col-span-2 bg-moss p-3"><span className="block text-xs text-sheet/45">LT reference</span><strong className="mt-1 block font-display tabular-nums">{formatPace(metrics.ltPaceSeconds)}/กม. · {metrics.ltHr} bpm · {metrics.ltPower} W</strong></div>
            </div>
            <ThresholdDialog metrics={metrics} onSave={onSaveThreshold}>
              <button type="button" className="mt-6 min-h-12 w-full bg-coral px-4 font-display text-sm font-semibold text-ink outline-none hover:bg-coral/90 focus-visible:ring-2 focus-visible:ring-sheet">อัปเดต Threshold</button>
            </ThresholdDialog>
          </div>
        </section>

        <section className="mt-6 grid border border-ink bg-sheet xl:grid-cols-[minmax(0,0.72fr)_minmax(0,1.28fr)]" aria-labelledby="vdot-heading">
          <div className="border-b border-ink p-6 sm:p-8 xl:border-b-0 xl:border-r">
            <p className="font-display text-xs font-semibold uppercase text-coral">Performance layer</p>
            <h2 id="vdot-heading" className="mt-2 font-display text-3xl font-semibold text-balance">VDOT-style training pace</h2>
            <p className="mt-3 text-sm leading-6 text-pretty text-ink/55">คำนวณจากผลแข่งหรือ time trial ล่าสุด แยกจาก Garmin VO₂Max และ Threshold เพื่อไม่ให้เพซซ้อมคลาดเคลื่อน</p>
            <BenchmarkDialog metrics={metrics} onSave={onSaveBenchmark}>
              <button type="button" className="mt-6 min-h-12 bg-ink px-5 font-display text-sm font-semibold text-sheet outline-none hover:bg-moss focus-visible:ring-2 focus-visible:ring-coral">{targets.vdot ? "แก้ไข benchmark" : "เพิ่ม benchmark"}</button>
            </BenchmarkDialog>
          </div>
          {targets.vdot && targets.paces ? (
            <div className="p-6 sm:p-8">
              <div className="flex flex-wrap items-end justify-between gap-3 border-b border-ink/15 pb-5">
                <div><p className="text-xs text-ink/45">VDOT-style</p><strong className="font-display text-5xl font-semibold tabular-nums">{targets.vdot.toFixed(1)}</strong></div>
                <p className="text-right text-xs text-ink/45">{metrics.benchmarkDistanceKm} กม. · {formatDuration(metrics.benchmarkTimeSeconds)}<br />{metrics.benchmarkDate || "ไม่ระบุวันที่"}</p>
              </div>
              <div className="mt-5 grid grid-cols-2 gap-px border border-ink/20 bg-ink/20 sm:grid-cols-4">
                <PaceTarget label="Easy" value={`${formatPace(targets.paces.easySlow)}–${formatPace(targets.paces.easyFast)}`} />
                <PaceTarget label="Marathon" value={formatPace(targets.paces.marathon)} />
                <PaceTarget label="Threshold" value={formatPace(targets.paces.threshold)} />
                <PaceTarget label="Interval" value={formatPace(targets.paces.interval)} />
              </div>
            </div>
          ) : (
            <div className="grid min-h-64 place-items-center p-6 text-center sm:p-8">
              <div className="max-w-md"><Gauge aria-hidden="true" className="mx-auto size-8 text-coral" /><p className="mt-4 font-display text-xl font-semibold">ยังไม่เดา pace จาก VO₂Max</p><p className="mt-2 text-sm leading-6 text-pretty text-ink/50">เพิ่มผล 5K, 10K หรือ Half Marathon ล่าสุด แล้วระบบจะสร้าง pace target ที่เปลี่ยนตาม performance จริง</p></div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function formatIntegrationTime(value: string | null) {
  if (!value) return "ยังไม่เคยซิงก์";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "ยังไม่เคยซิงก์";
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function ConnectionsPanel({
  connection,
  analysisStats,
  operation,
  error,
  onConnect,
  onSync,
  onDisconnect,
  onOpenActivities,
}: {
  connection: StravaConnection | null;
  analysisStats: StravaAnalysisStats;
  operation: StravaOperation;
  error: string;
  onConnect: () => Promise<void>;
  onSync: () => Promise<StravaSyncResult>;
  onDisconnect: () => Promise<void>;
  onOpenActivities: () => void;
}) {
  const busy = operation !== "idle";
  const connected = connection?.status === "connected";

  async function run(action: () => Promise<unknown>, success?: string) {
    try {
      await action();
      if (success) toast.success(success);
    } catch (nextError) {
      toast.error(nextError instanceof Error ? nextError.message : "เชื่อมต่อบริการไม่สำเร็จ");
    }
  }

  async function runSync() {
    try {
      const result = await onSync();
      const analyzed = result.imported + result.updated;
      const details = [
        analyzed > 0 ? `วิเคราะห์ ${analyzed}` : null,
        result.skipped > 0 ? `ข้อมูลเดิม ${result.skipped}` : null,
        result.failed > 0 ? `ไม่สำเร็จ ${result.failed}` : null,
      ].filter(Boolean).join(" · ");
      toast.success(details ? `Strava sync แล้ว · ${details}` : "ข้อมูล Strava เป็นเวอร์ชันล่าสุดแล้ว");
    } catch (nextError) {
      toast.error(nextError instanceof Error ? nextError.message : "ซิงก์ Strava ไม่สำเร็จ");
    }
  }

  return (
    <section className="mt-8 border border-ink bg-sheet" aria-labelledby="connections-heading">
      <div className="grid gap-4 border-b border-ink/20 p-5 sm:p-6 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
        <div>
          <p className="font-display text-xs font-semibold uppercase text-coral">Automatic data</p>
          <h2 id="connections-heading" className="mt-1 font-display text-2xl font-semibold text-balance">
            เชื่อมแหล่งข้อมูลการซ้อม
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-pretty text-ink/55">
            ให้กิจกรรมใหม่เข้ามาวิเคราะห์และปรับตารางเอง โดยไม่ต้อง export FIT ทุกครั้ง
          </p>
        </div>
        <span className="inline-flex min-h-9 w-fit items-center gap-2 border border-ink/20 px-3 text-xs font-medium">
          <ShieldCheck aria-hidden="true" className="size-4 text-moss" />
          Token อยู่ฝั่ง server เท่านั้น
        </span>
      </div>

      <div className="grid gap-px bg-ink/20 lg:grid-cols-2">
        <article className="bg-sheet p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid size-11 shrink-0 place-items-center bg-coral text-ink">
                <Activity aria-hidden="true" className="size-5" />
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-xl font-semibold">Strava</h3>
                <p className="truncate text-xs text-ink/50">
                  {connected ? connection.athleteName : "OAuth · Activity sync"}
                </p>
              </div>
            </div>
            <span className={cn(
              "border px-2.5 py-1 text-xs font-medium",
              connected
                ? "border-moss bg-moss text-sheet"
                : "border-ink/20 bg-fog text-ink/65",
            )}>
              {connected ? "เชื่อมแล้ว" : "ยังไม่เชื่อม"}
            </span>
          </div>

          {connected ? (
            <>
              <dl className="mt-5 grid grid-cols-2 gap-px bg-ink/15 text-sm">
                <div className="bg-fog p-3">
                  <dt className="text-xs text-ink/45">Sync ล่าสุด</dt>
                  <dd className="mt-1 font-medium tabular-nums">{formatIntegrationTime(connection.lastSyncedAt)}</dd>
                </div>
                <div className="bg-fog p-3">
                  <dt className="text-xs text-ink/45">การนำเข้า</dt>
                  <dd className="mt-1 font-medium">
                    {!connection.historyBackfilledAt
                      ? "กำลังเติมประวัติ 90 วัน"
                      : connection.automaticSync
                        ? "Webhook อัตโนมัติ"
                        : "กด Sync เอง"}
                  </dd>
                </div>
              </dl>
              <div className="mt-4 border border-ink/20 bg-fog p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-display text-sm font-semibold">ข้อมูลที่พร้อมใช้กับ Coach</p>
                    <p className="mt-1 text-xs leading-5 text-pretty text-ink/55">
                      คำนวณ pace, HR/Power zone, Easy %, training load และ HR drift แล้ว
                    </p>
                  </div>
                  <strong className="font-display text-3xl font-semibold tabular-nums">
                    {analysisStats.analyzed}
                  </strong>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-px bg-ink/15 text-xs sm:grid-cols-4">
                  <div className="min-w-0 bg-sheet p-3">
                    <dt className="text-ink/45">การวิ่ง</dt>
                    <dd className="mt-1 font-display text-base font-semibold tabular-nums">
                      {analysisStats.runs} · {analysisStats.runDistanceKm.toFixed(1)} กม.
                    </dd>
                  </div>
                  <div className="min-w-0 bg-sheet p-3">
                    <dt className="text-ink/45">Workout อื่น</dt>
                    <dd className="mt-1 font-display text-base font-semibold tabular-nums">
                      {analysisStats.workouts}
                    </dd>
                  </div>
                  <div className="min-w-0 bg-sheet p-3">
                    <dt className="text-ink/45">มี Heart rate</dt>
                    <dd className="mt-1 font-display text-base font-semibold tabular-nums">
                      {analysisStats.withHeartRate}
                    </dd>
                  </div>
                  <div className="min-w-0 bg-sheet p-3">
                    <dt className="text-ink/45">มี Power</dt>
                    <dd className="mt-1 font-display text-base font-semibold tabular-nums">
                      {analysisStats.withPower}
                    </dd>
                  </div>
                </dl>
                <div className="mt-4 flex flex-col gap-3 border-t border-ink/15 pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-pretty text-ink/50">
                    ล่าสุด {analysisStats.latestActivityDate
                      ? formatThaiDate(analysisStats.latestActivityDate)
                      : "ยังไม่มีกิจกรรม"}
                  </p>
                  <button
                    type="button"
                    onClick={onOpenActivities}
                    className="inline-flex min-h-11 items-center justify-center gap-2 bg-coral px-4 font-display text-sm font-semibold text-ink outline-none hover:bg-coral/85 focus-visible:ring-2 focus-visible:ring-ink"
                  >
                    ดูผลวิเคราะห์กิจกรรม
                    <ChevronRight aria-hidden="true" className="size-4" />
                  </button>
                </div>
              </div>
              <div className="mt-5 flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runSync()}
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 bg-ink px-4 font-display text-sm font-semibold text-sheet outline-none hover:bg-moss focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RefreshCw aria-hidden="true" className={cn("size-4", operation === "syncing" && "animate-spin motion-reduce:animate-none")} />
                  {operation === "syncing" ? "กำลังซิงก์…" : "Sync now"}
                </button>
                <AlertDialog.Root>
                  <AlertDialog.Trigger asChild>
                    <button
                      type="button"
                      disabled={busy}
                      className="inline-flex min-h-11 items-center justify-center gap-2 border border-ink/25 px-4 font-display text-sm font-semibold outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Unplug aria-hidden="true" className="size-4" />
                      ยกเลิกการเชื่อม
                    </button>
                  </AlertDialog.Trigger>
                  <AlertDialog.Portal>
                    <AlertDialog.Overlay className="fixed inset-0 z-40 bg-ink/70" />
                    <AlertDialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 border border-ink bg-sheet p-6 shadow-xl outline-none">
                      <AlertDialog.Title className="font-display text-2xl font-semibold text-balance">
                        ยกเลิกการเชื่อม Strava?
                      </AlertDialog.Title>
                      <AlertDialog.Description className="mt-3 text-sm leading-6 text-pretty text-ink/60">
                        ระบบจะหยุดรับกิจกรรมใหม่และเพิกถอน token แต่ข้อมูลที่วิเคราะห์แล้วจะยังอยู่ใน Training log
                      </AlertDialog.Description>
                      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                        <AlertDialog.Cancel className="min-h-11 border border-ink/25 px-4 font-display text-sm font-semibold outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral">
                          กลับ
                        </AlertDialog.Cancel>
                        <AlertDialog.Action
                          onClick={() => void run(onDisconnect, "ยกเลิกการเชื่อม Strava แล้ว")}
                          className="min-h-11 bg-coral px-4 font-display text-sm font-semibold text-ink outline-none hover:bg-coral/80 focus-visible:ring-2 focus-visible:ring-ink"
                        >
                          ยืนยันยกเลิก
                        </AlertDialog.Action>
                      </div>
                    </AlertDialog.Content>
                  </AlertDialog.Portal>
                </AlertDialog.Root>
              </div>
            </>
          ) : (
            <>
              <p className="mt-5 text-sm leading-6 text-pretty text-ink/60">
                กดครั้งเดียวเพื่ออนุญาตอ่านกิจกรรมทั้งหมด รวมกิจกรรมแบบ Only You แล้วระบบจะนำเข้าประวัติช่วงล่าสุดให้
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(onConnect)}
                className="mt-5 inline-flex min-h-11 w-full items-center justify-center gap-2 bg-coral px-5 font-display text-sm font-semibold text-ink outline-none hover:bg-coral/85 focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-50"
              >
                {operation === "connecting"
                  ? <RefreshCw aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
                  : <Link2 aria-hidden="true" className="size-4" />}
                {operation === "connecting" ? "กำลังไป Strava…" : "Connect with Strava"}
              </button>
            </>
          )}

          {error && (
            <p role="alert" className="mt-4 border-l-4 border-coral bg-coral/10 px-4 py-3 text-sm leading-6 text-pretty">
              {error}
            </p>
          )}
        </article>

        <article className="bg-fog p-5 sm:p-6">
          <div className="flex items-center gap-3">
            <span className="grid size-11 shrink-0 place-items-center border border-ink bg-sheet">
              <Cloud aria-hidden="true" className="size-5" />
            </span>
            <div>
              <h3 className="font-display text-xl font-semibold">Garmin Connect</h3>
              <p className="text-xs text-ink/50">เส้นทางที่ใช้ได้ตอนนี้</p>
            </div>
          </div>
          <div className="mt-5 border-l-4 border-moss bg-sheet px-4 py-3">
            <p className="font-display text-sm font-semibold">Garmin → Strava → แอปนี้</p>
            <p className="mt-1 text-xs leading-5 text-pretty text-ink/55">
              เปิด auto-share จาก Garmin Connect ไป Strava แล้วกิจกรรมจะเข้าระบบผ่าน webhook โดยไม่ต้องเปิดคอม
            </p>
          </div>
          <p className="mt-4 text-sm leading-6 text-pretty text-ink/60">
            Garmin API โดยตรงต้องสมัครและผ่านการอนุมัติจาก Garmin Developer Program จึงไม่ใช่ key ส่วนตัวที่เปิดใช้ได้ทันที
          </p>
          <p className="mt-4 border-t border-ink/15 pt-4 text-xs leading-5 text-pretty text-ink/50">
            Training Readiness, Sleep Score และ Body Battery ไม่ได้มากับ Strava; ตอนนี้ยังใช้ภาพ Garmin หรือกรอกเช้าแยกตามเดิม
          </p>
        </article>
      </div>
    </section>
  );
}

function PaceTarget({ label, value }: { label: string; value: string }) {
  return <div className="bg-sheet p-4"><p className="text-xs text-ink/45">{label}</p><p className="mt-2 font-display text-lg font-semibold tabular-nums">{value}</p><p className="text-xs text-ink/40">นาที/กม.</p></div>;
}

const dialogInputClass = "min-h-12 border border-ink/25 bg-transparent px-3 text-base tabular-nums outline-none focus:border-ink focus:ring-2 focus:ring-coral";

function ThresholdDialog({ metrics, onSave, children }: { metrics: AthleteMetrics; onSave: (metrics: AthleteMetrics) => Promise<void>; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [measuredAt, setMeasuredAt] = useState(metrics.measuredAt);
  const [source, setSource] = useState(metrics.source);
  const [vo2Max, setVo2Max] = useState(String(metrics.vo2Max));
  const [hrMax, setHrMax] = useState(String(metrics.hrMax));
  const [ltHr, setLtHr] = useState(String(metrics.ltHr));
  const [ltPace, setLtPace] = useState(formatPace(metrics.ltPaceSeconds));
  const [ltPower, setLtPower] = useState(String(metrics.ltPower));
  const [weightKg, setWeightKg] = useState(String(metrics.weightKg));
  const [vt1Hr, setVt1Hr] = useState(metrics.vt1Hr ? String(metrics.vt1Hr) : "");
  const [vt1Pace, setVt1Pace] = useState(metrics.vt1PaceSeconds ? formatPace(metrics.vt1PaceSeconds) : "");
  const [vt2Hr, setVt2Hr] = useState(metrics.vt2Hr ? String(metrics.vt2Hr) : "");
  const [vt2Pace, setVt2Pace] = useState(metrics.vt2PaceSeconds ? formatPace(metrics.vt2PaceSeconds) : "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  function resetDraft() {
    setMeasuredAt(metrics.measuredAt);
    setSource(metrics.source);
    setVo2Max(String(metrics.vo2Max));
    setHrMax(String(metrics.hrMax));
    setLtHr(String(metrics.ltHr));
    setLtPace(formatPace(metrics.ltPaceSeconds));
    setLtPower(String(metrics.ltPower));
    setWeightKg(String(metrics.weightKg));
    setVt1Hr(metrics.vt1Hr ? String(metrics.vt1Hr) : "");
    setVt1Pace(metrics.vt1PaceSeconds ? formatPace(metrics.vt1PaceSeconds) : "");
    setVt2Hr(metrics.vt2Hr ? String(metrics.vt2Hr) : "");
    setVt2Pace(metrics.vt2PaceSeconds ? formatPace(metrics.vt2PaceSeconds) : "");
    setError("");
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const parsedVo2 = Number(vo2Max);
    const parsedHrMax = Number(hrMax);
    const parsedLtHr = Number(ltHr);
    const parsedLtPace = parsePace(ltPace);
    const parsedPower = Number(ltPower);
    const parsedWeight = Number(weightKg);
    const parsedVt1Hr = vt1Hr.trim() ? Number(vt1Hr) : undefined;
    const parsedVt2Hr = vt2Hr.trim() ? Number(vt2Hr) : undefined;
    const parsedVt1Pace = vt1Pace.trim() ? parsePace(vt1Pace) : undefined;
    const parsedVt2Pace = vt2Pace.trim() ? parsePace(vt2Pace) : undefined;
    if (!measuredAt || parsedVo2 < 10 || parsedVo2 > 100 || parsedHrMax < 100 || parsedHrMax > 240 || parsedLtHr < 100 || parsedLtHr > parsedHrMax || !parsedLtPace || parsedPower <= 0 || parsedWeight <= 0 || (parsedVt1Hr !== undefined && (parsedVt1Hr < 80 || parsedVt1Hr > parsedHrMax)) || (parsedVt2Hr !== undefined && (parsedVt2Hr < 80 || parsedVt2Hr > parsedHrMax)) || (vt1Pace.trim() && !parsedVt1Pace) || (vt2Pace.trim() && !parsedVt2Pace)) {
      setError("ตรวจรูปแบบและช่วงของข้อมูลอีกครั้ง โดยกรอก pace เป็น นาที:วินาที เช่น 5:53");
      return;
    }
    const nextMetrics: AthleteMetrics = {
      ...metrics,
      measuredAt,
      source,
      vo2Max: parsedVo2,
      hrMax: parsedHrMax,
      ltHr: parsedLtHr,
      ltPaceSeconds: parsedLtPace,
      ltPower: parsedPower,
      weightKg: parsedWeight,
      vt1Hr: parsedVt1Hr,
      vt1PaceSeconds: parsedVt1Pace || undefined,
      vt2Hr: parsedVt2Hr,
      vt2PaceSeconds: parsedVt2Pace || undefined,
    };
    setSaving(true);
    try {
      await onSave(nextMetrics);
      setError("");
      setOpen(false);
      toast.success("บันทึก Threshold ขึ้น cloud และคำนวณ target ใหม่แล้ว");
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "บันทึก Threshold ไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => { if (nextOpen) resetDraft(); setOpen(nextOpen); }}>
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto border border-ink bg-sheet p-6 shadow-xl outline-none sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <div><Dialog.Description className="font-display text-xs font-semibold uppercase text-coral">Source of truth</Dialog.Description><Dialog.Title className="mt-1 font-display text-2xl font-semibold text-balance">อัปเดต Physiology & Threshold</Dialog.Title></div>
            <Dialog.Close className="grid size-11 shrink-0 place-items-center border border-ink/20 outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral" aria-label="ปิด"><X aria-hidden="true" className="size-5" /></Dialog.Close>
          </div>
          <p className="mt-3 text-sm leading-6 text-pretty text-ink/55">ค่าที่บันทึกจะคำนวณ HR/Power target และตารางสัปดาห์นี้ใหม่ทันที หากมี CPET ใส่ VT1/VT2 เพิ่มได้ด้านล่าง</p>
          <form onSubmit={handleSubmit} className="mt-7 grid gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="grid gap-2 text-sm font-medium">วันที่วัด<input type="date" required value={measuredAt} onChange={(event) => setMeasuredAt(event.target.value)} className={dialogInputClass} /></label>
              <label className="grid gap-2 text-sm font-medium">แหล่งข้อมูล<select value={source} onChange={(event) => setSource(event.target.value)} className={dialogInputClass}><option>Garmin Threshold</option><option>CPET</option><option>Field test</option><option>Race estimate</option></select></label>
              <label className="grid gap-2 text-sm font-medium">VO₂Max<input type="number" min="10" max="100" step="0.1" value={vo2Max} onChange={(event) => setVo2Max(event.target.value)} className={dialogInputClass} /></label>
              <label className="grid gap-2 text-sm font-medium">HRmax (bpm)<input type="number" min="100" max="240" value={hrMax} onChange={(event) => setHrMax(event.target.value)} className={dialogInputClass} /></label>
              <label className="grid gap-2 text-sm font-medium">LTHR (bpm)<input type="number" min="100" max="240" value={ltHr} onChange={(event) => setLtHr(event.target.value)} className={dialogInputClass} /></label>
              <label className="grid gap-2 text-sm font-medium">LT pace (นาที/กม.)<input type="text" inputMode="numeric" value={ltPace} onChange={(event) => setLtPace(event.target.value)} className={dialogInputClass} placeholder="5:53" /></label>
              <label className="grid gap-2 text-sm font-medium">LT power (W)<input type="number" min="1" value={ltPower} onChange={(event) => setLtPower(event.target.value)} className={dialogInputClass} /></label>
              <label className="grid gap-2 text-sm font-medium">น้ำหนัก (กก.)<input type="number" min="1" step="0.1" value={weightKg} onChange={(event) => setWeightKg(event.target.value)} className={dialogInputClass} /></label>
            </div>
            <details className="border border-ink/20 bg-fog p-4">
              <summary className="min-h-11 cursor-pointer font-display text-sm font-semibold">ค่าจาก CPET · VT1 / VT2 (ไม่บังคับ)</summary>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <label className="grid gap-2 text-sm font-medium">VT1 HR<input type="number" min="80" max="240" value={vt1Hr} onChange={(event) => setVt1Hr(event.target.value)} className={dialogInputClass} placeholder="เช่น 165" /></label>
                <label className="grid gap-2 text-sm font-medium">VT1 pace<input type="text" inputMode="numeric" value={vt1Pace} onChange={(event) => setVt1Pace(event.target.value)} className={dialogInputClass} placeholder="เช่น 6:40" /></label>
                <label className="grid gap-2 text-sm font-medium">VT2 HR<input type="number" min="80" max="240" value={vt2Hr} onChange={(event) => setVt2Hr(event.target.value)} className={dialogInputClass} placeholder="เช่น 192" /></label>
                <label className="grid gap-2 text-sm font-medium">VT2 pace<input type="text" inputMode="numeric" value={vt2Pace} onChange={(event) => setVt2Pace(event.target.value)} className={dialogInputClass} placeholder="เช่น 5:53" /></label>
              </div>
            </details>
            {error && <p role="alert" className="border-l-4 border-coral bg-coral/10 px-4 py-3 text-sm text-ink">{error}</p>}
            <button type="submit" disabled={saving} className="min-h-12 bg-ink px-5 font-display text-sm font-semibold text-sheet outline-none hover:bg-moss focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60">{saving ? "กำลังบันทึก…" : "บันทึกและคำนวณใหม่"}</button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function BenchmarkDialog({ metrics, onSave, children }: { metrics: AthleteMetrics; onSave: (metrics: AthleteMetrics) => Promise<void>; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [distance, setDistance] = useState(metrics.benchmarkDistanceKm ? String(metrics.benchmarkDistanceKm) : "10");
  const [time, setTime] = useState(formatDuration(metrics.benchmarkTimeSeconds));
  const [date, setDate] = useState(metrics.benchmarkDate || "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const parsedDistance = Number(distance);
  const parsedTime = parseDuration(time);
  const previewVdot = calculateVdot(parsedDistance, parsedTime || undefined);

  function resetDraft() {
    setDistance(metrics.benchmarkDistanceKm ? String(metrics.benchmarkDistanceKm) : "10");
    setTime(formatDuration(metrics.benchmarkTimeSeconds));
    setDate(metrics.benchmarkDate || "");
    setError("");
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!parsedDistance || parsedDistance <= 0 || parsedDistance > 100 || !parsedTime || !previewVdot || previewVdot < 10 || previewVdot > 100) {
      setError("กรอกระยะและเวลาให้ถูกต้อง เช่น 10 กม. ในเวลา 59:30");
      return;
    }
    setSaving(true);
    try {
      await onSave({ ...metrics, benchmarkDistanceKm: parsedDistance, benchmarkTimeSeconds: parsedTime, benchmarkDate: date || undefined });
      setError("");
      setOpen(false);
      toast.success("บันทึก benchmark และสร้าง VDOT-style training pace ใหม่แล้ว");
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "บันทึก benchmark ไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  async function clearBenchmark() {
    setSaving(true);
    try {
      await onSave({ ...metrics, benchmarkDistanceKm: undefined, benchmarkTimeSeconds: undefined, benchmarkDate: undefined });
      setTime("");
      setDate("");
      setOpen(false);
      toast.success("ลบ benchmark แล้ว");
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "ลบ benchmark ไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => { if (nextOpen) resetDraft(); setOpen(nextOpen); }}>
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto border border-ink bg-sheet p-6 shadow-xl outline-none sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <div><Dialog.Description className="font-display text-xs font-semibold uppercase text-coral">Performance input</Dialog.Description><Dialog.Title className="mt-1 font-display text-2xl font-semibold text-balance">เพิ่มผลแข่งหรือ Time trial</Dialog.Title></div>
            <Dialog.Close className="grid size-11 shrink-0 place-items-center border border-ink/20 outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral" aria-label="ปิด"><X aria-hidden="true" className="size-5" /></Dialog.Close>
          </div>
          <p className="mt-3 text-sm leading-6 text-pretty text-ink/55">ใช้ effort ที่ทำเต็มความสามารถและเป็นข้อมูลล่าสุด เช่น 5K, 10K หรือ Half Marathon ไม่ใช้ Garmin VO₂Max แทนผลเวลา</p>
          <form onSubmit={handleSubmit} className="mt-7 grid gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="grid gap-2 text-sm font-medium">ระยะ (กม.)<input type="number" min="0.1" max="100" step="0.1" value={distance} onChange={(event) => setDistance(event.target.value)} className={dialogInputClass} /></label>
              <label className="grid gap-2 text-sm font-medium">เวลา (นาที:วินาที)<input type="text" inputMode="numeric" value={time} onChange={(event) => setTime(event.target.value)} className={dialogInputClass} placeholder="59:30 หรือ 1:59:59" /></label>
            </div>
            <label className="grid gap-2 text-sm font-medium">วันที่ทดสอบ (ไม่บังคับ)<input type="date" value={date} onChange={(event) => setDate(event.target.value)} className={dialogInputClass} /></label>
            <div className="border border-ink/20 bg-fog p-4" aria-live="polite">
              <p className="text-xs text-ink/45">ตัวอย่างผลคำนวณ</p>
              <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{previewVdot ? `VDOT-style ${previewVdot.toFixed(1)}` : "รอระยะและเวลา"}</p>
            </div>
            {error && <p role="alert" className="border-l-4 border-coral bg-coral/10 px-4 py-3 text-sm text-ink">{error}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              {metrics.benchmarkTimeSeconds && (
                <AlertDialog.Root>
                  <AlertDialog.Trigger asChild>
                    <button type="button" disabled={saving} className="min-h-12 border border-ink/25 px-5 font-display text-sm font-semibold outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60">ลบ benchmark</button>
                  </AlertDialog.Trigger>
                  <AlertDialog.Portal>
                    <AlertDialog.Overlay className="fixed inset-0 z-50 bg-ink/70" />
                    <AlertDialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto border border-ink bg-sheet p-6 shadow-xl outline-none sm:p-8">
                      <AlertDialog.Title className="font-display text-2xl font-semibold text-balance">ลบ benchmark นี้?</AlertDialog.Title>
                      <AlertDialog.Description className="mt-3 text-sm leading-6 text-pretty text-ink/60">VDOT-style pace จะถูกล้างออกจากโปรไฟล์บน cloud แต่ข้อมูล Threshold และ check-in จะไม่เปลี่ยน</AlertDialog.Description>
                      <div className="mt-7 grid gap-3 sm:grid-cols-2">
                        <AlertDialog.Cancel className="min-h-12 border border-ink/25 px-5 font-display text-sm font-semibold outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral">ยกเลิก</AlertDialog.Cancel>
                        <AlertDialog.Action onClick={() => void clearBenchmark()} className="min-h-12 bg-coral px-5 font-display text-sm font-semibold text-ink outline-none hover:bg-coral/90 focus-visible:ring-2 focus-visible:ring-ink">ยืนยันการลบ</AlertDialog.Action>
                      </div>
                    </AlertDialog.Content>
                  </AlertDialog.Portal>
                </AlertDialog.Root>
              )}
              <button type="submit" disabled={saving} className={cn("min-h-12 bg-ink px-5 font-display text-sm font-semibold text-sheet outline-none hover:bg-moss focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60", !metrics.benchmarkTimeSeconds && "sm:col-span-2")}>{saving ? "กำลังบันทึก…" : "บันทึกและสร้าง pace"}</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CheckInDialog({
  session,
  existing,
  objectiveActuals,
  onSave,
  children,
}: {
  session: Session;
  existing?: CheckIn;
  objectiveActuals?: ActivityActuals;
  onSave: (value: CheckIn) => Promise<void>;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [rpe, setRpe] = useState(existing?.rpe ?? 3);
  const [soreness, setSoreness] = useState(existing?.soreness ?? 1);
  const [sleep, setSleep] = useState(existing?.sleep ?? "7");
  const [pain, setPain] = useState(existing?.pain ?? false);
  const [note, setNote] = useState(existing?.note ?? "");
  const suggestedMinutes = session.detail.match(/\d+/)?.[0] ?? "";
  const [actualMinutes, setActualMinutes] = useState(existing?.actualMinutes ?? objectiveActuals?.minutes ?? suggestedMinutes);
  const [distanceKm, setDistanceKm] = useState(existing?.distanceKm ?? objectiveActuals?.distanceKm ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function resetDraft() {
    setRpe(existing?.rpe ?? 3);
    setSoreness(existing?.soreness ?? 1);
    setSleep(existing?.sleep ?? "7");
    setPain(existing?.pain ?? false);
    setNote(existing?.note ?? "");
    setActualMinutes(existing?.actualMinutes ?? objectiveActuals?.minutes ?? suggestedMinutes);
    setDistanceKm(existing?.distanceKm ?? objectiveActuals?.distanceKm ?? "");
    setError("");
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await onSave({
        sessionId: session.id,
        plannedFor: session.plannedFor,
        workoutKind: session.kind,
        rpe,
        soreness,
        sleep,
        pain,
        note,
        actualMinutes,
        distanceKm,
        completedAt: new Date().toISOString(),
      });
      setOpen(false);
      toast.success("บันทึก check‑in ขึ้น cloud แล้ว");
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "บันทึก check-in ไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) resetDraft();
        setOpen(nextOpen);
      }}
    >
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto border border-ink bg-sheet p-6 shadow-xl outline-none sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <div><Dialog.Description className="font-display text-xs font-semibold uppercase text-coral">Post-session check‑in · {formatThaiWeekdayDate(session.plannedFor, { weekday: "short" })}</Dialog.Description><Dialog.Title className="mt-1 font-display text-2xl font-semibold text-balance">{session.title}</Dialog.Title></div>
            <Dialog.Close className="grid size-11 shrink-0 place-items-center border border-ink/20 outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral" aria-label="ปิด"><X aria-hidden="true" className="size-5" /></Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="mt-7 grid gap-6">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="grid gap-2 text-sm font-medium">เวลาจริง (นาที)<input type="number" min="0" max="300" step="1" value={actualMinutes} onChange={(event) => setActualMinutes(event.target.value)} className="min-h-12 border border-ink/25 bg-transparent px-3 text-base tabular-nums outline-none focus:border-ink focus:ring-2 focus:ring-coral" /></label>
              <label className="grid gap-2 text-sm font-medium">ระยะจริง (กม.)<input type="number" min="0" max="100" step="0.01" value={distanceKm} onChange={(event) => setDistanceKm(event.target.value)} className="min-h-12 border border-ink/25 bg-transparent px-3 text-base tabular-nums outline-none focus:border-ink focus:ring-2 focus:ring-coral" placeholder="ไม่บังคับ" /></label>
            </div>
            <RangeField label="RPE" value={rpe} min={1} max={10} hint="1 สบายมาก · 10 เต็มกำลัง" onChange={setRpe} />
            <RangeField label="อาการล้ากล้ามเนื้อ" value={soreness} min={0} max={5} hint="0 ไม่ล้า · 5 รบกวนการเคลื่อนไหว" onChange={setSoreness} />
            <label className="grid gap-2 text-sm font-medium">เมื่อคืนได้นอนกี่ชั่วโมง<input type="number" min="0" max="14" step="0.5" value={sleep} onChange={(event) => setSleep(event.target.value)} className="min-h-12 border border-ink/25 bg-transparent px-3 text-base tabular-nums outline-none focus:border-ink focus:ring-2 focus:ring-coral" /></label>
            <label className="flex min-h-12 cursor-pointer items-center gap-3 border border-ink/20 px-3"><input type="checkbox" checked={pain} onChange={(event) => setPain(event.target.checked)} className="size-5 accent-coral" /><span className="text-sm font-medium">มีอาการเจ็บเฉพาะจุด</span></label>
            {pain && <label className="grid gap-2 text-sm font-medium">เจ็บตรงไหน<textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3} className="border border-ink/25 bg-transparent p-3 text-base outline-none focus:border-ink focus:ring-2 focus:ring-coral" placeholder="เช่น เอ็นร้อยหวายขวาตึงตอนเริ่มวิ่ง" /></label>}
            {error && <p role="alert" className="border-l-4 border-coral bg-coral/10 px-4 py-3 text-sm text-ink">{error}</p>}
            <button type="submit" disabled={saving} className="min-h-12 bg-ink px-5 font-display text-sm font-semibold text-sheet outline-none hover:bg-moss focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60">{saving ? "กำลังบันทึก…" : "บันทึกการซ้อม"}</button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RangeField({ label, value, min, max, hint, onChange }: { label: string; value: number; min: number; max: number; hint: string; onChange: (value: number) => void }) {
  return (
    <label className="grid gap-2 text-sm font-medium">
      <span className="flex items-center justify-between"><span>{label}</span><strong className="font-display text-2xl font-semibold tabular-nums">{value}</strong></span>
      <input type="range" min={min} max={max} value={value} onChange={(event) => onChange(Number(event.target.value))} className="min-h-11 w-full accent-coral" />
      <span className="text-xs font-normal text-ink/45">{hint}</span>
    </label>
  );
}

export default App;

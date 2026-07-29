import type { ActivityRecord } from "../types/activity";
import type { DailyReadiness } from "../types/readiness";
import type { AthleteMetrics, CheckIn, WorkoutKind } from "../types/training";
import {
  addIsoDateDays,
  differenceInIsoDateDays,
  isIsoDate,
  startOfIsoWeek,
  type IsoDate,
} from "./training-calendar";
import type { PlannedSession, SessionPrescription } from "./training-plan";

export const ADAPTIVE_PLAN_ENGINE_VERSION = "adaptive-plan-v1";

export type AdaptiveDecision =
  | "reduce"
  | "deintensify"
  | "progress"
  | "skip";

export type AdaptiveReasonCode =
  | "pain"
  | "illness"
  | "low_readiness"
  | "fatigue"
  | "high_activity_load"
  | "easy_too_hard"
  | "hard_day_spacing"
  | "responding_well";

export type AdaptiveReason = {
  code: AdaptiveReasonCode;
  message: string;
  evidence?: Record<string, string | number | boolean | null>;
};

export type AdaptivePlanChange = {
  sessionId: string;
  plannedFor: IsoDate;
  title: string;
  decision: AdaptiveDecision;
  before: SessionPrescription;
  after: SessionPrescription;
  reasons: AdaptiveReason[];
};

export type AdaptivePlanProposal = {
  recommendationKey: string;
  weekStart: IsoDate;
  horizonEnd: IsoDate;
  engineVersion: typeof ADAPTIVE_PLAN_ENGINE_VERSION;
  baseFingerprint: string;
  inputFingerprint: string;
  confidence: number;
  actionable: boolean;
  safetyLocked: boolean;
  title: string;
  summary: string;
  reasons: AdaptiveReason[];
  changes: AdaptivePlanChange[];
  sourceActivityIds: string[];
  missingInputs: string[];
  ignoredPastSessionIds: string[];
};

export type AdaptivePlanStatus = "proposed" | "accepted" | "dismissed" | "reverted";

export type PersistedAdaptivePlan = {
  id: string;
  status: AdaptivePlanStatus;
  proposal: AdaptivePlanProposal;
  createdAt: string;
  updatedAt: string;
  acceptedAt?: string | null;
  dismissedAt?: string | null;
  revertedAt?: string | null;
};

export type AdaptiveSession = PlannedSession & {
  adaptation?: {
    recommendationKey: string;
    decision: AdaptiveDecision;
    before: SessionPrescription;
    reasons: AdaptiveReason[];
  };
};

export type BuildAdaptivePlanOptions = {
  sessions: readonly PlannedSession[];
  activities: readonly ActivityRecord[];
  checkIns: Readonly<Record<string, CheckIn>> | readonly CheckIn[];
  readinessHistory: readonly DailyReadiness[];
  metrics: AthleteMetrics;
  today: IsoDate;
  lockedSessionIds?: readonly string[];
};

type MutableChange = {
  session: PlannedSession;
  decision: AdaptiveDecision;
  after: SessionPrescription;
  reasons: AdaptiveReason[];
};

const HARD_KINDS = new Set<WorkoutKind>(["quality", "hyrox", "race"]);
const RUN_KINDS = new Set<WorkoutKind>(["easy", "quality", "long"]);

function clonePrescription(value: SessionPrescription): SessionPrescription {
  return {
    ...value,
    durationRangeMinutes: value.durationRangeMinutes ? [...value.durationRangeMinutes] : null,
    heartRateRange: value.heartRateRange ? [...value.heartRateRange] : null,
    powerRange: value.powerRange ? [...value.powerRange] : null,
    rpeRange: value.rpeRange ? [...value.rpeRange] : null,
  };
}

function scaledDuration(value: number | null, changePercent: number) {
  if (value === null) return null;
  const scaled = value * (1 + changePercent / 100);
  return Math.max(5, changePercent < 0 ? Math.ceil(scaled) : Math.round(scaled));
}

function scaleRange(value: [number, number] | null, changePercent: number): [number, number] | null {
  if (!value) return null;
  const scale = (minutes: number) => {
    const scaled = minutes * (1 + changePercent / 100);
    return Math.max(5, changePercent < 0 ? Math.ceil(scaled) : Math.round(scaled));
  };
  const low = scale(value[0]);
  const high = scale(value[1]);
  return [Math.min(low, high), Math.max(low, high)];
}

function reducedPrescription(
  before: SessionPrescription,
  changePercent = -15,
  deintensify = false,
): SessionPrescription {
  const boundedChange = Math.max(-15, Math.min(0, changePercent));
  return {
    ...clonePrescription(before),
    durationMinutes: scaledDuration(before.durationMinutes, boundedChange),
    durationRangeMinutes: scaleRange(before.durationRangeMinutes, boundedChange),
    heartRateRange: deintensify ? null : before.heartRateRange,
    powerRange: deintensify ? null : before.powerRange,
    rpeRange: deintensify ? [2, 3] : before.rpeRange
      ? [Math.min(before.rpeRange[0], 3), Math.min(before.rpeRange[1], 4)]
      : [2, 4],
    execution: before.execution,
  };
}

function postHighLoadLongPrescription(before: SessionPrescription): SessionPrescription {
  const reduced = reducedPrescription(before, -15);
  const cappedDuration = reduced.durationMinutes === null
    ? null
    : Math.min(reduced.durationMinutes, 60);
  const cappedRange = reduced.durationRangeMinutes
    ? (() => {
        const upper = Math.min(reduced.durationRangeMinutes[1], 60);
        const lower = Math.min(
          reduced.durationRangeMinutes[0],
          Math.max(30, upper - 15),
        );
        return [Math.min(lower, upper), upper] as [number, number];
      })()
    : null;
  return {
    ...reduced,
    durationMinutes: cappedDuration,
    durationRangeMinutes: cappedRange,
    rpeRange: [2, 3],
    execution: "optional",
  };
}

function skippedPrescription(before: SessionPrescription): SessionPrescription {
  return {
    ...clonePrescription(before),
    durationMinutes: null,
    durationRangeMinutes: null,
    rpeRange: [1, 2],
    execution: "skip",
  };
}

function progressedLongRun(before: SessionPrescription): SessionPrescription {
  const progress = (value: number) => Math.max(value + 1, Math.round(value * 1.05));
  return {
    ...clonePrescription(before),
    durationMinutes: before.durationMinutes === null ? null : progress(before.durationMinutes),
    durationRangeMinutes: before.durationRangeMinutes
      ? [progress(before.durationRangeMinutes[0]), progress(before.durationRangeMinutes[1])]
      : null,
  };
}

function checkInList(value: BuildAdaptivePlanOptions["checkIns"]) {
  return Array.isArray(value) ? [...value] : Object.values(value);
}

function isUsableActivity(activity: ActivityRecord) {
  return activity.status === "ready"
    && Boolean(activity.summary)
    && !activity.duplicateOfFileId;
}

function heartRateCoverage(activity: ActivityRecord) {
  if (!activity.summary || activity.summary.durationSeconds <= 0) return 0;
  return Math.min(
    1,
    activity.summary.analysis.recordedHeartRateSeconds / activity.summary.durationSeconds,
  );
}

export function activityUsesCurrentThresholds(activity: ActivityRecord, metrics: AthleteMetrics) {
  if (!activity.summary) return false;
  const thresholds = activity.summary.thresholds;
  return thresholds.hrMax === metrics.hrMax
    && thresholds.ltHr === metrics.ltHr
    && thresholds.ltPower === metrics.ltPower
    && thresholds.vt1Hr === (metrics.vt1Hr ?? null);
}

function effectiveSessionId(activity: ActivityRecord) {
  if (activity.linkedSessionId) return activity.linkedSessionId;
  return (activity.matchConfidence ?? 0) >= 95 ? activity.suggestedSessionId ?? null : null;
}

function sessionKindFromId(sessionId: string | null) {
  const candidate = sessionId?.split(":").at(-1);
  return candidate && ["rest", "easy", "quality", "hyrox", "long", "race"].includes(candidate)
    ? candidate as WorkoutKind
    : null;
}

function isMutableSession(
  session: PlannedSession,
  today: IsoDate,
  completed: ReadonlySet<string>,
  locked: ReadonlySet<string>,
) {
  return session.plannedFor >= today
    && RUN_KINDS.has(session.kind)
    && !completed.has(session.id)
    && !locked.has(session.id);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

/**
 * A deterministic 256-bit-shaped fingerprint. It is an identity checksum, not
 * a security primitive, so using independent FNV-1a lanes keeps it synchronous
 * and stable in both the browser and tests.
 */
function fingerprint(value: unknown) {
  const input = stableStringify(value);
  return Array.from({ length: 8 }, (_, lane) => {
    let hash = (0x811c9dc5 ^ Math.imul(lane + 1, 0x9e3779b1)) >>> 0;
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index) + lane;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
  }).join("");
}

function changesAreEqual(left: SessionPrescription, right: SessionPrescription) {
  return stableStringify(left) === stableStringify(right);
}

function upsertChange(
  changes: Map<string, MutableChange>,
  session: PlannedSession,
  decision: AdaptiveDecision,
  after: SessionPrescription,
  reason: AdaptiveReason,
) {
  const current = changes.get(session.id);
  if (!current) {
    changes.set(session.id, {
      session,
      decision,
      after,
      reasons: [reason],
    });
    return;
  }

  if (!current.reasons.some((item) => item.code === reason.code)) current.reasons.push(reason);
  const priority: Record<AdaptiveDecision, number> = {
    progress: 1,
    reduce: 2,
    deintensify: 3,
    skip: 4,
  };
  if (priority[decision] > priority[current.decision]) {
    current.decision = decision;
    current.after = after;
  }
}

function latestEntry<T>(values: readonly T[], dateFor: (value: T) => string) {
  return [...values].sort((left, right) => dateFor(left).localeCompare(dateFor(right))).at(-1);
}

function currentReadiness(history: readonly DailyReadiness[], today: IsoDate) {
  return history
    .filter((entry) => entry.readinessDate === today)
    .sort((left, right) => left.confirmedAt.localeCompare(right.confirmedAt))
    .at(-1) ?? null;
}

function reasonFromReadiness(entry: DailyReadiness): AdaptiveReason | null {
  if (entry.pain) return { code: "pain", message: "Morning check ระบุอาการเจ็บ", evidence: { pain: true } };
  if (entry.illness) return { code: "illness", message: "Morning check ระบุอาการป่วย", evidence: { illness: true } };
  const low = (entry.readinessScore !== null && entry.readinessScore < 50)
    || entry.energy <= 2
    || entry.legSoreness >= 3
    || entry.workStress >= 4;
  if (!low) return null;
  return {
    code: "low_readiness",
    message: "ความพร้อมวันนี้ต่ำกว่าระดับทำแผนเต็ม",
    evidence: {
      readiness: entry.readinessScore,
      energy: entry.energy,
      legSoreness: entry.legSoreness,
      workStress: entry.workStress,
    },
  };
}

function latestRelevantCheckIn(checkIns: readonly CheckIn[], today: IsoDate) {
  return latestEntry(
    checkIns.filter((entry) => entry.plannedFor <= today && differenceInIsoDateDays(entry.plannedFor, today) <= 7),
    (entry) => entry.completedAt ?? entry.plannedFor,
  ) ?? null;
}

function fatigueReason(entry: CheckIn | null): AdaptiveReason | null {
  if (!entry) return null;
  if (entry.pain) {
    return {
      code: "pain",
      message: "Post-session check-in ล่าสุดมี pain flag",
      evidence: { rpe: entry.rpe, soreness: entry.soreness, pain: true },
    };
  }
  const sleep = Number(entry.sleep || 0);
  if (entry.rpe < 8 && entry.soreness < 3 && (sleep === 0 || sleep >= 6)) return null;
  return {
    code: "fatigue",
    message: "RPE, ความล้าขา หรือการนอนบอกว่ายังไม่ควรรับโหลดเต็ม",
    evidence: { rpe: entry.rpe, soreness: entry.soreness, sleepHours: sleep || null },
  };
}

function recentHighLoadActivity(activities: readonly ActivityRecord[], today: IsoDate) {
  return [...activities]
    .filter(isUsableActivity)
    .filter((activity) => {
      const date = activity.summary?.activityDate;
      return isIsoDate(date ?? "") && date! <= today && differenceInIsoDateDays(date as IsoDate, today) <= 3;
    })
    .filter((activity) => {
      const summary = activity.summary!;
      const aboveEasySignal = heartRateCoverage(activity) >= 0.6
        && (summary.analysis.aboveEasyHeartRatePercent ?? 0) >= 25;
      return summary.analysis.edwards.load >= 220
        || aboveEasySignal;
    })
    .sort((left, right) => left.summary!.startTime.localeCompare(right.summary!.startTime))
    .at(-1) ?? null;
}

function controlledEasyActivities(activities: readonly ActivityRecord[], today: IsoDate) {
  const candidates = activities.filter((activity) => {
    if (!isUsableActivity(activity) || !activity.summary) return false;
    if (!isIsoDate(activity.summary.activityDate)) return false;
    if (activity.summary.activityDate > today) return false;
    if (differenceInIsoDateDays(activity.summary.activityDate as IsoDate, today) > 21) return false;
    const kind = sessionKindFromId(effectiveSessionId(activity));
    const drift = activity.summary.analysis.heartRateDrift?.percent;
    const heartRateCoverage = activity.summary.durationSeconds > 0
      ? activity.summary.analysis.recordedHeartRateSeconds / activity.summary.durationSeconds
      : 0;
    return (kind === "easy" || kind === "long")
      && effectiveSessionId(activity) !== null
      && heartRateCoverage >= 0.7
      && (activity.summary.analysis.easyHeartRatePercent ?? 0) >= 65
      && (activity.summary.analysis.aboveEasyHeartRatePercent ?? 100) <= 15
      && drift !== undefined
      && drift < 8;
  });
  const bySession = new Map<string, ActivityRecord>();
  candidates.forEach((activity) => {
    const sessionId = effectiveSessionId(activity);
    if (sessionId && !bySession.has(sessionId)) bySession.set(sessionId, activity);
  });
  return [...bySession.values()];
}

function formatReasonSummary(reasons: readonly AdaptiveReason[]) {
  if (reasons.some((reason) => reason.code === "pain" || reason.code === "illness")) {
    return "มี safety signal จึงเสนอหยุดงานวิ่งถัดไปและไม่เพิ่มโหลด";
  }
  if (reasons.some((reason) => reason.code === "high_activity_load" || reason.code === "easy_too_hard")) {
    return "โหลดจากกิจกรรมล่าสุดสูงกว่าแผน จึงเปิด recovery gate ให้ session ถัดไป";
  }
  if (reasons.some((reason) => reason.code === "low_readiness" || reason.code === "fatigue")) {
    return "สัญญาณฟื้นตัวไม่พอสำหรับโหลดเต็ม จึงลดเวลาโดยคงความต่อเนื่อง";
  }
  if (reasons.some((reason) => reason.code === "responding_well")) {
    return "หลักฐานหลายครั้งสอดคล้องกัน จึงเสนอเพิ่ม Long Run เพียง 5%";
  }
  return "ยังไม่มีหลักฐานมากพอให้เปลี่ยนตาราง";
}

export function buildAdaptivePlanProposal(options: BuildAdaptivePlanOptions): AdaptivePlanProposal {
  const weekStart = startOfIsoWeek(options.today);
  const horizonEnd = addIsoDateDays(weekStart, 6);
  const sessions = options.sessions.filter((session) =>
    session.plannedFor >= weekStart && session.plannedFor <= addIsoDateDays(weekStart, 6));
  const checkIns = checkInList(options.checkIns);
  const completed = new Set(checkIns.map((entry) => entry.sessionId));
  options.activities.filter(isUsableActivity).forEach((activity) => {
    if (activity.linkedSessionId) completed.add(activity.linkedSessionId);
  });
  const locked = new Set(options.lockedSessionIds ?? []);
  sessions.filter((session) => session.kind === "hyrox" || session.kind === "race")
    .forEach((session) => locked.add(session.id));
  const mutable = sessions.filter((session) => isMutableSession(session, options.today, completed, locked));
  const changes = new Map<string, MutableChange>();
  const globalReasons: AdaptiveReason[] = [];
  const adaptationActivities = options.activities.filter(
    (activity) => isUsableActivity(activity) && activityUsesCurrentThresholds(activity, options.metrics),
  );

  const readiness = currentReadiness(options.readinessHistory, options.today);
  const readinessReason = readiness ? reasonFromReadiness(readiness) : null;
  const latestCheckIn = latestRelevantCheckIn(checkIns, options.today);
  const checkInReason = fatigueReason(latestCheckIn);
  const safetyReason = [readinessReason, checkInReason].find(
    (reason) => reason?.code === "pain" || reason?.code === "illness",
  ) ?? null;

  const safetyTarget = sessions.find(
    (session) =>
      session.plannedFor === options.today
      && session.kind !== "rest"
      && !completed.has(session.id),
  ) ?? mutable[0];
  if (safetyReason && safetyTarget) {
    upsertChange(
      changes,
      safetyTarget,
      "skip",
      skippedPrescription(safetyTarget.prescription),
      safetyReason,
    );
    globalReasons.push(safetyReason);
  } else {
    const recoveryReason = readinessReason ?? checkInReason;
    const target = mutable.find((session) => session.plannedFor === options.today) ?? mutable[0];
    if (recoveryReason && target) {
      const deintensify = target.kind === "quality";
      upsertChange(
        changes,
        target,
        deintensify ? "deintensify" : "reduce",
        reducedPrescription(target.prescription, -15, deintensify),
        recoveryReason,
      );
      globalReasons.push(recoveryReason);
    }
  }

  const highLoad = recentHighLoadActivity(adaptationActivities, options.today);
  if (highLoad?.summary) {
    const activityDate = highLoad.summary.activityDate as IsoDate;
    const target = mutable.find((session) => {
      const gap = differenceInIsoDateDays(activityDate, session.plannedFor);
      return gap > 0 && gap <= 2;
    });
    if (target) {
      const targetGap = differenceInIsoDateDays(activityDate, target.plannedFor);
      const aboveEasy = highLoad.summary.analysis.aboveEasyHeartRatePercent ?? 0;
      const coverage = heartRateCoverage(highLoad);
      const aboveEasySignal = coverage >= 0.6 && aboveEasy >= 25;
      const reason: AdaptiveReason = {
        code: aboveEasySignal ? "easy_too_hard" : "high_activity_load",
        message: aboveEasySignal
          ? "กิจกรรมล่าสุดใช้เวลาเหนือ Easy มากพอให้นับเป็นงานหนัก"
          : "กิจกรรมล่าสุดมี Edwards HR load สูง",
        evidence: {
          edwardsLoad: highLoad.summary.analysis.edwards.load,
          aboveEasyPercent: aboveEasy,
          heartRateCoverage: Math.round(coverage * 100),
          activityDate,
        },
      };
      const recoveryLong = target.kind === "long" && targetGap === 1;
      const deintensify = target.kind === "quality" || recoveryLong;
      upsertChange(
        changes,
        target,
        deintensify ? "deintensify" : "reduce",
        recoveryLong
          ? postHighLoadLongPrescription(target.prescription)
          : reducedPrescription(target.prescription, -15, deintensify),
        reason,
      );
      globalReasons.push(reason);
    }
  }

  const futureHard = sessions
    .filter((session) => session.plannedFor >= options.today)
    .filter((session) => HARD_KINDS.has(session.kind))
    .sort((left, right) => left.plannedFor.localeCompare(right.plannedFor));
  const retainedHardDates = futureHard
    .filter((session) => session.kind === "hyrox" || session.kind === "race" || locked.has(session.id))
    .map((session) => session.plannedFor);
  futureHard.filter((session) => session.kind === "quality").forEach((session) => {
    if (!isMutableSession(session, options.today, completed, locked)) {
      retainedHardDates.push(session.plannedFor);
      return;
    }
    const conflictsWithRetained = retainedHardDates.some(
      (date) => Math.abs(differenceInIsoDateDays(date, session.plannedFor)) < 2,
    );
    const canStayHard = retainedHardDates.length < 2 && !conflictsWithRetained;
    if (canStayHard) {
      retainedHardDates.push(session.plannedFor);
      return;
    }
    const reason: AdaptiveReason = {
      code: "hard_day_spacing",
      message: "ตารางต้องมีวันคั่นระหว่างงานหนักและไม่เกินสองงานหนักต่อสัปดาห์",
    };
    upsertChange(
      changes,
      session,
      "deintensify",
      reducedPrescription(session.prescription, -15, true),
      reason,
    );
    globalReasons.push(reason);
  });

  const controlled = controlledEasyActivities(adaptationActivities, options.today);
  const controlledSessionIds = new Set(
    controlled.map(effectiveSessionId).filter((sessionId): sessionId is string => Boolean(sessionId)),
  );
  const supportiveCheckIns = checkIns
    .filter((entry) => entry.plannedFor <= options.today)
    .filter((entry) => differenceInIsoDateDays(entry.plannedFor, options.today) <= 21)
    .filter((entry) => controlledSessionIds.has(entry.sessionId))
    .filter((entry) => !entry.pain && entry.rpe <= 4 && entry.soreness <= 1);
  const readinessSupportsProgress = Boolean(
    readiness
    && !readiness.pain
    && !readiness.illness
    && (readiness.readinessScore ?? 0) >= 75
    && readiness.energy >= 3
    && readiness.legSoreness <= 1,
  );
  if (
    changes.size === 0
    && controlled.length >= 3
    && supportiveCheckIns.length >= 2
    && readinessSupportsProgress
  ) {
    const longRun = mutable.find((session) => session.kind === "long");
    if (longRun) {
      const reason: AdaptiveReason = {
        code: "responding_well",
        message: "Easy/Long อย่างน้อยสามครั้งคุม effort ได้และ subjective feedback รองรับ",
        evidence: {
          controlledActivities: controlled.length,
          supportiveCheckIns: supportiveCheckIns.length,
          readiness: readiness?.readinessScore ?? null,
        },
      };
      upsertChange(changes, longRun, "progress", progressedLongRun(longRun.prescription), reason);
      globalReasons.push(reason);
    }
  }

  const finalChanges: AdaptivePlanChange[] = [...changes.values()]
    .filter((change) => !changesAreEqual(change.session.prescription, change.after))
    .sort((left, right) => left.session.plannedFor.localeCompare(right.session.plannedFor))
    .map((change) => ({
      sessionId: change.session.id,
      plannedFor: change.session.plannedFor,
      title: change.session.title,
      decision: change.decision,
      before: clonePrescription(change.session.prescription),
      after: clonePrescription(change.after),
      reasons: change.reasons,
    }));

  const uniqueReasons = globalReasons.filter(
    (reason, index, list) => list.findIndex((item) => item.code === reason.code) === index,
  );
  const missingInputs: string[] = [];
  if (!readiness) missingInputs.push("Morning Readiness วันนี้");
  if (!latestCheckIn) missingInputs.push("Post-session check-in");
  const staleActivityCount = options.activities.filter(
    (activity) => isUsableActivity(activity) && !activityUsesCurrentThresholds(activity, options.metrics),
  ).length;
  if (staleActivityCount > 0) missingInputs.push(`กิจกรรมที่รอวิเคราะห์ด้วย Threshold ปัจจุบัน ${staleActivityCount} รายการ`);
  if (controlled.length < 3) missingInputs.push(`Easy/Long ที่เข้าเกณฑ์อีก ${3 - controlled.length} ครั้ง`);
  const qualityCount = adaptationActivities.filter((activity) => {
    const date = activity.summary?.activityDate;
    return isIsoDate(date ?? "")
      && date! <= options.today
      && differenceInIsoDateDays(date as IsoDate, options.today) <= 42
      && sessionKindFromId(effectiveSessionId(activity)) === "quality";
  }).length;
  if (qualityCount < 2) missingInputs.push(`Quality session ที่เทียบ pace ได้อีก ${2 - qualityCount} ครั้ง`);

  const sourceActivities = adaptationActivities
    .filter((activity) => {
      const date = activity.summary?.activityDate;
      return isIsoDate(date ?? "")
        && date! <= options.today
        && differenceInIsoDateDays(date as IsoDate, options.today) <= 42;
    });
  const sourceActivityIds = sourceActivities.map((activity) => activity.id).sort();
  const baseFingerprint = fingerprint({
    sessions: sessions.map((session) => ({
      id: session.id,
      prescription: session.prescription,
    })),
    metrics: {
      hrMax: options.metrics.hrMax,
      ltHr: options.metrics.ltHr,
      ltPower: options.metrics.ltPower,
      measuredAt: options.metrics.measuredAt,
    },
    locked: [...locked].sort(),
  });
  const inputFingerprint = fingerprint({
    baseFingerprint,
    today: options.today,
    activities: sourceActivities
      .map((activity) => {
        const summary = activity.summary!;
        return {
          id: activity.id,
          sourceSha256: summary.sourceSha256,
          analyzerVersion: summary.analyzerVersion,
          thresholds: summary.thresholds,
          effectiveSessionId: effectiveSessionId(activity),
          activityDate: summary.activityDate,
          durationSeconds: summary.durationSeconds,
          movingSeconds: summary.movingSeconds,
          distanceMeters: summary.distanceMeters,
          averagePaceSecondsPerKm: summary.averagePaceSecondsPerKm,
          edwardsLoad: summary.analysis.edwards.load,
          heartRateCoverage: heartRateCoverage(activity),
          easyPercent: summary.analysis.easyHeartRatePercent,
          aboveEasyPercent: summary.analysis.aboveEasyHeartRatePercent,
          heartRateDrift: summary.analysis.heartRateDrift?.percent ?? null,
        };
      })
      .sort((left, right) => left.id.localeCompare(right.id)),
    checkIns: checkIns
      .map((entry) => [entry.sessionId, entry.completedAt, entry.rpe, entry.soreness, entry.pain])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
    readiness: readiness ? [readiness.id, readiness.confirmedAt] : null,
  });
  const safetyLocked = uniqueReasons.some((reason) => reason.code === "pain" || reason.code === "illness");
  const confidence = safetyLocked
    ? 96
    : finalChanges.length
      ? Math.max(64, Math.min(92, 72 + (readiness ? 8 : 0) + (latestCheckIn ? 8 : 0) - (missingInputs.length * 2)))
      : Math.max(45, Math.min(74, 52 + (readiness ? 6 : 0) + (latestCheckIn ? 6 : 0) + controlled.length * 2));

  return {
    recommendationKey: `adaptive:${weekStart}:${inputFingerprint.slice(0, 24)}`,
    weekStart,
    horizonEnd,
    engineVersion: ADAPTIVE_PLAN_ENGINE_VERSION,
    baseFingerprint,
    inputFingerprint,
    confidence,
    actionable: finalChanges.length > 0,
    safetyLocked,
    title: finalChanges.length
      ? safetyLocked
        ? "Safety gate พร้อมใช้"
        : `เสนอปรับแผน ${finalChanges.length} session`
      : "กำลังเรียนรู้จากการซ้อม",
    summary: formatReasonSummary(uniqueReasons),
    reasons: uniqueReasons,
    changes: finalChanges,
    sourceActivityIds,
    missingInputs,
    ignoredPastSessionIds: sessions
      .filter((session) => session.plannedFor < options.today)
      .map((session) => session.id),
  };
}

function prescriptionDetail(
  session: PlannedSession,
  change: AdaptivePlanChange,
) {
  if (change.after.execution === "skip") return `พักแทน ${session.title} · Safety gate`;
  const minutes = change.after.durationRangeMinutes
    ? `${change.after.durationRangeMinutes[0]}–${change.after.durationRangeMinutes[1]} นาที`
    : change.after.durationMinutes
      ? `${change.after.durationMinutes} นาที`
      : null;
  const effort = change.decision === "deintensify"
    ? "Easy only"
    : change.decision === "progress"
      ? "เพิ่มจากแผนเดิม 5%"
      : "ลดโหลด 15%";
  const heartRate = change.after.heartRateRange
    ? `HR ${change.after.heartRateRange[0]}–${change.after.heartRateRange[1]}`
    : null;
  return [minutes, effort, heartRate].filter(Boolean).join(" · ") || session.detail;
}

export function applyAdaptivePlan(
  sessions: readonly PlannedSession[],
  proposal: AdaptivePlanProposal | null,
): AdaptiveSession[] {
  if (!proposal?.actionable) return sessions.map((session) => ({ ...session }));
  const changes = new Map(proposal.changes.map((change) => [change.sessionId, change]));
  return sessions.map((session) => {
    const change = changes.get(session.id);
    if (!change) return { ...session };
    return {
      ...session,
      detail: prescriptionDetail(session, change),
      prescription: clonePrescription(change.after),
      adaptation: {
        recommendationKey: proposal.recommendationKey,
        decision: change.decision,
        before: clonePrescription(change.before),
        reasons: change.reasons,
      },
    };
  });
}

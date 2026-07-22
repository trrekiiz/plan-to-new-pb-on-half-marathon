import type { HyroxDay, TrainingSessionId, WorkoutKind } from "../types/training";
import {
  RACE_DEFINITIONS,
  TRAINING_PHASE_DEFINITIONS,
  addIsoDateDays,
  formatThaiWeekday,
  parseIsoDate,
  startOfIsoWeek,
  toBangkokIsoDate,
  type IsoDate,
  type TrainingPhaseDefinition,
} from "./training-calendar.ts";

export type PlannedWorkoutKind = WorkoutKind;
export type PlannedSessionId = TrainingSessionId;

export type PlannedSession = {
  /** Stable for one calendar slot and workout meaning; safe as a check-in key. */
  id: PlannedSessionId;
  plannedFor: IsoDate;
  kind: PlannedWorkoutKind;
  day: string;
  date: string;
  title: string;
  detail: string;
  phaseId: string | null;
  phaseTitle: string | null;
};

export type BuildWeekSessionsOptions = {
  /** ISO Monday for the week being built. */
  weekStart: IsoDate;
  hyroxDay: HyroxDay;
  easyHrLow?: number;
  easyHrHigh?: number;
};

type WeekdaySlot = {
  offset: number;
  kind: PlannedWorkoutKind;
  title: string;
  detail: string;
};

const RETURN_TO_RUN_WEEKDAYS: readonly WeekdaySlot[] = [
  { offset: 0, kind: "rest", title: "Recovery buffer", detail: "กันไว้สำหรับวันที่งานหนัก" },
  { offset: 1, kind: "easy", title: "Easy run", detail: "30 นาที" },
  { offset: 2, kind: "easy", title: "Recovery run", detail: "25 นาที · เบากว่าวันอังคาร" },
  { offset: 3, kind: "rest", title: "Recovery buffer", detail: "พัก หรือ mobility 10 นาที" },
  { offset: 4, kind: "easy", title: "Easy run", detail: "35 นาที · RPE 2–3" },
];

const STANDARD_WEEKDAYS: readonly WeekdaySlot[] = [
  { offset: 0, kind: "rest", title: "Recovery buffer", detail: "พัก หรือ mobility เบา ๆ" },
  { offset: 1, kind: "easy", title: "Aerobic run", detail: "วิ่งตาม effort ของ phase ปัจจุบัน" },
  { offset: 2, kind: "easy", title: "Recovery run", detail: "รักษาความถี่โดยไม่สะสมความล้า" },
  { offset: 3, kind: "rest", title: "Recovery buffer", detail: "พัก หรือ mobility เบา ๆ" },
  { offset: 4, kind: "easy", title: "Support run", detail: "คุม effort เพื่อเก็บแรงสำหรับสุดสัปดาห์" },
];

function phaseForDate(isoDate: IsoDate): TrainingPhaseDefinition | null {
  return TRAINING_PHASE_DEFINITIONS.find(
    (phase) => isoDate >= phase.startDate && isoDate <= phase.endDate,
  ) ?? null;
}

function sessionId(plannedFor: IsoDate, kind: PlannedWorkoutKind): PlannedSessionId {
  return `${plannedFor}:${kind}` as PlannedSessionId;
}

function heartRateSuffix(options: BuildWeekSessionsOptions): string {
  const { easyHrLow, easyHrHigh } = options;
  if (easyHrLow === undefined || easyHrHigh === undefined) return "";
  if (!Number.isFinite(easyHrLow) || !Number.isFinite(easyHrHigh) || easyHrLow > easyHrHigh) {
    throw new RangeError(`Invalid easy HR range: ${easyHrLow}–${easyHrHigh}`);
  }
  return ` · HR ${Math.round(easyHrLow)}–${Math.round(easyHrHigh)}`;
}

function makeSession(
  plannedFor: IsoDate,
  kind: PlannedWorkoutKind,
  title: string,
  detail: string,
): PlannedSession {
  const phase = phaseForDate(plannedFor);
  return {
    id: sessionId(plannedFor, kind),
    plannedFor,
    kind,
    day: formatThaiWeekday(plannedFor, "narrow"),
    date: String(parseIsoDate(plannedFor).day),
    title,
    detail,
    phaseId: phase?.id ?? null,
    phaseTitle: phase?.title ?? null,
  };
}

/**
 * Build a deterministic Monday-Sunday plan. IDs carry both the date and
 * workout kind, so changing the HYROX day creates new weekend identities
 * rather than attaching an old check-in to a different workout.
 */
export function buildWeekSessions(options: BuildWeekSessionsOptions): PlannedSession[] {
  const { weekStart, hyroxDay } = options;
  if (startOfIsoWeek(weekStart) !== weekStart) {
    throw new RangeError(`weekStart must be a Monday: ${weekStart}`);
  }

  const weekPhase = phaseForDate(weekStart);
  if (!weekPhase) {
    return Array.from({ length: 7 }, (_, offset) => makeSession(
      addIsoDateDays(weekStart, offset),
      "rest",
      "นอกช่วงแผน",
      "ยังไม่มีงานซ้อมสำหรับวันนี้",
    ));
  }

  const weekdaySlots = weekPhase?.id === "return-to-run" ? RETURN_TO_RUN_WEEKDAYS : STANDARD_WEEKDAYS;
  const hrSuffix = heartRateSuffix(options);
  const weekdays = weekdaySlots.map((slot) => {
    const plannedFor = addIsoDateDays(weekStart, slot.offset);
    const detail = slot.kind === "easy" && slot.offset !== 2 ? `${slot.detail}${hrSuffix}` : slot.detail;
    return makeSession(plannedFor, slot.kind, slot.title, detail);
  });

  const saturday = addIsoDateDays(weekStart, 5);
  const sunday = addIsoDateDays(weekStart, 6);
  const weekendRace = RACE_DEFINITIONS.find((race) => race.date === saturday || race.date === sunday);
  if (weekendRace) {
    const raceSession = makeSession(
      weekendRace.date,
      "race",
      weekendRace.name,
      `${weekendRace.distance} · ${weekendRace.role} · ${weekendRace.purpose}`,
    );
    const saturdaySession = weekendRace.date === saturday
      ? raceSession
      : makeSession(saturday, "rest", "Pre-race rest", "พัก เก็บแรง และเตรียมอุปกรณ์วันแข่ง");
    const sundaySession = weekendRace.date === sunday
      ? raceSession
      : makeSession(sunday, "rest", "Post-race recovery", "พัก เดินเบา และเช็กอาการหลังแข่ง");
    return [...weekdays, saturdaySession, sundaySession];
  }

  const weekend = hyroxDay === "sat"
    ? [
        makeSession(saturday, "hyrox", "HYROX", "16:10 · คลาส 60 นาที · วันหนักหลัก"),
        makeSession(sunday, "long", "Easy long · conditional", "35–45 นาที · เช็กขา 10 นาทีแรกหลัง HYROX"),
      ]
    : [
        makeSession(saturday, "long", "Long easy", "35–45 นาที · ไม่เร่งปิดงาน"),
        makeSession(sunday, "hyrox", "HYROX", "คลาส 60 นาที · ปรับโหลดตามขาจาก Long run"),
      ];

  return [...weekdays, ...weekend];
}

/** Find today's Bangkok-dated session from an already-built week. */
export function getTodaySession(
  sessions: readonly PlannedSession[],
  now: Date = new Date(),
): PlannedSession | null {
  const today = toBangkokIsoDate(now);
  return sessions.find((session) => session.plannedFor === today) ?? null;
}

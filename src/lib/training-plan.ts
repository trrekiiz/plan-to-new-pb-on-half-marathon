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

export type SessionExecution = "scheduled" | "optional" | "skip";

export type SessionPrescription = {
  durationMinutes: number | null;
  durationRangeMinutes: [number, number] | null;
  heartRateRange: [number, number] | null;
  powerRange: [number, number] | null;
  rpeRange: [number, number] | null;
  execution: SessionExecution;
};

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
  prescription: SessionPrescription;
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
  durationMinutes: number | null;
  rpeRange: [number, number] | null;
  execution?: SessionExecution;
};

const RETURN_TO_RUN_WEEKDAYS: readonly WeekdaySlot[] = [
  { offset: 0, kind: "rest", title: "Recovery buffer", detail: "กันไว้สำหรับวันที่งานหนัก", durationMinutes: null, rpeRange: null, execution: "optional" },
  { offset: 1, kind: "easy", title: "Easy run", detail: "30 นาที", durationMinutes: 30, rpeRange: [2, 3] },
  { offset: 2, kind: "easy", title: "Recovery run", detail: "25 นาที · เบากว่าวันอังคาร", durationMinutes: 25, rpeRange: [2, 3] },
  { offset: 3, kind: "rest", title: "Recovery buffer", detail: "พัก หรือ mobility 10 นาที", durationMinutes: null, rpeRange: null, execution: "optional" },
  { offset: 4, kind: "easy", title: "Easy run", detail: "35 นาที · RPE 2–3", durationMinutes: 35, rpeRange: [2, 3] },
];

const STANDARD_WEEKDAYS: readonly WeekdaySlot[] = [
  { offset: 0, kind: "rest", title: "Recovery buffer", detail: "พัก หรือ mobility เบา ๆ", durationMinutes: null, rpeRange: null, execution: "optional" },
  { offset: 1, kind: "easy", title: "Aerobic run", detail: "45 นาที · วิ่งตาม effort ของ phase ปัจจุบัน", durationMinutes: 45, rpeRange: [2, 4] },
  { offset: 2, kind: "easy", title: "Recovery run", detail: "30 นาที · รักษาความถี่โดยไม่สะสมความล้า", durationMinutes: 30, rpeRange: [2, 3] },
  { offset: 3, kind: "rest", title: "Recovery buffer", detail: "พัก หรือ mobility เบา ๆ", durationMinutes: null, rpeRange: null, execution: "optional" },
  { offset: 4, kind: "easy", title: "Support run", detail: "40 นาที · คุม effort เพื่อเก็บแรงสำหรับสุดสัปดาห์", durationMinutes: 40, rpeRange: [2, 4] },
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
  prescription: SessionPrescription,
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
    prescription,
  };
}

function prescription(
  kind: PlannedWorkoutKind,
  durationMinutes: number | null,
  options: {
    durationRangeMinutes?: [number, number] | null;
    heartRateRange?: [number, number] | null;
    rpeRange?: [number, number] | null;
    execution?: SessionExecution;
  } = {},
): SessionPrescription {
  return {
    durationMinutes,
    durationRangeMinutes: options.durationRangeMinutes ?? null,
    heartRateRange: options.heartRateRange ?? null,
    powerRange: null,
    rpeRange: options.rpeRange ?? null,
    execution: options.execution ?? (kind === "rest" ? "optional" : "scheduled"),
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
      prescription("rest", null, { execution: "skip" }),
    ));
  }

  const weekdaySlots = weekPhase?.id === "return-to-run" ? RETURN_TO_RUN_WEEKDAYS : STANDARD_WEEKDAYS;
  const hrSuffix = heartRateSuffix(options);
  const weekdays = weekdaySlots.map((slot) => {
    const plannedFor = addIsoDateDays(weekStart, slot.offset);
    const detail = slot.kind === "easy" && slot.offset !== 2 ? `${slot.detail}${hrSuffix}` : slot.detail;
    const heartRateRange = slot.kind === "easy"
      && options.easyHrLow !== undefined
      && options.easyHrHigh !== undefined
      ? [Math.round(options.easyHrLow), Math.round(options.easyHrHigh)] as [number, number]
      : null;
    return makeSession(
      plannedFor,
      slot.kind,
      slot.title,
      detail,
      prescription(slot.kind, slot.durationMinutes, {
        heartRateRange,
        rpeRange: slot.rpeRange,
        execution: slot.execution,
      }),
    );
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
      prescription("race", null, { rpeRange: [7, 10] }),
    );
    const saturdaySession = weekendRace.date === saturday
      ? raceSession
      : makeSession(
          saturday,
          "rest",
          "Pre-race rest",
          "พัก เก็บแรง และเตรียมอุปกรณ์วันแข่ง",
          prescription("rest", null),
        );
    const sundaySession = weekendRace.date === sunday
      ? raceSession
      : makeSession(
          sunday,
          "rest",
          "Post-race recovery",
          "พัก เดินเบา และเช็กอาการหลังแข่ง",
          prescription("rest", null),
        );
    return [...weekdays, saturdaySession, sundaySession];
  }

  const weekend = hyroxDay === "sat"
    ? [
        makeSession(
          saturday,
          "hyrox",
          "HYROX",
          "16:10 · คลาส 60 นาที · วันหนักหลัก",
          prescription("hyrox", 60, { rpeRange: [7, 9] }),
        ),
        makeSession(
          sunday,
          "long",
          "Easy long · conditional",
          "35–45 นาที · เช็กขา 10 นาทีแรกหลัง HYROX",
          prescription("long", 40, {
            durationRangeMinutes: [35, 45],
            heartRateRange: options.easyHrLow !== undefined && options.easyHrHigh !== undefined
              ? [Math.round(options.easyHrLow), Math.round(options.easyHrHigh)]
              : null,
            rpeRange: [2, 4],
            execution: "optional",
          }),
        ),
      ]
    : [
        makeSession(
          saturday,
          "long",
          "Long easy",
          "35–45 นาที · ไม่เร่งปิดงาน",
          prescription("long", 40, {
            durationRangeMinutes: [35, 45],
            heartRateRange: options.easyHrLow !== undefined && options.easyHrHigh !== undefined
              ? [Math.round(options.easyHrLow), Math.round(options.easyHrHigh)]
              : null,
            rpeRange: [2, 4],
          }),
        ),
        makeSession(
          sunday,
          "hyrox",
          "HYROX",
          "คลาส 60 นาที · ปรับโหลดตามขาจาก Long run",
          prescription("hyrox", 60, { rpeRange: [7, 9] }),
        ),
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

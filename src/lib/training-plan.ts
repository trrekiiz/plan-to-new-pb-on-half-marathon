import type { HyroxDay, TrainingSessionId, WorkoutKind } from "../types/training";
import {
  RACE_DEFINITIONS,
  TRAINING_PHASE_DEFINITIONS,
  addIsoDateDays,
  differenceInIsoDateDays,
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
  durationRangeMinutes?: [number, number] | null;
  rpeRange: [number, number] | null;
  execution?: SessionExecution;
};

const RETURN_TO_RUN_WEEKDAYS: readonly WeekdaySlot[] = [
  { offset: 0, kind: "rest", title: "Recovery buffer", detail: "กันไว้สำหรับวันที่งานหนัก", durationMinutes: null, rpeRange: null, execution: "optional" },
  { offset: 1, kind: "easy", title: "Easy run", detail: "30 นาที", durationMinutes: 30, rpeRange: [2, 3] },
  { offset: 2, kind: "easy", title: "Recovery run", detail: "25 นาที · optional · เบากว่าวันอังคาร", durationMinutes: 25, rpeRange: [2, 3], execution: "optional" },
  { offset: 3, kind: "rest", title: "Recovery buffer", detail: "พัก หรือ mobility 10 นาที", durationMinutes: null, rpeRange: null, execution: "optional" },
  { offset: 4, kind: "easy", title: "Easy run", detail: "35 นาที · RPE 2–3", durationMinutes: 35, rpeRange: [2, 3] },
];

type RunSlotTemplate = Omit<WeekdaySlot, "offset">;

type PhaseWeekPattern = {
  tuesday: RunSlotTemplate;
  wednesdayMinutes: number;
  friday: RunSlotTemplate;
  longMinutes: number;
  longTitle: string;
  longDetail: string;
  longRpeRange: [number, number];
  hyroxRpeRange?: [number, number];
  hyroxDetail?: string;
};

const RLRF_TUESDAYS: readonly RunSlotTemplate[] = [
  {
    kind: "quality",
    title: "Speed · 6 × 2 นาที",
    detail: "วอร์ม 12 นาที · 6 × 2 นาทีที่ 5K–10K effort / jog 2 นาที · คูลดาวน์ 10 นาที",
    durationMinutes: 50,
    rpeRange: [7, 8],
  },
  {
    kind: "quality",
    title: "Tempo · 3 × 8 นาที",
    detail: "วอร์ม 12 นาที · 3 × 8 นาทีที่ threshold effort / easy 2 นาที · คูลดาวน์ 10 นาที",
    durationMinutes: 55,
    rpeRange: [6, 8],
  },
  {
    kind: "quality",
    title: "Speed · 5 × 3 นาที",
    detail: "วอร์ม 12 นาที · 5 × 3 นาทีที่ 10K effort / jog 2 นาที · คูลดาวน์ 10 นาที",
    durationMinutes: 55,
    rpeRange: [7, 8],
  },
  {
    kind: "quality",
    title: "Cutback fartlek · 8 × 1 นาที",
    detail: "วอร์ม 12 นาที · 8 × 1 นาทีเร็วแบบคุมฟอร์ม / easy 1 นาที · คูลดาวน์ 10 นาที",
    durationMinutes: 45,
    rpeRange: [6, 7],
  },
  {
    kind: "quality",
    title: "Tempo · 2 × 15 นาที",
    detail: "วอร์ม 12 นาที · 2 × 15 นาทีที่ threshold effort / easy 3 นาที · คูลดาวน์ 10 นาที",
    durationMinutes: 60,
    rpeRange: [6, 8],
  },
];

const HALF_SPECIFIC_TUESDAYS: readonly RunSlotTemplate[] = [
  {
    kind: "quality",
    title: "HM effort · 3 × 10 นาที",
    detail: "วอร์ม 12 นาที · 3 × 10 นาทีที่ HM effort / easy 3 นาที · คูลดาวน์ 10 นาที",
    durationMinutes: 62,
    rpeRange: [6, 7],
  },
  {
    kind: "quality",
    title: "Cruise intervals · 4 × 8 นาที",
    detail: "วอร์ม 12 นาที · 4 × 8 นาทีระหว่าง HM–threshold effort / easy 2 นาที · คูลดาวน์ 10 นาที",
    durationMinutes: 65,
    rpeRange: [6, 8],
  },
  {
    kind: "quality",
    title: "HM effort · 2 × 20 นาที",
    detail: "วอร์ม 12 นาที · 2 × 20 นาทีที่ HM effort / easy 4 นาที · คูลดาวน์ 10 นาที",
    durationMinutes: 70,
    rpeRange: [6, 7],
  },
  {
    kind: "quality",
    title: "Dress-rehearsal tempo · 3 × 8 นาที",
    detail: "วอร์ม 12 นาที · 3 × 8 นาทีที่ HM effort / easy 2 นาที · คูลดาวน์ 8 นาที",
    durationMinutes: 52,
    rpeRange: [6, 7],
  },
];

function indexed<T>(values: readonly T[], index: number): T {
  return values[Math.min(Math.max(index, 0), values.length - 1)];
}

function easyRun(
  title: string,
  detail: string,
  durationMinutes: number,
  rpeRange: [number, number] = [2, 4],
): RunSlotTemplate {
  return { kind: "easy", title, detail, durationMinutes, rpeRange };
}

function phaseWeekIndex(weekStart: IsoDate, phase: TrainingPhaseDefinition): number {
  return Math.max(0, Math.floor(differenceInIsoDateDays(phase.startDate, weekStart) / 7));
}

function patternForPhase(
  phase: TrainingPhaseDefinition,
  weekStart: IsoDate,
): PhaseWeekPattern {
  const week = phaseWeekIndex(weekStart, phase);

  switch (phase.id) {
    case "aerobic-base": {
      const tuesdayMinutes = indexed([45, 50, 55, 45], week);
      const fridayMinutes = indexed([40, 45, 45, 40], week);
      return {
        tuesday: easyRun(
          "Aerobic + strides",
          `${tuesdayMinutes} นาที easy · ปิดด้วย 4–6 × 20 วินาที strides แบบผ่อนคลาย`,
          tuesdayMinutes,
          [2, 5],
        ),
        wednesdayMinutes: indexed([25, 30, 30, 25], week),
        friday: easyRun(
          "Aerobic support",
          `${fridayMinutes} นาที easy · ไม่ไล่ pace ก่อนสุดสัปดาห์`,
          fridayMinutes,
        ),
        longMinutes: indexed([60, 70, 80, 65], week),
        longTitle: week === 3 ? "Cutback long" : "Long aerobic",
        longDetail: "easy ต่อเนื่อง · คุม effort ให้คุยเป็นประโยคได้",
        longRpeRange: [2, 4],
      };
    }

    case "rlrf":
      return {
        tuesday: indexed(RLRF_TUESDAYS, week),
        wednesdayMinutes: indexed([25, 30, 30, 25, 30], week),
        friday: easyRun(
          "Easy support",
          `${indexed([40, 45, 45, 35, 45], week)} นาที easy · เก็บแรงให้ HYROX และ long run`,
          indexed([40, 45, 45, 35, 45], week),
        ),
        longMinutes: indexed([75, 80, 85, 70, 90], week),
        longTitle: week === 3 ? "Cutback long" : "RLRF long run",
        longDetail: "easy ต่อเนื่อง · ไม่ทำ fast finish เพราะ HYROX เป็น hard stimulus อีกหนึ่งวัน",
        longRpeRange: [2, 4],
      };

    case "saucony-test":
      return {
        tuesday: {
          kind: "quality",
          title: "10K tune-up · 6 × 1 นาที",
          detail: "วอร์ม 12 นาที · 6 × 1 นาทีที่ 10K effort / easy 90 วินาที · คูลดาวน์ 8 นาที",
          durationMinutes: 38,
          rpeRange: [6, 7],
        },
        wednesdayMinutes: 20,
        friday: easyRun("Pre-race easy", "25 นาที easy · ปิดด้วย 4 × 15 วินาที strides", 25, [2, 5]),
        longMinutes: 55,
        longTitle: "Benchmark-week long",
        longDetail: "ใช้เฉพาะเมื่อไม่ได้ลง benchmark",
        longRpeRange: [2, 4],
      };

    case "half-marathon-specific":
      return {
        tuesday: indexed(HALF_SPECIFIC_TUESDAYS, week),
        wednesdayMinutes: indexed([25, 30, 30, 25], week),
        friday: easyRun(
          "Easy support",
          `${indexed([45, 45, 50, 40], week)} นาที easy · รักษาขาให้สดสำหรับ long run`,
          indexed([45, 45, 50, 40], week),
        ),
        longMinutes: indexed([90, 100, 110, 95], week),
        longTitle: week === 3 ? "Absorb long" : "Half-specific long",
        longDetail: "easy ต่อเนื่อง · ซ้อมน้ำและเจลตามแผนวันแข่ง โดยไม่เร่งช่วงท้าย",
        longRpeRange: [2, 4],
        hyroxRpeRange: [6, 8],
        hyroxDetail: "คลาส 60 นาที · คุมจำนวนรอบและท่าวิ่ง ไม่ไล่ session max ช่วงสร้าง long run",
      };

    case "race-b-taper":
      return {
        tuesday: {
          kind: "quality",
          title: "HM activation · 3 × 5 นาที",
          detail: "วอร์ม 10 นาที · 3 × 5 นาทีที่ HM effort / easy 3 นาที · คูลดาวน์ 8 นาที",
          durationMinutes: 40,
          rpeRange: [5, 7],
        },
        wednesdayMinutes: 20,
        friday: {
          kind: "rest",
          title: "Pre-race rest",
          detail: "พัก เตรียมอุปกรณ์ และนอนให้พอ",
          durationMinutes: null,
          rpeRange: null,
        },
        longMinutes: 50,
        longTitle: "Taper long",
        longDetail: "easy เท่านั้น",
        longRpeRange: [2, 3],
        hyroxRpeRange: [5, 6],
      };

    case "absorb-recover":
      return {
        tuesday: easyRun("Post-race recovery", "25 นาทีเบามาก · หยุดถ้าฟอร์มเปลี่ยนหรือมีอาการเจ็บ", 25, [1, 3]),
        wednesdayMinutes: 20,
        friday: easyRun("Easy rebuild", "30 นาที easy · ยังไม่ทำ strides", 30, [2, 3]),
        longMinutes: 45,
        longTitle: "Recovery long",
        longDetail: "easy เท่านั้น · เป้าหมายคือจบแล้วรู้สึกว่ายังเหลือ",
        longRpeRange: [2, 3],
        hyroxRpeRange: [5, 7],
        hyroxDetail: "คลาส 60 นาทีแบบ controlled · ลดน้ำหนัก/รอบเพื่อฟื้นจาก Race B",
      };

    case "bangsaen-taper":
      if (week === 0) {
        return {
          tuesday: {
            kind: "quality",
            title: "Hill rhythm · 6 × 60 วินาที",
            detail: "วอร์ม 12 นาที · ขึ้นเนิน 6 × 60 วินาทีที่คุมฟอร์มได้ / jog ลง · คูลดาวน์ 10 นาที",
            durationMinutes: 45,
            rpeRange: [6, 7],
          },
          wednesdayMinutes: 25,
          friday: easyRun("Easy + strides", "35 นาที easy · ปิดด้วย 4 × 20 วินาที strides", 35, [2, 5]),
          longMinutes: 70,
          longTitle: "Taper long",
          longDetail: "easy ต่อเนื่อง · ไม่เก็บระยะเพิ่มนอกแผน",
          longRpeRange: [2, 4],
          hyroxRpeRange: [5, 6],
          hyroxDetail: "คลาสแบบ taper control · งด session max และลด volume ช่วงขา",
        };
      }
      return {
        tuesday: {
          kind: "quality",
          title: "Race activation · 3 × 3 นาที",
          detail: "วอร์ม 10 นาที · 3 × 3 นาทีที่ HM effort / easy 3 นาที · คูลดาวน์ 8 นาที",
          durationMinutes: 35,
          rpeRange: [5, 6],
        },
        wednesdayMinutes: 20,
        friday: easyRun("Pre-race shakeout", "20–25 นาที easy · หยุดตอนขายังสด", 22, [2, 3]),
        longMinutes: 40,
        longTitle: "Race-week easy",
        longDetail: "ใช้เฉพาะเมื่อไม่ได้ลง Race A",
        longRpeRange: [2, 3],
        hyroxRpeRange: [4, 5],
      };

    default:
      return {
        tuesday: easyRun("Easy run", "35 นาที easy", 35, [2, 3]),
        wednesdayMinutes: 20,
        friday: easyRun("Easy run", "35 นาที easy", 35, [2, 3]),
        longMinutes: 45,
        longTitle: "Easy long",
        longDetail: "easy ต่อเนื่อง",
        longRpeRange: [2, 4],
      };
  }
}

function weekdaysForPattern(pattern: PhaseWeekPattern): readonly WeekdaySlot[] {
  return [
    { offset: 0, kind: "rest", title: "Recovery buffer", detail: "พัก หรือ mobility เบา ๆ", durationMinutes: null, rpeRange: null, execution: "optional" },
    { offset: 1, ...pattern.tuesday },
    {
      offset: 2,
      kind: "easy",
      title: "Optional recovery",
      detail: `${pattern.wednesdayMinutes} นาทีเบามาก · ข้ามได้เมื่อขาล้าหรืองานหนัก`,
      durationMinutes: pattern.wednesdayMinutes,
      rpeRange: [1, 3],
      execution: "optional",
    },
    { offset: 3, kind: "rest", title: "Recovery buffer", detail: "พัก หรือ mobility เบา ๆ", durationMinutes: null, rpeRange: null, execution: "optional" },
    { offset: 4, ...pattern.friday },
  ];
}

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

  const phasePattern = weekPhase.id === "return-to-run"
    ? null
    : patternForPhase(weekPhase, weekStart);
  const weekdaySlots = phasePattern
    ? weekdaysForPattern(phasePattern)
    : RETURN_TO_RUN_WEEKDAYS;
  const hrSuffix = heartRateSuffix(options);
  const weekdays = weekdaySlots.map((slot) => {
    const plannedFor = addIsoDateDays(weekStart, slot.offset);
    const detail = slot.kind === "easy" ? `${slot.detail}${hrSuffix}` : slot.detail;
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
        durationRangeMinutes: slot.durationRangeMinutes,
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

  const returnWeek = phaseWeekIndex(weekStart, weekPhase);
  const longMinutes = phasePattern?.longMinutes ?? indexed([35, 40, 45, 50], returnWeek);
  // Saturday HYROX is already a hard stimulus. Keep the next-morning long run
  // conditional and capped; moving HYROX to Sunday retains the full Saturday
  // phase prescription.
  const prescribedLongMinutes = hyroxDay === "sat" ? Math.min(longMinutes, 90) : longMinutes;
  const longRange: [number, number] = hyroxDay === "sat"
    ? [Math.max(30, prescribedLongMinutes - 10), prescribedLongMinutes]
    : [Math.max(30, prescribedLongMinutes - 5), prescribedLongMinutes];
  const longTitle = phasePattern?.longTitle ?? "Easy long";
  const longDetail = phasePattern?.longDetail ?? "easy ต่อเนื่อง · สร้างเวลาอยู่บนขาโดยไม่เร่ง";
  const longRpeRange: [number, number] = phasePattern?.longRpeRange ?? [2, 4];
  const easyHeartRateRange = options.easyHrLow !== undefined && options.easyHrHigh !== undefined
    ? [Math.round(options.easyHrLow), Math.round(options.easyHrHigh)] as [number, number]
    : null;
  const hyroxRpeRange: [number, number] = phasePattern?.hyroxRpeRange ?? [7, 9];
  const defaultHyroxDetail = hyroxDay === "sat"
    ? "16:10 · คลาส 60 นาที · วันหนักหลัก"
    : "คลาส 60 นาที · ลด volume ช่วงขาหาก long run ยังตกค้าง";
  const hyroxDetail = phasePattern?.hyroxDetail ?? defaultHyroxDetail;

  const weekend = hyroxDay === "sat"
    ? [
        makeSession(
          saturday,
          "hyrox",
          "HYROX",
          hyroxDetail,
          prescription("hyrox", 60, { rpeRange: hyroxRpeRange }),
        ),
        makeSession(
          sunday,
          "long",
          longTitle,
          `${longRange[0]}–${longRange[1]} นาที · conditional · ${longDetail} · เช็กขา 10 นาทีแรกหลัง HYROX${hrSuffix}`,
          prescription("long", prescribedLongMinutes, {
            durationRangeMinutes: longRange,
            heartRateRange: easyHeartRateRange,
            rpeRange: longRpeRange,
            execution: "optional",
          }),
        ),
      ]
    : [
        makeSession(
          saturday,
          "long",
          longTitle,
          `${longRange[0]}–${longRange[1]} นาที · ${longDetail} · ไม่เร่งเพื่อชดเชยระยะ${hrSuffix}`,
          prescription("long", prescribedLongMinutes, {
            durationRangeMinutes: longRange,
            heartRateRange: easyHeartRateRange,
            rpeRange: longRpeRange,
          }),
        ),
        makeSession(
          sunday,
          "hyrox",
          "HYROX",
          hyroxDetail,
          prescription("hyrox", 60, { rpeRange: hyroxRpeRange }),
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

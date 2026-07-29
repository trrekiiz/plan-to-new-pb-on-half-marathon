/**
 * Calendar primitives for the 2026 Bangsaen21 training plan.
 *
 * Training dates are date-only values. A real timestamp is converted to the
 * athlete's Bangkok calendar day once, then all arithmetic is done in UTC so
 * DST or the machine's local timezone cannot move a session to another day.
 */

export const TRAINING_TIME_ZONE = "Asia/Bangkok" as const;

export type IsoDate = `${number}-${number}-${number}`;

export type IsoDateParts = {
  year: number;
  month: number;
  day: number;
};

export type IsoWeekRange = {
  start: IsoDate;
  end: IsoDate;
};

const MILLISECONDS_PER_DAY = 86_400_000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const bangkokDateFormatter = new Intl.DateTimeFormat("en-CA-u-ca-gregory-nu-latn", {
  timeZone: TRAINING_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

function dateFromIsoParts(parts: IsoDateParts): Date {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  return date;
}

export function isIsoDate(value: string): value is IsoDate {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return false;

  const parts: IsoDateParts = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };

  if (parts.year < 1 || parts.month < 1 || parts.month > 12 || parts.day < 1 || parts.day > 31) {
    return false;
  }

  const date = dateFromIsoParts(parts);
  return (
    date.getUTCFullYear() === parts.year
    && date.getUTCMonth() === parts.month - 1
    && date.getUTCDate() === parts.day
  );
}

export function parseIsoDate(isoDate: string): IsoDateParts {
  if (!isIsoDate(isoDate)) {
    throw new RangeError(`Invalid ISO date: ${isoDate}`);
  }

  return {
    year: Number(isoDate.slice(0, 4)),
    month: Number(isoDate.slice(5, 7)),
    day: Number(isoDate.slice(8, 10)),
  };
}

export function isoDateFromParts(parts: IsoDateParts): IsoDate {
  const value = `${String(parts.year).padStart(4, "0")}-${padTwo(parts.month)}-${padTwo(parts.day)}`;
  if (!isIsoDate(value)) {
    throw new RangeError(`Invalid ISO date parts: ${JSON.stringify(parts)}`);
  }
  return value;
}

/** Return the Gregorian date in Bangkok for a real instant. */
export function toBangkokIsoDate(instant: Date = new Date()): IsoDate {
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError("Cannot derive a Bangkok date from an invalid Date");
  }

  const parts = bangkokDateFormatter.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): string => {
    const value = parts.find((item) => item.type === type)?.value;
    if (!value) throw new RangeError(`Bangkok date formatter did not return ${type}`);
    return value;
  };

  return isoDateFromParts({
    year: Number(part("year")),
    month: Number(part("month")),
    day: Number(part("day")),
  });
}

/** Milliseconds until the next Bangkok calendar day begins. */
export function millisecondsUntilBangkokDateChange(instant: Date = new Date()): number {
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError("Cannot calculate rollover from an invalid Date");
  }

  const tomorrow = addIsoDateDays(toBangkokIsoDate(instant), 1);
  const nextMidnight = Date.parse(`${tomorrow}T00:00:00+07:00`);
  return Math.max(0, nextMidnight - instant.getTime());
}

export function addIsoDateDays(isoDate: IsoDate, amount: number): IsoDate {
  if (!Number.isInteger(amount)) {
    throw new RangeError(`Day amount must be an integer: ${amount}`);
  }

  const date = dateFromIsoParts(parseIsoDate(isoDate));
  date.setUTCDate(date.getUTCDate() + amount);
  return isoDateFromParts({
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  });
}

/** Number of calendar days from `fromDate` to `toDate` (to - from). */
export function differenceInIsoDateDays(fromDate: IsoDate, toDate: IsoDate): number {
  const from = dateFromIsoParts(parseIsoDate(fromDate)).getTime();
  const to = dateFromIsoParts(parseIsoDate(toDate)).getTime();
  return (to - from) / MILLISECONDS_PER_DAY;
}

/** Monday containing `isoDate`, following ISO-8601 week boundaries. */
export function startOfIsoWeek(isoDate: IsoDate): IsoDate {
  const date = dateFromIsoParts(parseIsoDate(isoDate));
  const sundayBasedDay = date.getUTCDay();
  const daysSinceMonday = (sundayBasedDay + 6) % 7;
  return addIsoDateDays(isoDate, -daysSinceMonday);
}

export function endOfIsoWeek(isoDate: IsoDate): IsoDate {
  return addIsoDateDays(startOfIsoWeek(isoDate), 6);
}

export function getIsoWeekRange(isoDate: IsoDate): IsoWeekRange {
  const start = startOfIsoWeek(isoDate);
  return { start, end: addIsoDateDays(start, 6) };
}

const THAI_WEEKDAYS = {
  narrow: ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."],
  short: ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"],
  long: ["วันอาทิตย์", "วันจันทร์", "วันอังคาร", "วันพุธ", "วันพฤหัสบดี", "วันศุกร์", "วันเสาร์"],
} as const;

const THAI_MONTHS = {
  short: ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."],
  long: ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"],
} as const;

export type ThaiWeekdayStyle = keyof typeof THAI_WEEKDAYS;
export type ThaiMonthStyle = keyof typeof THAI_MONTHS;
export type ThaiYearSystem = "gregorian" | "buddhist";

export type ThaiDateFormatOptions = {
  month?: ThaiMonthStyle;
  includeYear?: boolean;
  yearSystem?: ThaiYearSystem;
};

export type ThaiWeekdayDateFormatOptions = ThaiDateFormatOptions & {
  weekday?: ThaiWeekdayStyle;
  separator?: string;
};

function displayYear(year: number, system: ThaiYearSystem): number {
  return system === "buddhist" ? year + 543 : year;
}

function isoDateAsUtcDate(isoDate: IsoDate): Date {
  return dateFromIsoParts(parseIsoDate(isoDate));
}

export function formatThaiWeekday(isoDate: IsoDate, style: ThaiWeekdayStyle = "long"): string {
  return THAI_WEEKDAYS[style][isoDateAsUtcDate(isoDate).getUTCDay()];
}

/** Example: `22 ก.ค. 2026`. */
export function formatThaiDate(isoDate: IsoDate, options: ThaiDateFormatOptions = {}): string {
  const { month = "short", includeYear = true, yearSystem = "gregorian" } = options;
  const parts = parseIsoDate(isoDate);
  const date = `${parts.day} ${THAI_MONTHS[month][parts.month - 1]}`;
  return includeYear ? `${date} ${displayYear(parts.year, yearSystem)}` : date;
}

/** Example: `วันพุธ · 22 ก.ค.`. */
export function formatThaiWeekdayDate(
  isoDate: IsoDate,
  options: ThaiWeekdayDateFormatOptions = {},
): string {
  const {
    weekday = "long",
    separator = " · ",
    month = "short",
    includeYear = false,
    yearSystem = "gregorian",
  } = options;

  return `${formatThaiWeekday(isoDate, weekday)}${separator}${formatThaiDate(isoDate, {
    month,
    includeYear,
    yearSystem,
  })}`;
}

export type ThaiDateRangeFormatOptions = ThaiDateFormatOptions;

/** Condense shared month/year components, e.g. `20–26 กรกฎาคม 2026`. */
export function formatThaiDateRange(
  startDate: IsoDate,
  endDate: IsoDate,
  options: ThaiDateRangeFormatOptions = {},
): string {
  if (differenceInIsoDateDays(startDate, endDate) < 0) {
    throw new RangeError(`Date range ends before it starts: ${startDate}..${endDate}`);
  }

  const { month = "long", includeYear = true, yearSystem = "gregorian" } = options;
  const start = parseIsoDate(startDate);
  const end = parseIsoDate(endDate);
  const startYear = displayYear(start.year, yearSystem);
  const endYear = displayYear(end.year, yearSystem);
  const startMonth = THAI_MONTHS[month][start.month - 1];
  const endMonth = THAI_MONTHS[month][end.month - 1];

  if (start.year === end.year && start.month === end.month) {
    return `${start.day}–${end.day} ${endMonth}${includeYear ? ` ${endYear}` : ""}`;
  }

  if (start.year === end.year) {
    return `${start.day} ${startMonth}–${end.day} ${endMonth}${includeYear ? ` ${endYear}` : ""}`;
  }

  const startLabel = `${start.day} ${startMonth}${includeYear ? ` ${startYear}` : ""}`;
  const endLabel = `${end.day} ${endMonth}${includeYear ? ` ${endYear}` : ""}`;
  return `${startLabel}–${endLabel}`;
}

/** Format the Monday-Sunday week containing `isoDate`. */
export function formatThaiWeekRange(isoDate: IsoDate, options: ThaiDateRangeFormatOptions = {}): string {
  const range = getIsoWeekRange(isoDate);
  return formatThaiDateRange(range.start, range.end, options);
}

export const TRAINING_PLAN_START_DATE: IsoDate = "2026-07-20";
export const TRAINING_PLAN_END_DATE: IsoDate = "2026-12-20";

export type TrainingPhaseDefinition = {
  id: string;
  number: string;
  startDate: IsoDate;
  endDate: IsoDate;
  title: string;
  detail: string;
};

export type TrainingPhaseStatus = "past" | "active" | "upcoming";

export type TrainingPhase = TrainingPhaseDefinition & {
  status: TrainingPhaseStatus;
};

export const TRAINING_PHASE_DEFINITIONS: readonly TrainingPhaseDefinition[] = [
  {
    id: "return-to-run",
    number: "01",
    startDate: "2026-07-20",
    endDate: "2026-08-16",
    title: "Return to run",
    detail: "สร้างความสม่ำเสมอ 3 วันวิ่ง โดยไม่เจ็บ",
  },
  {
    id: "aerobic-base",
    number: "02",
    startDate: "2026-08-17",
    endDate: "2026-09-13",
    title: "Aerobic base",
    detail: "ขยับ long run สู่ 75–90 นาที และเตรียมรับ Key Run โดยไม่เพิ่มวันหนัก",
  },
  {
    id: "rlrf",
    number: "03",
    startDate: "2026-09-14",
    endDate: "2026-10-18",
    title: "RLRF · speed / tempo rotation",
    detail: "สลับ Key Run 1 และ 2 รายสัปดาห์ เพราะ HYROX นับเป็น hard stimulus",
  },
  {
    id: "saucony-test",
    number: "04",
    startDate: "2026-10-19",
    endDate: "2026-10-25",
    title: "Saucony test week",
    detail: "ลดโหลดและใช้ 10.6K เป็น benchmark ไม่ใช่ A Race",
  },
  {
    id: "half-marathon-specific",
    number: "05",
    startDate: "2026-10-26",
    endDate: "2026-11-22",
    title: "Half marathon specific",
    detail: "Long run, HM effort และความทนทานช่วงท้าย",
  },
  {
    id: "race-b-taper",
    number: "06",
    startDate: "2026-11-23",
    endDate: "2026-11-28",
    title: "Race B taper",
    detail: "ลดความล้าและใช้ ATM เป็น dress rehearsal",
  },
  {
    id: "absorb-recover",
    number: "07",
    startDate: "2026-11-29",
    endDate: "2026-12-06",
    title: "Absorb & recover",
    detail: "ฟื้นจาก Race B โดยรักษาความถี่แต่ลดโหลด",
  },
  {
    id: "bangsaen-taper",
    number: "08",
    startDate: "2026-12-07",
    endDate: "2026-12-20",
    title: "Bangsaen sharpen + taper",
    detail: "จำลอง effort เนินสั้น ๆ แล้วเข้าสู่ Race A อย่างสด",
  },
];

export function getTrainingPhaseStatus(today: IsoDate, phase: TrainingPhaseDefinition): TrainingPhaseStatus {
  if (today < phase.startDate) return "upcoming";
  if (today > phase.endDate) return "past";
  return "active";
}

export function getTrainingPhases(now: Date = new Date()): TrainingPhase[] {
  const today = toBangkokIsoDate(now);
  return TRAINING_PHASE_DEFINITIONS.map((phase) => ({
    ...phase,
    status: getTrainingPhaseStatus(today, phase),
  }));
}

export function getActiveTrainingPhase(now: Date = new Date()): TrainingPhase | null {
  return getTrainingPhases(now).find((phase) => phase.status === "active") ?? null;
}

export type RaceRole = "Benchmark" | "Race B" | "Race A";

export type RaceDefinition = {
  id: string;
  date: IsoDate;
  name: string;
  distance: string;
  role: RaceRole;
  purpose: string;
};

export type RaceCountdownStatus = "upcoming" | "today" | "past";

export type RaceCountdown = RaceDefinition & {
  daysUntil: number;
  status: RaceCountdownStatus;
};

export const RACE_DEFINITIONS: readonly RaceDefinition[] = [
  {
    id: "saucony-10k",
    date: "2026-10-25",
    name: "Saucony 10K",
    distance: "10.6 กม.",
    role: "Benchmark",
    purpose: "ทดสอบความเร็ว 10K",
  },
  {
    id: "amazing-thailand-marathon-bangkok",
    date: "2026-11-28",
    name: "Amazing Thailand Marathon Bangkok",
    distance: "Half Marathon",
    role: "Race B",
    purpose: "Dress rehearsal ก่อนสนามเป้าหมาย",
  },
  {
    id: "bangsaen21",
    date: "2026-12-20",
    name: "Bangsaen21",
    distance: "21.1 กม.",
    role: "Race A",
    purpose: "เป้าหมาย Sub-2",
  },
];

function raceCountdownStatus(daysUntil: number): RaceCountdownStatus {
  if (daysUntil > 0) return "upcoming";
  if (daysUntil < 0) return "past";
  return "today";
}

export function getRaceCountdowns(now: Date = new Date()): RaceCountdown[] {
  const today = toBangkokIsoDate(now);
  return RACE_DEFINITIONS.map((race) => {
    const daysUntil = differenceInIsoDateDays(today, race.date);
    return { ...race, daysUntil, status: raceCountdownStatus(daysUntil) };
  });
}

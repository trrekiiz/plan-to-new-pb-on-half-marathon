import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addIsoDateDays,
  differenceInIsoDateDays,
  endOfIsoWeek,
  formatThaiDate,
  formatThaiDateRange,
  formatThaiWeekRange,
  formatThaiWeekdayDate,
  getActiveTrainingPhase,
  getRaceCountdowns,
  getTrainingPhases,
  millisecondsUntilBangkokDateChange,
  startOfIsoWeek,
  toBangkokIsoDate,
} from "../src/lib/training-calendar.ts";

describe("Bangkok calendar date", () => {
  it("changes date at Bangkok midnight, independent of the host timezone", () => {
    assert.equal(toBangkokIsoDate(new Date("2026-07-21T16:59:59.999Z")), "2026-07-21");
    assert.equal(toBangkokIsoDate(new Date("2026-07-21T17:00:00.000Z")), "2026-07-22");
  });

  it("schedules rollover at the next Bangkok midnight", () => {
    assert.equal(
      millisecondsUntilBangkokDateChange(new Date("2026-07-21T16:59:59.500Z")),
      500,
    );
    assert.equal(
      millisecondsUntilBangkokDateChange(new Date("2026-07-21T17:00:00.000Z")),
      86_400_000,
    );
  });
});

describe("ISO date-only arithmetic", () => {
  it("adds over month and leap-year boundaries", () => {
    assert.equal(addIsoDateDays("2026-07-31", 1), "2026-08-01");
    assert.equal(addIsoDateDays("2028-02-28", 1), "2028-02-29");
  });

  it("returns signed calendar-day differences", () => {
    assert.equal(differenceInIsoDateDays("2026-07-22", "2026-10-25"), 95);
    assert.equal(differenceInIsoDateDays("2026-10-25", "2026-07-22"), -95);
  });
});

describe("Monday-based training weeks", () => {
  it("finds Monday and Sunday around a Wednesday", () => {
    assert.equal(startOfIsoWeek("2026-07-22"), "2026-07-20");
    assert.equal(endOfIsoWeek("2026-07-22"), "2026-07-26");
  });

  it("keeps a Monday as the start of its own week", () => {
    assert.equal(startOfIsoWeek("2026-07-20"), "2026-07-20");
  });
});

describe("Thai labels", () => {
  it("formats weekday, date and same-month week range", () => {
    assert.equal(formatThaiWeekdayDate("2026-07-22"), "วันพุธ · 22 ก.ค.");
    assert.equal(formatThaiDate("2026-07-22"), "22 ก.ค. 2026");
    assert.equal(formatThaiWeekRange("2026-07-22"), "20–26 กรกฎาคม 2026");
  });

  it("formats ranges spanning months and supports Buddhist years", () => {
    assert.equal(formatThaiDateRange("2026-07-27", "2026-08-02"), "27 กรกฎาคม–2 สิงหาคม 2026");
    assert.equal(
      formatThaiDateRange("2026-12-28", "2027-01-03", { yearSystem: "buddhist" }),
      "28 ธันวาคม 2569–3 มกราคม 2570",
    );
  });
});

describe("training timeline", () => {
  it("derives past, active and upcoming phases from injected now", () => {
    const phases = getTrainingPhases(new Date("2026-08-16T17:00:00.000Z")); // 17 Aug in Bangkok
    assert.equal(phases[0].status, "past");
    assert.equal(phases[1].status, "active");
    assert.equal(phases[2].status, "upcoming");
    assert.equal(getActiveTrainingPhase(new Date("2026-08-16T17:00:00.000Z"))?.id, "aerobic-base");
  });

  it("has no active phase after race day", () => {
    assert.equal(getActiveTrainingPhase(new Date("2026-12-20T17:00:00.000Z")), null);
  });
});

describe("race countdowns", () => {
  it("calculates live countdowns from Bangkok today", () => {
    const races = getRaceCountdowns(new Date("2026-07-21T17:00:00.000Z"));
    assert.deepEqual(races.map(({ daysUntil, status }) => ({ daysUntil, status })), [
      { daysUntil: 95, status: "upcoming" },
      { daysUntil: 129, status: "upcoming" },
      { daysUntil: 151, status: "upcoming" },
    ]);
  });

  it("marks the race date as today", () => {
    const races = getRaceCountdowns(new Date("2026-10-24T17:00:00.000Z"));
    assert.equal(races[0].daysUntil, 0);
    assert.equal(races[0].status, "today");
  });
});

import { describe, expect, test } from "vitest";
import {
  csvField,
  dayMinutes,
  isLongOpenShift,
  nextWeekStart,
  payrollCsv,
  rateOn,
  shopDayStart,
  shopInstant,
  shopWallTime,
  shopWeekStart,
  weekTotals,
} from "./timesheet";

const HOUR = 3_600_000;
const MIN = 60_000;

/** A wall-clock time in Granbury, as an instant. CST is UTC-6, CDT UTC-5. */
function central(iso: string, offsetHours: 5 | 6): number {
  return Date.parse(`${iso}Z`) + offsetHours * HOUR;
}

describe("shopWeekStart", () => {
  test("is Monday 00:00 in Granbury for a mid-week instant", () => {
    // Wed 17 Dec 2026, 14:30 CST.
    const wed = central("2026-12-16T14:30:00", 6);
    expect(shopWeekStart(wed)).toBe(central("2026-12-14T00:00:00", 6));
  });

  test("Sunday night still belongs to the week that began the Monday before", () => {
    // Sun 20 Dec 2026, 23:59 CST is 05:59 UTC Monday.
    const sunNight = central("2026-12-20T23:59:00", 6);
    expect(shopWeekStart(sunNight)).toBe(central("2026-12-14T00:00:00", 6));
  });

  test("Monday midnight starts a new week", () => {
    const mon = central("2026-12-21T00:00:00", 6);
    expect(shopWeekStart(mon)).toBe(mon);
  });

  test("follows the daylight-saving switch", () => {
    // DST began Sun 8 Mar 2026; Monday 9 Mar is CDT (UTC-5).
    const tue = central("2026-03-10T09:00:00", 5);
    expect(shopWeekStart(tue)).toBe(central("2026-03-09T00:00:00", 5));
  });
});

describe("shopDayStart", () => {
  test("is 00:00 Granbury time, even after 6pm when UTC has rolled over", () => {
    const evening = central("2026-12-16T19:00:00", 6);
    expect(shopDayStart(evening)).toBe(central("2026-12-16T00:00:00", 6));
  });
});

describe("nextWeekStart", () => {
  test("is seven calendar days on, even across a DST change", () => {
    // Week of Mon 2 Mar 2026 (CST) ends at Mon 9 Mar 00:00 CDT: 167 hours.
    const start = central("2026-03-02T00:00:00", 6);
    const next = nextWeekStart(start);
    expect(next).toBe(central("2026-03-09T00:00:00", 5));
    expect(next - start).toBe(167 * HOUR);
  });
});

describe("weekTotals", () => {
  const week = central("2026-12-14T00:00:00", 6);

  test("counts work, leaves breaks unpaid", () => {
    const t = weekTotals(
      [
        { kind: "shop", startedAt: week + 7 * HOUR, endedAt: week + 11 * HOUR },
        {
          kind: "break",
          startedAt: week + 11 * HOUR,
          endedAt: week + 11 * HOUR + 30 * MIN,
        },
        {
          kind: "job",
          startedAt: week + 11 * HOUR + 30 * MIN,
          endedAt: week + 15 * HOUR + 30 * MIN,
        },
      ],
      week,
      week + 7 * 24 * HOUR,
    );
    expect(t).toEqual({
      workedMinutes: 480,
      breakMinutes: 30,
      regularMinutes: 480,
      overtimeMinutes: 0,
    });
  });

  test("work past 40 hours in the week is overtime", () => {
    const days = [0, 1, 2, 3, 4].map((d) => ({
      kind: "shop" as const,
      startedAt: week + d * 24 * HOUR + 6 * HOUR,
      endedAt: week + d * 24 * HOUR + 15 * HOUR, // 9 hours
    }));
    const t = weekTotals(days, week, week + 7 * 24 * HOUR);
    expect(t.workedMinutes).toBe(45 * 60);
    expect(t.regularMinutes).toBe(40 * 60);
    expect(t.overtimeMinutes).toBe(5 * 60);
  });

  test("an entry that crosses into next week is split at the boundary", () => {
    const next = nextWeekStart(week);
    const entry = {
      kind: "shop" as const,
      startedAt: next - 2 * HOUR,
      endedAt: next + 3 * HOUR,
    };
    expect(weekTotals([entry], week, next + 7 * 24 * HOUR).workedMinutes).toBe(
      120,
    );
    expect(weekTotals([entry], next, next + 7 * 24 * HOUR).workedMinutes).toBe(
      180,
    );
  });

  test("an open entry counts up to now", () => {
    const t = weekTotals(
      [{ kind: "shop", startedAt: week + 8 * HOUR }],
      week,
      week + 10 * HOUR,
    );
    expect(t.workedMinutes).toBe(120);
  });
});

describe("isLongOpenShift", () => {
  test("flags a shift open past 12 hours, never a closed one", () => {
    const start = 1_000_000;
    expect(isLongOpenShift({ startedAt: start }, start + 12 * HOUR)).toBe(
      false,
    );
    expect(isLongOpenShift({ startedAt: start }, start + 12 * HOUR + 1)).toBe(
      true,
    );
    expect(
      isLongOpenShift(
        { startedAt: start, endedAt: start + 13 * HOUR },
        start + 20 * HOUR,
      ),
    ).toBe(false);
  });
});

describe("rateOn", () => {
  const rates = [
    { centsPerHour: 2000, effectiveFrom: 100 },
    { centsPerHour: 2500, effectiveFrom: 500 },
  ];
  test("uses the latest rate in effect at that moment", () => {
    expect(rateOn(rates, 50)).toBeNull();
    expect(rateOn(rates, 100)).toBe(2000);
    expect(rateOn(rates, 499)).toBe(2000);
    expect(rateOn(rates, 500)).toBe(2500);
  });
});

describe("payroll CSV", () => {
  test("escapes commas, quotes and formula-leading characters", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField('Lee, "Bud"')).toBe('"Lee, ""Bud"""');
    expect(csvField("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
  });

  test("one row per person: hours, overtime at time and a half, and whether the week was approved", () => {
    const csv = payrollCsv("2026-12-14", [
      {
        name: "Eli Park",
        email: "employee@tidwellwelding.test",
        regularMinutes: 2400,
        overtimeMinutes: 90,
        centsPerHour: 2000,
        approved: true,
      },
      {
        name: "No Rate",
        email: "x@example.com",
        regularMinutes: 60,
        overtimeMinutes: 0,
        centsPerHour: null,
        approved: false,
      },
    ]);
    expect(csv.split("\r\n")).toEqual([
      "week_start,name,email,regular_hours,overtime_hours,rate_per_hour,regular_pay,overtime_pay,total_pay,week_approved",
      "2026-12-14,Eli Park,employee@tidwellwelding.test,40.00,1.50,20.00,800.00,45.00,845.00,yes",
      "2026-12-14,No Rate,x@example.com,1.00,0.00,,,,,no",
    ]);
  });
});

describe("rounding", () => {
  test("many short entries are summed before rounding, so no minute is lost per switch", () => {
    const week = central("2026-12-14T00:00:00", 6);
    // Sixty 59.5-second entries: 59.5 minutes. Rounding each down would say 0.
    const entries = Array.from({ length: 60 }, (_, i) => ({
      kind: "shop" as const,
      startedAt: week + i * 60_000,
      endedAt: week + i * 60_000 + 59_500,
    }));
    expect(weekTotals(entries, week, week + 2 * 3_600_000).workedMinutes).toBe(
      60,
    );
  });
});

describe("shop wall time", () => {
  test("round-trips a Granbury date and time on both sides of DST", () => {
    for (const [y, mo, d, h, mi] of [
      [2026, 1, 15, 7, 5],
      [2026, 7, 15, 16, 45],
    ] as const) {
      const ms = shopInstant(y, mo, d, h, mi);
      expect(shopWallTime(ms)).toMatchObject({
        year: y,
        month: mo,
        day: d,
        hour: h,
        minute: mi,
      });
    }
    expect(shopInstant(2026, 7, 15, 16, 45)).toBe(
      central("2026-07-15T16:45:00", 5),
    );
  });
});

describe("dayMinutes", () => {
  const monday = central("2026-12-14T00:00:00", 6);
  const work = (startedAt: number, endedAt?: number) => ({
    kind: "shop" as const,
    startedAt,
    endedAt,
  });

  test("splits a stretch at midnight, leaves breaks out and counts an open one", () => {
    const now = monday + 50 * HOUR;
    const entries = [
      work(monday + 22 * HOUR, monday + 27 * HOUR),
      {
        ...work(monday + 27 * HOUR, monday + 28 * HOUR),
        kind: "break" as const,
      },
      work(monday + 49 * HOUR),
    ];
    expect(dayMinutes(entries, monday, now)).toEqual([
      120, 180, 60, 0, 0, 0, 0,
    ]);
  });

  test("adds up to the week's own total, seconds and all", () => {
    const entries = Array.from({ length: 7 }, (_, day) =>
      work(monday + day * 24 * HOUR, monday + day * 24 * HOUR + HOUR + 29_000),
    );
    const now = monday + 7 * 24 * HOUR;
    const days = dayMinutes(entries, monday, now);
    expect(days.reduce((a, b) => a + b, 0)).toBe(
      weekTotals(entries, monday, now).workedMinutes,
    );
    expect(days.reduce((a, b) => a + b, 0)).toBe(423);
  });

  test("the day the clocks go forward is an hour short", () => {
    // Sunday, March 14, 2027.
    const week = central("2027-03-08T00:00:00", 6);
    const next = central("2027-03-15T00:00:00", 5);
    expect(dayMinutes([work(week, next)], week, next)).toEqual([
      1440, 1440, 1440, 1440, 1440, 1440, 1380,
    ]);
  });
});

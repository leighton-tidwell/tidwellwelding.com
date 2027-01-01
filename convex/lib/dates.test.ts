import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import {
  addDays,
  dayOf,
  dayProblem,
  dayTimeProblem,
  dayTimeToInstant,
  dayToInstant,
  repeatedTime,
  requireDate,
  requireDueDay,
  sameDay,
} from "./dates";

/** What requireDate told the caller, or null when it let the date through. */
function refusal(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    return String((error as ConvexError<string>).data);
  }
}

describe("a date typed into a date box", () => {
  it("is fine when it is a real day in a year the shop could mean", () => {
    expect(dayProblem("2027-03-14")).toBeNull();
    expect(dayProblem("2000-01-01")).toBeNull();
    expect(dayProblem("2100-12-31")).toBeNull();
  });

  // A browser sends "0005-03-14" when someone types 5 as the year.
  it.each(["0005-03-14", "0099-12-31", "1999-12-31", "2101-01-01"])(
    "asks for a sensible year when given %s",
    (value) => {
      expect(dayProblem(value)).toBe("Enter a year from 2000 to 2100.");
      expect(dayToInstant(value)).toBeNull();
    },
  );

  it.each([
    "2027-02-31",
    "2027-13-01",
    "2027-00-10",
    "2027-04-31",
    "2027-02-29",
  ])("refuses %s, a day that is not on the calendar", (value) => {
    expect(dayProblem(value)).toBe("Enter a full date, like 03/14/2027.");
    expect(dayToInstant(value)).toBeNull();
  });

  it("accepts February 29th only in a leap year", () => {
    expect(dayProblem("2028-02-29")).toBeNull();
  });

  it.each(["not-a-date", "2027-3-14", "12027-03-14", "03/14/2027"])(
    "refuses %s, which is not a date at all",
    (value) => {
      expect(dayProblem(value)).toBe("Enter a full date, like 03/14/2027.");
    },
  );

  it("lets an empty box through unless the date is required", () => {
    expect(dayProblem("")).toBeNull();
    expect(dayProblem("", { required: true })).toBe(
      "Enter a full date, like 03/14/2027.",
    );
  });

  it("refuses a day before the earliest one allowed, and says why", () => {
    const rule = { notBefore: { day: "2026-12-21", message: "Too early." } };
    expect(dayProblem("2026-12-20", rule)).toBe("Too early.");
    expect(dayProblem("2026-12-21", rule)).toBeNull();
    expect(dayProblem("2026-12-22", rule)).toBeNull();
  });

  it("refuses a day after the latest one allowed, and says why", () => {
    const rule = { notAfter: { day: "2026-12-21", message: "Too late." } };
    expect(dayProblem("2026-12-22", rule)).toBe("Too late.");
    expect(dayProblem("2026-12-21", rule)).toBeNull();
  });
});

describe("a date and time typed into a time box", () => {
  it("is fine when the day and the time both exist", () => {
    expect(dayTimeProblem("2026-12-21T07:30")).toBeNull();
    // 7:30 in the morning in Granbury is 13:30 UTC in winter.
    expect(dayTimeToInstant("2026-12-21T07:30")).toBe(
      Date.UTC(2026, 11, 21, 13, 30),
    );
  });

  it("asks for a sensible year", () => {
    expect(dayTimeProblem("0026-12-21T07:30")).toBe(
      "Enter a year from 2000 to 2100.",
    );
    expect(dayTimeToInstant("0026-12-21T07:30")).toBeNull();
  });

  it("refuses the hour the clocks skip in spring", () => {
    expect(dayTimeProblem("2027-03-14T02:30")).toBe(
      "The clocks skip that hour in spring. Enter a time before or after.",
    );
    expect(dayTimeToInstant("2027-03-14T02:30")).toBeNull();
    // The minutes on both sides exist, and so does the hour that repeats in fall.
    for (const fine of [
      "2027-03-14T01:59",
      "2027-03-14T03:00",
      "2026-11-01T01:30",
    ]) {
      expect(dayTimeProblem(fine)).toBeNull();
    }
  });

  it("names both times a clock reads 1:30 the night the clocks go back", () => {
    const both = {
      first: Date.UTC(2026, 10, 1, 6, 30),
      second: Date.UTC(2026, 10, 1, 7, 30),
    };
    expect(repeatedTime("2026-11-01T01:30")).toEqual(both);
    // The minutes on both sides come once, like the night they go forward.
    for (const once of [
      "2026-11-01T00:59",
      "2026-11-01T02:00",
      "2027-03-14T01:30",
      "2027-03-14T03:30",
      "not a time",
    ]) {
      expect(repeatedTime(once)).toBeNull();
    }
  });

  it.each(["2026-02-30T07:30", "2026-12-21T24:00", "2026-12-21T07:60", ""])(
    "refuses %s",
    (value) => {
      expect(dayTimeProblem(value)).toBe("Enter a full date and time.");
      expect(dayTimeToInstant(value)).toBeNull();
    },
  );
});

describe("a date the server is sent", () => {
  const noon = Date.UTC(2026, 11, 21, 18);

  it("is passed through when it is real", () => {
    expect(requireDate(noon, "Due date")).toBe(noon);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 1e300, -1e300])(
    "refuses %s, which no calendar can show",
    (ms) => {
      expect(refusal(() => requireDate(ms, "Due date"))).toBe(
        "Due date is not a date.",
      );
    },
  );

  it("refuses a year the shop could not mean", () => {
    // Year 5, as a date box sends it when someone types "0005".
    const yearFive = new Date(Date.UTC(2000, 5, 1, 18)).setUTCFullYear(5);
    expect(refusal(() => requireDate(yearFive, "Due date"))).toBe(
      "Due date needs a year from 2000 to 2100.",
    );
    expect(
      refusal(() => requireDate(Date.UTC(2101, 0, 2, 18), "Due date")),
    ).toBe("Due date needs a year from 2000 to 2100.");
  });

  // A formatted year has no era, so 2050 BC reads back as "2050".
  it("refuses a year before year one, however its digits read", () => {
    const bc2050 = -126_814_334_400_000;
    expect(new Date(bc2050).getUTCFullYear()).toBe(-2049);
    expect(refusal(() => requireDate(bc2050, "Due date"))).toBe(
      "Due date needs a year from 2000 to 2100.",
    );
  });

  it("takes the first and last moments of the range, and nothing past them", () => {
    // Midnight in Granbury is 06:00 UTC in January.
    const first = Date.UTC(2000, 0, 1, 6);
    const last = Date.UTC(2101, 0, 1, 6) - 1;
    expect(requireDate(first, "Due date")).toBe(first);
    expect(requireDate(last, "Due date")).toBe(last);
    expect(refusal(() => requireDate(first - 1, "Due date"))).not.toBeNull();
    expect(refusal(() => requireDate(last + 1, "Due date"))).not.toBeNull();
  });

  it("reaches further back when the rule says so", () => {
    const hired = Date.UTC(1987, 4, 4, 18);
    expect(refusal(() => requireDate(hired, "Hire date"))).not.toBeNull();
    expect(requireDate(hired, "Hire date", { minYear: 1950 })).toBe(hired);
  });

  it("refuses a day before the earliest allowed, but not that day itself", () => {
    const rule = { notBefore: { at: noon, message: "Too early." } };
    const yesterday = noon - 24 * 60 * 60 * 1000;
    expect(refusal(() => requireDate(yesterday, "Due date", rule))).toBe(
      "Too early.",
    );
    // Earlier on the same Granbury day still counts as that day.
    expect(requireDate(noon - 5 * 60 * 60 * 1000, "Due date", rule)).toBe(
      noon - 5 * 60 * 60 * 1000,
    );
  });
});

describe("calendar days", () => {
  it("reads an instant as the Granbury day, not the UTC one", () => {
    expect(dayOf(Date.UTC(2026, 7, 31, 1))).toBe("2026-08-30");
  });

  it("counts days across a month and a year end", () => {
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addDays("2028-02-25", 7)).toBe("2028-03-03");
  });

  it("will not count from a day that does not exist", () => {
    expect(() => addDays("2027-02-31", 7)).toThrow("not a day");
  });

  it("knows when two instants are the same day", () => {
    const morning = Date.UTC(2026, 11, 21, 14);
    expect(sameDay(morning, Date.UTC(2026, 11, 21, 23))).toBe(true);
    expect(sameDay(morning, Date.UTC(2026, 11, 22, 14))).toBe(false);
    expect(sameDay(morning, undefined)).toBe(false);
    expect(sameDay(Number.NaN, Number.NaN)).toBe(false);
    // The same month and day in 2050 BC reads "2050-06-01" as well.
    const bc2050 = -126_814_334_400_000;
    const ad = dayToInstant(dayOf(bc2050)) as number;
    expect(dayOf(ad)).toBe(dayOf(bc2050));
    expect(sameDay(bc2050, ad)).toBe(false);
  });
});

describe("requireDueDay", () => {
  const PAST = "Choose today or a later day.";
  const FAR = "Choose a day within one year.";
  const noon = Date.UTC(2027, 2, 10, 18);

  it("takes today to the same date next year", () => {
    expect(requireDueDay("2027-03-10", noon)).toBe("2027-03-10");
    expect(requireDueDay(" 2028-03-10 ", noon)).toBe("2028-03-10");
    expect(refusal(() => requireDueDay("2027-03-09", noon))).toBe(PAST);
    expect(refusal(() => requireDueDay("2028-03-11", noon))).toBe(FAR);
  });

  it("takes only a day that exists", () => {
    for (const day of ["2027-04-31", "2027-02-29", "03/14/2027", ""]) {
      expect(refusal(() => requireDueDay(day, noon))).toBe(
        "Enter a full date, like 03/14/2027.",
      );
    }
  });

  it.each([
    // Granbury is 6 hours behind UTC in winter and 5 in summer.
    ["winter", "2027-01-14", "2027-01-15", Date.UTC(2027, 0, 15, 6)],
    ["summer", "2027-07-14", "2027-07-15", Date.UTC(2027, 6, 15, 5)],
  ])("starts a new day at midnight in Granbury, in %s", (_, day, next, at) => {
    expect(requireDueDay(day, at - 1)).toBe(day);
    expect(refusal(() => requireDueDay(day, at))).toBe(PAST);
    expect(requireDueDay(next, at)).toBe(next);
  });

  it("ends on February 28 when next year has no 29th", () => {
    const leapDay = Date.UTC(2028, 1, 29, 18);
    expect(requireDueDay("2029-02-28", leapDay)).toBe("2029-02-28");
    expect(refusal(() => requireDueDay("2029-03-01", leapDay))).toBe(FAR);
  });
});

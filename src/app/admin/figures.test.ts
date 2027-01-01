import { afterEach, describe, expect, it, vi } from "vitest";
import { fromDateInputValue } from "@/lib/invoice-dates";
import {
  formatAgo,
  formatDay,
  formatEditionDay,
  percentsOf,
  splitMoney,
} from "./figures";

const day = (value: string) => fromDateInputValue(value) as number;

describe("splitMoney", () => {
  it("splits a figure into currency, whole amount and cents", () => {
    expect(splitMoney(123456)).toEqual({
      lead: "$",
      whole: "1,234",
      fraction: ".56",
    });
  });

  it("keeps the minus sign with the currency mark", () => {
    expect(splitMoney(-2500)).toEqual({
      lead: "-$",
      whole: "25",
      fraction: ".00",
    });
  });
});

describe("formatDay", () => {
  it("reads the calendar day in the shop's time zone", () => {
    expect(formatDay(day("2026-11-24"))).toBe("Nov 24, 2026");
  });
});

describe("formatEditionDay", () => {
  it("is the day printed on the document, not the shop's day at that moment", () => {
    const start = Date.UTC(2027, 0, 2);
    expect(formatEditionDay(start)).toBe("Jan 2, 2027");
    expect(formatDay(start)).toBe("Jan 1, 2027");
  });
});

describe("formatAgo", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [0, "today"],
    [1, "1 day ago"],
    [30, "30 days ago"],
    [31, "1 month ago"],
    [61, "2 months ago"],
    [364, "11 months ago"],
    [365, "1 year ago"],
    [800, "2 years ago"],
  ])("%s days: %s", (days, text) => {
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 6, 18) });
    expect(formatAgo(Date.UTC(2027, 0, 6 - days, 18))).toBe(text);
  });

  it("goes by the shop's calendar, not by 24 hours", () => {
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 6, 15) });
    expect(formatAgo(Date.UTC(2027, 0, 6, 2))).toBe("1 day ago");
    expect(formatAgo(Date.UTC(2027, 0, 6, 7))).toBe("today");
  });
});

describe("percentsOf", () => {
  it("adds up to 100 when the parts don't divide evenly", () => {
    expect(percentsOf([33_33, 33_33, 33_34])).toEqual(["33%", "33%", "34%"]);
    expect(percentsOf([1, 1, 4])).toEqual(["17%", "17%", "66%"]);
  });

  it("never calls a part nothing, or everything, when it isn't", () => {
    expect(percentsOf([1, 999, 0])).toEqual(["under 1%", "over 99%", "0%"]);
    expect(percentsOf([5, 0])).toEqual(["100%", "0%"]);
    expect(percentsOf([0, 0])).toEqual(["0%", "0%"]);
  });
});

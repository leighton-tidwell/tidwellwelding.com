import { describe, expect, it } from "vitest";
import { fromDateInputValue } from "@/lib/invoice-dates";
import { formatDay, formatEditionDay, percentsOf, splitMoney } from "./figures";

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

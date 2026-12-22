import { describe, expect, it } from "vitest";
import { fromDateInputValue } from "@/lib/invoice-dates";
import { formatDay, splitMoney } from "./figures";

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

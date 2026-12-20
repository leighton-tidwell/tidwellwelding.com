import { describe, expect, it } from "vitest";
import { fromDateInputValue } from "@/lib/invoice-dates";
import {
  formatDay,
  type InvoiceStatus,
  isOverdue,
  shownStatus,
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

describe("isOverdue", () => {
  const sent = { status: "sent" as InvoiceStatus, dueAt: day("2026-11-20") };

  it("is not overdue on its due date", () => {
    expect(isOverdue(sent, day("2026-11-20"))).toBe(false);
  });

  it("is overdue from the day after", () => {
    expect(isOverdue(sent, day("2026-11-21"))).toBe(true);
  });

  it("never marks a draft, paid or void invoice", () => {
    const later = day("2026-12-31");
    for (const status of ["draft", "paid", "void"] as const) {
      expect(isOverdue({ ...sent, status }, later)).toBe(false);
    }
  });

  it("cannot be overdue without a due date", () => {
    expect(isOverdue({ status: "sent" }, day("2026-12-31"))).toBe(false);
  });
});

describe("shownStatus", () => {
  it("reads overdue for a sent invoice past due, else the stored status", () => {
    const sent = { status: "sent" as const, dueAt: day("2026-11-20") };
    expect(shownStatus(sent, day("2026-11-21"))).toBe("overdue");
    expect(shownStatus(sent, day("2026-11-20"))).toBe("sent");
  });
});

describe("formatDay", () => {
  it("reads the calendar day in the shop's time zone", () => {
    expect(formatDay(day("2026-11-24"))).toBe("Nov 24, 2026");
  });
});

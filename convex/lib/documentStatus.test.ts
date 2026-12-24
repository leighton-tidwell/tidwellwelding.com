import { describe, expect, test } from "vitest";
import {
  canMarkExpired,
  daysLate,
  defaultValidUntil,
  invoiceStanding,
  QUOTE_STATUSES,
  quoteStanding,
  statusNeedsReason,
} from "./documentStatus";

/** A moment in Granbury. Winter, so six hours behind UTC. */
const central = (day: number, hour: number) =>
  Date.UTC(2026, 11, day, hour + 6);

describe("where a quote stands", () => {
  const validUntil = central(20, 12);

  test("a sent quote is good all of its last day and expired the next", () => {
    const quote = { status: "sent" as const, validUntil };
    expect(quoteStanding(quote, central(20, 23))).toBe("sent");
    expect(quoteStanding(quote, central(21, 0))).toBe("expired");
  });

  test("a quote the customer answered, or never got, does not expire", () => {
    for (const status of ["draft", "accepted", "declined"] as const) {
      expect(quoteStanding({ status, validUntil }, central(28, 12))).toBe(
        status,
      );
    }
  });

  test("a sent quote with no date never expires by itself, only by hand", () => {
    const year = central(28, 12) + 365 * 24 * 60 * 60 * 1000;
    expect(quoteStanding({ status: "sent" }, year)).toBe("sent");
    expect(quoteStanding({ status: "expired" }, central(1, 12))).toBe(
      "expired",
    );
  });

  test("only a sent quote with no date can be marked expired", () => {
    const can = QUOTE_STATUSES.filter((status) => canMarkExpired({ status }));
    expect(can).toEqual(["sent", "expired"]);
    expect(canMarkExpired({ status: "sent", validUntil })).toBe(false);
  });

  test("a week by default, counted in shop days across a clock change", () => {
    // Clocks go forward on 14 March 2027, so the week is an hour short.
    const issued = Date.UTC(2027, 2, 11, 5, 30); // 11:30 pm on the 10th
    expect(new Date(defaultValidUntil(issued)).toISOString()).toMatch(
      /^2027-03-17/,
    );
  });
});

test("days late are the shop's days, also across a clock change", () => {
  expect(daysLate(central(20, 12), central(20, 23))).toBe(0);
  expect(daysLate(central(20, 23), central(21, 0))).toBe(1);
  // Clocks go forward on 14 March 2027.
  expect(daysLate(Date.UTC(2027, 2, 13, 18), Date.UTC(2027, 2, 15, 5))).toBe(2);
});

describe("where an invoice stands", () => {
  test("a sent invoice is overdue the day after it was due", () => {
    const invoice = { status: "sent" as const, dueAt: central(20, 12) };
    expect(invoiceStanding(invoice, central(20, 23))).toBe("sent");
    expect(invoiceStanding(invoice, central(21, 0))).toBe("overdue");
  });

  test("one that is paid, void, a draft or has no due date is never overdue", () => {
    for (const status of ["draft", "paid", "void"] as const) {
      expect(
        invoiceStanding({ status, dueAt: central(1, 12) }, central(20, 12)),
      ).toBe(status);
    }
    expect(invoiceStanding({ status: "sent" }, central(20, 12))).toBe("sent");
  });
});

describe("which status changes have to say why", () => {
  test("the usual way forward does not, skipping a step or not", () => {
    for (const [from, to] of [
      ["draft", "sent"],
      ["draft", "accepted"],
      ["sent", "accepted"],
      ["sent", "declined"],
      ["sent", "expired"],
      ["sent", "paid"],
      ["sent", "sent"],
    ] as const) {
      expect(statusNeedsReason(from, to), `${from} to ${to}`).toBe(false);
    }
  });

  test("going back, changing the answer, and anything about void do", () => {
    for (const [from, to] of [
      ["sent", "draft"],
      ["accepted", "sent"],
      ["accepted", "declined"],
      ["declined", "accepted"],
      ["expired", "draft"],
      ["expired", "sent"],
      ["expired", "accepted"],
      ["expired", "declined"],
      ["paid", "sent"],
      ["draft", "void"],
      ["paid", "void"],
      ["void", "draft"],
      ["void", "paid"],
    ] as const) {
      expect(statusNeedsReason(from, to), `${from} to ${to}`).toBe(true);
    }
  });
});

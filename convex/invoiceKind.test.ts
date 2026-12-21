import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import {
  defaultQuoteValidDay,
  documentKindFor,
  QUOTE_PAST_MESSAGE,
  quoteValidUntil,
} from "./invoiceKind";

describe("what an invoice's PDF calls itself", () => {
  it("is a quote while the invoice is a draft", () => {
    expect(documentKindFor("draft")).toBe("quote");
  });

  it.each(["sent", "paid", "void"] as const)(
    "is an invoice once the status is %s",
    (status) => {
      expect(documentKindFor(status)).toBe("invoice");
    },
  );
});

describe("how long a quote's price holds", () => {
  // Monday 21 Dec 2026, midday in Granbury.
  const now = Date.UTC(2026, 11, 21, 18);
  const day = 24 * 60 * 60 * 1000;

  /** What the server told the caller, or null when the date was accepted. */
  function refusal(requested: number): string | null {
    try {
      quoteValidUntil(requested, now, now);
      return null;
    } catch (error) {
      expect(error).toBeInstanceOf(ConvexError);
      return String((error as ConvexError<string>).data);
    }
  }

  it("is the date that was picked", () => {
    const picked = Date.UTC(2027, 1, 3, 18);
    expect(quoteValidUntil(picked, now, now)).toBe(picked);
  });

  it("may be today", () => {
    expect(quoteValidUntil(now, now, now)).toBe(now);
  });

  it("is seven days after the invoice was created when no date was picked", () => {
    const created = now - 2 * day;
    expect(defaultQuoteValidDay(created, now)).toBe("2026-12-26");
    expect(quoteValidUntil(undefined, created, now)).toBe(
      Date.UTC(2026, 11, 26, 18),
    );
  });

  it("is seven days from today once the draft is more than a week old", () => {
    const created = now - 30 * day;
    expect(defaultQuoteValidDay(created, now)).toBe("2026-12-28");
    expect(quoteValidUntil(undefined, created, now)).toBe(
      Date.UTC(2026, 11, 28, 18),
    );
  });

  it("still defaults to the seventh day on the day it runs out", () => {
    expect(defaultQuoteValidDay(now - 7 * day, now)).toBe("2026-12-21");
  });

  it("refuses a date that has already passed", () => {
    expect(refusal(now - day)).toBe(QUOTE_PAST_MESSAGE);
    expect(refusal(Date.UTC(2020, 0, 1, 18))).toBe(QUOTE_PAST_MESSAGE);
  });

  it.each([Number.NaN, 1e300, -1e300, Number.POSITIVE_INFINITY])(
    "refuses %s, which is not a date",
    (notADate) => {
      expect(refusal(notADate)).toBe("Quote valid until is not a date.");
    },
  );

  it("refuses a year nobody could mean", () => {
    expect(refusal(Date.UTC(2150, 0, 1, 18))).toBe(
      "Quote valid until needs a year from 2000 to 2100.",
    );
  });
});

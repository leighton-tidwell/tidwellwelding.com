import { describe, expect, it } from "vitest";
import { documentKindFor, quoteValidUntil } from "./invoiceKind";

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
  const now = Date.UTC(2026, 11, 21, 18);

  it("is the date that was picked", () => {
    const picked = Date.UTC(2027, 1, 3, 18);
    expect(quoteValidUntil(picked, now)).toBe(picked);
  });

  it("is seven days from now when no date was picked", () => {
    expect(quoteValidUntil(undefined, now)).toBe(Date.UTC(2026, 11, 28, 18));
  });

  it("falls back to seven days when the date is not a real number", () => {
    expect(quoteValidUntil(Number.NaN, now)).toBe(Date.UTC(2026, 11, 28, 18));
  });

  it.each([1e300, -1e300, Number.POSITIVE_INFINITY])(
    "falls back to seven days when %s is beyond any calendar",
    (tooFar) => {
      expect(quoteValidUntil(tooFar, now)).toBe(Date.UTC(2026, 11, 28, 18));
    },
  );
});

import { describe, expect, test } from "vitest";
import {
  computeInvoiceTotals,
  formatMoney,
  formatRate,
  type InvoiceLine,
  parseMoneyToCents,
} from "./invoiceMath";

/**
 * The reference invoice: made-up work and prices, shaped like a typical bill.
 * One hourly line, one lot with odd cents, and a tax amount that rounds up.
 * The totals below were worked out apart from the engine, which must match
 * them to the cent.
 */
const REFERENCE_LINES: InvoiceLine[] = [
  {
    qty: 1,
    unit: "ea",
    description:
      "Cantilever gate opener, single-arm unit with solar panel and battery box",
    rateCents: 264500,
    taxable: true,
  },
  {
    qty: 32,
    unit: "hr",
    description: "Shop fabrication, on-site fitting and delivery labor",
    rateCents: 16500,
    taxable: true,
  },
  {
    qty: 1,
    unit: "lot",
    description: "Fuel — delivery surcharge",
    rateCents: 3815,
    taxable: true,
  },
  {
    qty: 1,
    unit: "ea",
    description: "Steel channel, plate and welding consumables",
    rateCents: 98735,
    taxable: true,
  },
  {
    qty: 1,
    unit: "ea",
    description: "Primer and finish paint",
    rateCents: 12500,
    taxable: true,
  },
  {
    qty: 1,
    unit: "ea",
    description: "Grout",
    rateCents: 6000,
    taxable: true,
  },
  {
    qty: 1,
    unit: "ea",
    description: "Grinding and cutting discs",
    rateCents: 4000,
    taxable: true,
  },
];

describe("computeInvoiceTotals — the reference invoice", () => {
  test("each line amount is qty times rate", () => {
    const totals = computeInvoiceTotals({
      lines: REFERENCE_LINES,
      discountCents: 0,
      taxRateBasisPoints: 825,
      paymentsCents: 0,
    });

    expect(totals.subtotalCents).toBe(917550); // $9,175.50
    expect(totals.taxCents).toBe(75698); // $756.98
    expect(totals.balanceCents).toBe(993248); // $9,932.48

    // The labor line is the one that is not simply the rate: 32 x $165.
    expect(totals.lineAmountsCents[1]).toBe(528000);
    expect(totals.lineAmountsCents[2]).toBe(3815);
    expect(totals.lineAmountsCents).toHaveLength(REFERENCE_LINES.length);
  });
});

describe("computeInvoiceTotals — tax", () => {
  test("taxes only the lines flagged taxable", () => {
    const totals = computeInvoiceTotals({
      lines: [
        {
          qty: 10,
          unit: "hr",
          description: "Labor",
          rateCents: 10000,
          taxable: false,
        },
        {
          qty: 1,
          unit: "ea",
          description: "Steel",
          rateCents: 50000,
          taxable: true,
        },
      ],
      discountCents: 0,
      taxRateBasisPoints: 825,
      paymentsCents: 0,
    });

    expect(totals.subtotalCents).toBe(150000);
    expect(totals.taxableSubtotalCents).toBe(50000);
    // Only the $500 of steel is taxed: 50000 * 0.0825 = 4125.
    expect(totals.taxCents).toBe(4125);
    expect(totals.balanceCents).toBe(154125);
  });

  test("a zero tax rate produces no tax", () => {
    const totals = computeInvoiceTotals({
      lines: [
        {
          qty: 1,
          unit: "ea",
          description: "Gate",
          rateCents: 100000,
          taxable: true,
        },
      ],
      discountCents: 0,
      taxRateBasisPoints: 0,
      paymentsCents: 0,
    });

    expect(totals.taxCents).toBe(0);
    expect(totals.balanceCents).toBe(100000);
  });

  test("rounds tax half-up to the nearest cent", () => {
    // 1000 cents * 8.25% = 82.5 cents exactly -> 83, never 82.
    const totals = computeInvoiceTotals({
      lines: [
        {
          qty: 1,
          unit: "ea",
          description: "Odd",
          rateCents: 1000,
          taxable: true,
        },
      ],
      discountCents: 0,
      taxRateBasisPoints: 825,
      paymentsCents: 0,
    });

    expect(totals.taxCents).toBe(83);

    // Rounded once for the whole invoice, not line by line: two of them owe
    // 165 cents, not 2 * 83.
    const line = {
      qty: 1,
      unit: "ea" as const,
      description: "Odd",
      rateCents: 1000,
      taxable: true,
    };
    const two = computeInvoiceTotals({
      lines: [line, line],
      discountCents: 0,
      taxRateBasisPoints: 825,
      paymentsCents: 0,
    });
    expect(two.taxCents).toBe(165);
  });
});

describe("computeInvoiceTotals — discount and payments", () => {
  test("a discount reduces the taxable base, not just the total", () => {
    // $1,000 of taxable work, $100 off. Tax must be on $900, not $1,000.
    const totals = computeInvoiceTotals({
      lines: [
        {
          qty: 1,
          unit: "ea",
          description: "Work",
          rateCents: 100000,
          taxable: true,
        },
      ],
      discountCents: 10000,
      taxRateBasisPoints: 825,
      paymentsCents: 0,
    });

    expect(totals.taxableSubtotalCents).toBe(90000);
    expect(totals.taxCents).toBe(7425);
    expect(totals.balanceCents).toBe(97425);
  });

  test("payments reduce the balance due but never the tax", () => {
    const totals = computeInvoiceTotals({
      lines: [
        {
          qty: 1,
          unit: "ea",
          description: "Work",
          rateCents: 100000,
          taxable: true,
        },
      ],
      discountCents: 0,
      taxRateBasisPoints: 825,
      paymentsCents: 50000,
    });

    expect(totals.taxCents).toBe(8250);
    expect(totals.totalCents).toBe(108250);
    expect(totals.balanceCents).toBe(58250);
  });

  test("an overpayment yields a negative balance rather than clamping to zero", () => {
    const totals = computeInvoiceTotals({
      lines: [
        {
          qty: 1,
          unit: "ea",
          description: "Work",
          rateCents: 10000,
          taxable: true,
        },
      ],
      discountCents: 0,
      taxRateBasisPoints: 0,
      paymentsCents: 15000,
    });

    // A credit is real information; silently clamping would hide it from Eric.
    expect(totals.balanceCents).toBe(-5000);
  });

  test("a discount larger than the subtotal cannot drive the taxable base below zero", () => {
    const totals = computeInvoiceTotals({
      lines: [
        {
          qty: 1,
          unit: "ea",
          description: "Work",
          rateCents: 10000,
          taxable: true,
        },
      ],
      discountCents: 25000,
      taxRateBasisPoints: 825,
      paymentsCents: 0,
    });

    expect(totals.taxableSubtotalCents).toBe(0);
    expect(totals.taxCents).toBe(0);
  });

  test("splits a discount across taxable and non-taxable work proportionally", () => {
    // $600 taxable + $400 exempt = $1,000. A $100 discount removes $60 from
    // the taxable base, not the whole $100 -- otherwise tax is understated.
    const totals = computeInvoiceTotals({
      lines: [
        {
          qty: 1,
          unit: "ea",
          description: "Materials",
          rateCents: 60000,
          taxable: true,
        },
        {
          qty: 1,
          unit: "hr",
          description: "Exempt labor",
          rateCents: 40000,
          taxable: false,
        },
      ],
      discountCents: 10000,
      taxRateBasisPoints: 825,
      paymentsCents: 0,
    });

    expect(totals.taxableSubtotalCents).toBe(54000);
    expect(totals.taxCents).toBe(4455);
  });
});

describe("computeInvoiceTotals — rejects nonsense", () => {
  test("throws on a negative quantity", () => {
    expect(() =>
      computeInvoiceTotals({
        lines: [
          {
            qty: -1,
            unit: "ea",
            description: "Bad",
            rateCents: 1000,
            taxable: true,
          },
        ],
        discountCents: 0,
        taxRateBasisPoints: 825,
        paymentsCents: 0,
      }),
    ).toThrow(/quantity/i);
  });

  test("throws on a non-integer cent amount", () => {
    expect(() =>
      computeInvoiceTotals({
        lines: [
          {
            qty: 1,
            unit: "ea",
            description: "Bad",
            rateCents: 10.5,
            taxable: true,
          },
        ],
        discountCents: 0,
        taxRateBasisPoints: 825,
        paymentsCents: 0,
      }),
    ).toThrow(/whole cents/i);
  });

  test("throws on a negative tax rate", () => {
    expect(() =>
      computeInvoiceTotals({
        lines: [
          {
            qty: 1,
            unit: "ea",
            description: "Work",
            rateCents: 1000,
            taxable: true,
          },
        ],
        discountCents: 0,
        taxRateBasisPoints: -5,
        paymentsCents: 0,
      }),
    ).toThrow(/tax rate/i);
  });

  test("allows a fractional quantity for part-hours", () => {
    // 1.5 hours at $175 is a real thing Eric bills.
    const totals = computeInvoiceTotals({
      lines: [
        {
          qty: 1.5,
          unit: "hr",
          description: "Labor",
          rateCents: 17500,
          taxable: true,
        },
      ],
      discountCents: 0,
      taxRateBasisPoints: 0,
      paymentsCents: 0,
    });

    expect(totals.subtotalCents).toBe(26250);
  });

  test("rounds a line amount that lands on a fraction of a cent", () => {
    // 0.333 hr * $100.00 = 3330 cents exactly; 0.3333 * 10000 = 3333 cents.
    const totals = computeInvoiceTotals({
      lines: [
        {
          qty: 0.3333,
          unit: "hr",
          description: "Labor",
          rateCents: 10000,
          taxable: true,
        },
      ],
      discountCents: 0,
      taxRateBasisPoints: 0,
      paymentsCents: 0,
    });

    expect(Number.isInteger(totals.subtotalCents)).toBe(true);
    expect(totals.subtotalCents).toBe(3333);
  });
});

describe("formatMoney", () => {
  test("renders cents as US currency with a thousands separator", () => {
    expect(formatMoney(993248)).toBe("$9,932.48");
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(5000)).toBe("$50.00");
  });

  test("renders a credit balance with a leading minus", () => {
    expect(formatMoney(-5000)).toBe("-$50.00");
  });
});

describe("an invoice for a milestone", () => {
  const input = {
    lines: REFERENCE_LINES,
    discountCents: 0,
    taxRateBasisPoints: 825,
    paymentsCents: 0,
  };

  test("charges the tax it was given instead of the rate", () => {
    const atTheRate = computeInvoiceTotals(input);
    const given = computeInvoiceTotals({
      ...input,
      fixedTaxCents: atTheRate.taxCents - 1,
    });
    expect(given).toEqual({
      ...atTheRate,
      taxCents: atTheRate.taxCents - 1,
      totalCents: atTheRate.totalCents - 1,
      balanceCents: atTheRate.balanceCents - 1,
    });
    expect(computeInvoiceTotals({ ...input, fixedTaxCents: 0 }).taxCents).toBe(
      0,
    );
  });

  test("is not given a part of a cent", () => {
    expect(() =>
      computeInvoiceTotals({ ...input, fixedTaxCents: 0.5 }),
    ).toThrow("Tax");
  });
});

describe("formatRate", () => {
  test("appends the unit only for hourly lines, matching the paper invoice", () => {
    expect(formatRate(16500, "hr")).toBe("$165.00/hr");
    expect(formatRate(264500, "ea")).toBe("$2,645.00");
    expect(formatRate(3815, "lot")).toBe("$38.15");
  });

  test("labels measured units so a rate is never ambiguous", () => {
    expect(formatRate(1250, "ft")).toBe("$12.50/ft");
    expect(formatRate(275, "lb")).toBe("$2.75/lb");
  });
});

describe("parseMoneyToCents", () => {
  test("accepts what a person actually types into a phone", () => {
    expect(parseMoneyToCents("175")).toBe(17500);
    expect(parseMoneyToCents("175.00")).toBe(17500);
    expect(parseMoneyToCents("$1,987.35")).toBe(198735);
    expect(parseMoneyToCents("  38.15 ")).toBe(3815);
  });

  test("rounds a third decimal rather than truncating it", () => {
    expect(parseMoneyToCents("10.005")).toBe(1001);
  });

  test("returns null for junk so the caller can show an error", () => {
    expect(parseMoneyToCents("")).toBeNull();
    expect(parseMoneyToCents("abc")).toBeNull();
    expect(parseMoneyToCents("1.2.3")).toBeNull();
    expect(parseMoneyToCents("9".repeat(400))).toBeNull();
    expect(parseMoneyToCents("99999999999999999")).toBeNull();
  });
});

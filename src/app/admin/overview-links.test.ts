import { describe, expect, test } from "vitest";
import { formatMoney } from "@/lib/invoice-format";
import { addDays, dayToInstant } from "../../../convex/lib/dates";
import {
  daysLate,
  type InvoiceStatus,
  invoiceStanding,
  type QuoteStatus,
  quoteStanding,
} from "../../../convex/lib/documentStatus";
import {
  billedByMonth,
  chartsFrom,
  lastSixMonths,
  moneyOn,
  owedByAge,
  quotesThisYear,
} from "../../../convex/lib/overview";
import { invoiceFacts } from "./invoices";
import {
  type Facts,
  type Filters,
  LISTS,
  type ListConfig,
  type ListName,
  resultsLine,
  shownRows,
  tidy,
} from "./list-filters";
import { answeredWith, billedIn, owedAt } from "./overview-links";
import { quoteFacts } from "./shop-quotes";

/**
 * Each part of a chart against the list it opens: the same rows go through the
 * chart's sums and through the filters the list itself runs.
 */

const TODAY = "2026-03-15";
const NOW = Date.parse(`${TODAY}T18:00:00Z`);
const on = (day: string) => dayToInstant(day) as number;
const sum = (rows: readonly number[]) => rows.reduce((a, b) => a + b, 0);

/** What the list shows for a chart's link. */
function listed<Row>(
  to: { name: ListName } & Filters,
  rows: readonly Row[],
  facts: (row: Row) => Facts<Row>,
  cents: (row: Row) => number,
) {
  const { name, ...filters } = to;
  // As the address is read, so a link the list would drop a part of fails.
  const config: ListConfig = LISTS[name];
  const all = rows.map(facts);
  const shown = shownRows(config, all, tidy(config, filters));
  return {
    count: shown.length,
    cents: sum(shown.map(({ row }) => cents(row))),
    line: resultsLine(config, all, shown, filters),
  };
}

type InvoiceRow = Parameters<typeof invoiceFacts>[0];
let numbered = 0;
const invoice = (
  status: InvoiceStatus,
  issued: string,
  {
    due,
    total = 1000 + ++numbered,
    paid = 0,
    archived = false,
  }: { due?: string; total?: number; paid?: number; archived?: boolean } = {},
) => {
  const record = {
    status,
    issuedAt: on(issued),
    dueAt: due ? on(due) : undefined,
    archived,
    customerId: "c",
    customerName: "Carvell Grocers",
    totals: {
      totalCents: total,
      balanceCents: status === "paid" ? 0 : total - paid,
    },
  };
  return {
    ...record,
    standing: invoiceStanding(record, NOW),
    late: record.dueAt && daysLate(record.dueAt, NOW),
  } as InvoiceRow;
};

const late = (days: number) => ({ due: addDays(TODAY, -days) });
const INVOICES = [
  // Months, at both ends of each and over the new year.
  invoice("paid", "2025-09-30"),
  invoice("paid", "2025-10-01"),
  invoice("paid", "2025-12-31"),
  invoice("sent", "2026-01-01", { due: "2026-04-01" }),
  invoice("paid", "2026-02-28"),
  invoice("sent", "2026-03-01"),
  invoice("sent", "2026-03-31", { due: "2026-04-30", paid: 400 }),
  // Lateness, at both ends of each band.
  invoice("sent", "2026-01-05", late(0)),
  invoice("sent", "2026-01-05", { ...late(1), paid: 250 }),
  invoice("sent", "2026-01-05", late(30)),
  invoice("sent", "2026-01-05", late(31)),
  invoice("sent", "2025-11-05", late(60)),
  invoice("sent", "2025-11-05", late(61)),
  invoice("sent", "2024-02-05", late(400)),
  // Never counted.
  invoice("draft", "2026-03-02"),
  invoice("void", "2026-03-02", late(5)),
  invoice("paid", "2026-03-02", { archived: true }),
  invoice("sent", "2026-03-02", { ...late(5), archived: true }),
];
/** What the server hands the sums (isLive in convex/lib/archive.ts). */
const live = INVOICES.filter((one) => !one.archived && one.status !== "void");
const invoicesAt = (
  to: { name: "invoices" } & Filters,
  cents: (row: InvoiceRow) => number,
) => listed(to, INVOICES, (row) => ({ row, ...invoiceFacts(row) }), cents);

describe("billed by month", () => {
  const { months, yearCents } = billedByMonth(live, NOW);

  test("each month is what its list shows", () => {
    expect(months.map(({ month }) => month)).toEqual([
      "2025-10",
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02",
      "2026-03",
    ]);
    expect(months.map(({ count }) => count)).toEqual([1, 2, 1, 5, 1, 2]);
    for (const { month, count, cents } of months) {
      expect(
        invoicesAt(billedIn(month), ({ totals }) => totals.totalCents),
      ).toMatchObject({ count, cents });
    }
  });

  test("the year starts on January 1", () => {
    expect(yearCents).toBe(sum(months.slice(3).map(({ cents }) => cents)));
  });

  test("a leap February ends on the 29th", () => {
    expect(billedIn("2028-02").to).toBe("2028-02-29");
    expect(billedIn("2026-12").to).toBe("2026-12-31");
  });

  test("the month is the shop's, not the server's", () => {
    // Still December 31 in Granbury.
    const now = Date.parse("2027-01-01T05:59:00Z");
    expect(lastSixMonths(now).at(-1)).toBe("2026-12");
    expect(lastSixMonths(now + 60_000).at(-1)).toBe("2027-01");
  });

  test("reads back to whichever starts first, the year or the six months", () => {
    expect(chartsFrom(NOW)).toBe("2025-10-01");
    expect(chartsFrom(Date.parse("2026-12-15T18:00:00Z"))).toBe("2026-01-01");
  });
});

test("what is owed, by how late, is what each list shows still to be paid", () => {
  const owed = owedByAge(live, NOW);
  expect(owed.ages.map(({ age, count }) => [age, count])).toEqual([
    ["not_due", 4],
    ["1-30", 2],
    ["31-60", 2],
    ["61-", 2],
  ]);
  const balance = ({ totals }: InvoiceRow) => totals.balanceCents;
  for (const { age, count, cents } of owed.ages) {
    const list = invoicesAt(owedAt(age), balance);
    expect(list).toMatchObject({ count, cents });
    // The bar's own amount is on the line over the list, part-paid or not.
    expect(list.line).toContain(formatMoney(cents));
  }
  // The two bands with a part-paid one in them, which was billed for more.
  for (const age of ["not_due", "1-30"] as const) {
    const cents = owed.ages.find((one) => one.age === age)?.cents ?? 0;
    expect(invoicesAt(owedAt(age), balance).line).toContain(
      ` billed, ${formatMoney(cents)} left to pay`,
    );
  }
  expect(
    invoicesAt({ name: "invoices", status: ["sent", "overdue"] }, balance),
  ).toMatchObject({ count: owed.count, cents: owed.cents });
  expect(
    invoicesAt({ name: "invoices", status: ["overdue"] }, balance),
  ).toMatchObject({ count: owed.lateCount, cents: owed.lateCents });
});

test.each(["quotes", "proposals"] as const)(
  "each answer to this year's %s is what its list shows",
  (name) => {
    type QuoteRow = Parameters<typeof quoteFacts>[0];
    const quote = (
      status: QuoteStatus,
      issued: string,
      {
        until = "2026-12-31",
        archived = false,
      }: { until?: string | null; archived?: boolean } = {},
    ) => {
      const total = 1000 + ++numbered;
      const record = {
        status,
        issuedAt: on(issued),
        validUntil: until ? on(until) : undefined,
        archived,
        customerId: "c",
        customerName: "Carvell Grocers",
        totals: { totalCents: total, balanceCents: total },
      };
      return { ...record, standing: quoteStanding(record, NOW) } as QuoteRow;
    };
    const quotes = [
      quote("accepted", "2025-12-31"),
      quote("accepted", "2026-01-01"),
      quote("accepted", "2026-02-01", { until: "2026-02-08" }),
      quote("sent", "2026-03-10"),
      quote("sent", "2026-03-08", { until: TODAY }),
      quote("sent", "2026-01-08", { until: null }),
      quote("sent", "2026-02-01", { until: addDays(TODAY, -1) }),
      quote("declined", "2026-02-01"),
      quote("draft", "2026-03-10"),
      quote("accepted", "2026-03-10", { archived: true }),
    ];
    const figures = quotesThisYear(
      quotes.filter(({ archived }) => !archived),
      NOW,
    );
    expect(figures).toMatchObject({
      accepted: { count: 2 },
      waiting: { count: 3 },
      lost: { count: 2 },
    });
    for (const answer of ["accepted", "waiting", "lost"] as const) {
      expect(
        listed(
          answeredWith(name, answer, "2026"),
          quotes,
          (row) => ({ row, ...quoteFacts(row) }),
          ({ totals }) => totals.totalCents,
        ),
      ).toMatchObject(figures[answer]);
    }
  },
);

describe("the money on a job", () => {
  const paid = invoice("paid", "2026-03-01", { total: 30_000 });
  const part = invoice("sent", "2026-03-01", { total: 20_000, paid: 5_000 });
  const draft = invoice("draft", "2026-03-01", { total: 9_000 });

  test("paid, billed and left add up to what was agreed, with drafts apart", () => {
    expect(moneyOn(80_000, [paid, part, draft])).toEqual({
      agreedCents: 80_000,
      billedCents: 50_000,
      paidCents: 35_000,
      openCents: 15_000,
      leftCents: 30_000,
      overCents: 0,
      drafts: { count: 1, cents: 9_000 },
    });
  });

  test("one paid past its total takes nothing off another", () => {
    const credit = invoice("sent", "2026-03-01", { total: 1_000, paid: 4_000 });
    expect(moneyOn(80_000, [credit, part])).toMatchObject({
      billedCents: 21_000,
      paidCents: 6_000,
      openCents: 15_000,
    });
  });

  test("billing past it says by how much, but only when something was agreed", () => {
    expect(moneyOn(40_000, [paid, part])).toMatchObject({
      leftCents: 0,
      overCents: 10_000,
    });
    expect(moneyOn(0, [paid])).toMatchObject({ leftCents: 0, overCents: 0 });
  });
});

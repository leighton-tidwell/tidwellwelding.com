import type { InvoiceTotals } from "../invoiceMath";
import { addDays, dayOf } from "./dates";
import {
  type InvoiceAge,
  type InvoiceStatus,
  invoiceAge,
  isBilled,
  LATENESS,
  type QuoteStatus,
  quoteStanding,
} from "./documentStatus";

/**
 * The figures behind the charts. Pure, so the job page and the tests work them
 * out the way the server does. Every figure is the count and the sum of one
 * filtered list (src/app/admin/overview-links.ts says which), so each function
 * leaves out drafts itself. Archived and void records never get here.
 */

/** How many records, and what they come to. */
export type Tally = { count: number; cents: number };

const tally = <T>(rows: readonly T[], centsOf: (row: T) => number): Tally => ({
  count: rows.length,
  cents: rows.reduce((sum, row) => sum + centsOf(row), 0),
});

type Invoice = {
  status: InvoiceStatus;
  issuedAt: number;
  dueAt?: number;
  totals: Pick<InvoiceTotals, "totalCents" | "balanceCents">;
};
const totalOf = (invoice: Invoice) => invoice.totals.totalCents;

/** What the customer still has to pay on one: nothing until it is sent, and
 * nothing once it is marked paid. Paid past its total, it is a credit on that
 * invoice alone and never comes off what is owed on another. */
export const owedOn = (invoice: {
  status: InvoiceStatus;
  totals: Pick<InvoiceTotals, "balanceCents">;
}) =>
  invoice.status === "sent" ? Math.max(0, invoice.totals.balanceCents) : 0;

/** The last six months, oldest first, as "YYYY-MM". */
export function lastSixMonths(now: number): string[] {
  const months = [dayOf(now).slice(0, 7)];
  while (months.length < 6) {
    months.unshift(addDays(`${months[0]}-01`, -1).slice(0, 7));
  }
  return months;
}

/** The first day any chart over time needs. */
export function chartsFrom(now: number): string {
  const year = `${dayOf(now).slice(0, 4)}-01-01`;
  const month = `${lastSixMonths(now)[0]}-01`;
  return month < year ? month : year;
}

/** What went out in each month and in the year so far, by invoice date. */
export function billedByMonth(invoices: readonly Invoice[], now: number) {
  const billed = invoices
    .filter((invoice) => isBilled(invoice.status))
    .map((invoice) => ({ ...invoice, day: dayOf(invoice.issuedAt) }));
  const within = (period: string) =>
    tally(
      billed.filter(({ day }) => day.startsWith(period)),
      totalOf,
    );
  return {
    months: lastSixMonths(now).map((month) => ({ month, ...within(month) })),
    yearCents: within(dayOf(now).slice(0, 4)).cents,
  };
}

const AGES: readonly InvoiceAge[] = [
  "not_due",
  ...LATENESS.map(({ value }) => value),
];

/** What is still to be paid, by how late it is. */
export function owedByAge(invoices: readonly Invoice[], now: number) {
  const aged = invoices.map((invoice) => ({
    ...invoice,
    age: invoiceAge(invoice, now),
  }));
  const ages = AGES.map((age) => ({
    age,
    ...tally(
      aged.filter((invoice) => invoice.age === age),
      owedOn,
    ),
  }));
  const late = ages.filter(({ age }) => age !== "not_due");
  return {
    ages,
    count: ages.reduce((sum, age) => sum + age.count, 0),
    cents: ages.reduce((sum, age) => sum + age.cents, 0),
    lateCount: late.reduce((sum, age) => sum + age.count, 0),
    lateCents: late.reduce((sum, age) => sum + age.cents, 0),
  };
}

/** What became of the quotes, or the proposals, dated this year. */
export function quotesThisYear(
  quotes: readonly {
    status: QuoteStatus;
    issuedAt: number;
    validUntil?: number;
    totals: Pick<InvoiceTotals, "totalCents">;
  }[],
  now: number,
) {
  const year = dayOf(now).slice(0, 4);
  const sent = quotes.filter((quote) => dayOf(quote.issuedAt).startsWith(year));
  const standing = (...any: string[]) =>
    tally(
      sent.filter((quote) => any.includes(quoteStanding(quote, now))),
      (quote) => quote.totals.totalCents,
    );
  return {
    accepted: standing("accepted"),
    waiting: standing("sent"),
    lost: standing("declined", "expired"),
  };
}
export type QuoteFigures = ReturnType<typeof quotesThisYear>;

/** How far the money is on work the customer agreed to. `left` and `over` are
 * what is still to bill, or billed past what was agreed. Paid is the part of
 * what was billed that is settled, so a credit is not in it. */
export function moneyOn(agreedCents: number, invoices: readonly Invoice[]) {
  const billed = invoices.filter((invoice) => isBilled(invoice.status));
  const billedCents = tally(billed, totalOf).cents;
  const openCents = tally(billed, owedOn).cents;
  return {
    agreedCents,
    billedCents,
    openCents,
    paidCents: billedCents - openCents,
    leftCents: Math.max(0, agreedCents - billedCents),
    overCents: agreedCents > 0 ? Math.max(0, billedCents - agreedCents) : 0,
    drafts: tally(
      invoices.filter((invoice) => invoice.status === "draft"),
      totalOf,
    ),
  };
}

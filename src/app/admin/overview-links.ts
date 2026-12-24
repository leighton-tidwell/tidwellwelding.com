import type { Id } from "../../../convex/_generated/dataModel";
import { addDays } from "../../../convex/lib/dates";
import type { InvoiceAge } from "../../../convex/lib/documentStatus";
import type { QuoteFigures } from "../../../convex/lib/overview";
import type { Filters } from "./list-filters";

/**
 * Which filtered list each part of a chart opens. The list shows the records
 * the part adds up, so its count and its sum are the chart's. The adding up is
 * in convex/lib/overview.ts, and overview-links.test.ts holds the two together.
 */

const monthEnd = (month: string) =>
  addDays(`${addDays(`${month}-01`, 31).slice(0, 7)}-01`, -1);

/** What went out in a month, "YYYY-MM". */
export const billedIn = (month: string) =>
  ({
    name: "invoices",
    status: ["sent", "overdue", "paid"],
    from: `${month}-01`,
    to: monthEnd(month),
  }) satisfies { name: "invoices" } & Filters;

/** What is still to be paid and this late. */
export const owedAt = (age: InvoiceAge) =>
  ({
    name: "invoices",
    // In the list, one that is late is "overdue" and no longer "sent".
    ...(age === "not_due"
      ? { status: ["sent"] }
      : { status: ["overdue"], late: age }),
  }) satisfies { name: "invoices" } & Filters;

const ANSWERS: Record<keyof QuoteFigures, string[]> = {
  accepted: ["accepted"],
  waiting: ["sent"],
  lost: ["declined", "expired"],
};

/** The year's quotes, or proposals, with one kind of answer. */
export const answeredWith = (
  name: "quotes" | "proposals",
  answer: keyof QuoteFigures,
  year: string,
) =>
  ({
    name,
    status: ANSWERS[answer],
    from: `${year}-01-01`,
    to: `${year}-12-31`,
  }) satisfies { name: "quotes" | "proposals" } & Filters;

export const jobsUnderWay = {
  name: "jobs",
  status: ["in_progress"],
} satisfies { name: "jobs" } & Filters;

/** One customer's invoices, with any of these statuses. */
export const invoicesOf = (customer: Id<"customers">, status: string[]) =>
  ({ name: "invoices", customer: [customer], status }) satisfies {
    name: "invoices";
  } & Filters;

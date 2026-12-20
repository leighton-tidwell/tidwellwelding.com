import { SHOP_TIME_ZONE, toDateInputValue } from "@/lib/invoice-dates";
import { formatMoney } from "@/lib/invoice-format";

/**
 * A money figure in the parts the console sets differently: the sign and
 * currency mark (light), the whole amount, and the cents (smaller, muted).
 * The text is always formatMoney's, so the parts join back to exactly what
 * the PDF prints.
 */
export function splitMoney(cents: number): {
  lead: string;
  whole: string;
  fraction: string;
} {
  const text = formatMoney(cents);
  const match = /^(-?\$)([\d,]+)(\.\d+)?$/.exec(text);
  if (!match) return { lead: "", whole: text, fraction: "" };
  const [, lead = "", whole = text, fraction = ""] = match;
  return { lead, whole, fraction };
}

export type InvoiceStatus = "draft" | "sent" | "paid" | "void";

/** What the console shows for an invoice: its stored status, or "overdue"
 * for a sent invoice past its due date. Overdue is only ever displayed; it
 * is never stored. */
export type ShownStatus = InvoiceStatus | "overdue";

/**
 * Sent, unpaid and past its due date, by the calendar in the shop's time
 * zone. An invoice is not overdue on its due date, only the day after. Drafts
 * were never billed, and paid or void ones are settled, so none of them can
 * be overdue.
 */
export function isOverdue(
  invoice: { status: InvoiceStatus; dueAt?: number },
  now: number,
): boolean {
  if (invoice.status !== "sent" || invoice.dueAt === undefined) return false;
  return toDateInputValue(now) > toDateInputValue(invoice.dueAt);
}

export function shownStatus(
  invoice: { status: InvoiceStatus; dueAt?: number },
  now: number,
): ShownStatus {
  return isOverdue(invoice, now) ? "overdue" : invoice.status;
}

/** Paid and void are final: those records get a stamp rather than a tag. */
export function isSettled(status: InvoiceStatus): status is "paid" | "void" {
  return status === "paid" || status === "void";
}

/** "Nov 24, 2026": dates in a title block or on the paper preview. */
export function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", {
    timeZone: SHOP_TIME_ZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

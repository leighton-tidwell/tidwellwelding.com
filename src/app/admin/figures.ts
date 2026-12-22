import { SHOP_TIME_ZONE } from "@/lib/invoice-dates";
import { formatMoney } from "@/lib/invoice-format";
import type { InvoiceStatus } from "../../../convex/lib/documentStatus";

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

import { ConvexError, v } from "convex/values";
import { lineAmountCents } from "../invoiceMath";
import { assertQuantity } from "./quantity";

/** The lines of a quote, invoice and packing slip, and the rules for the money
 * in the priced ones. */

/** Granbury, TX combined rate (6.25% state + 2% local), in basis points. */
export const DEFAULT_TAX_BASIS_POINTS = 825;

export const LINE_UNITS = ["hr", "ea", "ft", "lb", "lot"] as const;

/** Tells a line from the others while two people change them (mergeLines.ts).
 * Lines saved before it was added have none. */
const lineId = v.optional(v.string());

export const lineItemValidator = v.object({
  id: lineId,
  qty: v.number(),
  unit: v.union(...LINE_UNITS.map((unit) => v.literal(unit))),
  description: v.string(),
  rateCents: v.number(),
  taxable: v.boolean(),
});
export type LineItem = typeof lineItemValidator.type;

/** A packing slip's line. It has no price, and any unit. */
export const slipLineValidator = v.object({
  id: lineId,
  partNumber: v.string(),
  description: v.string(),
  qty: v.number(),
  unit: v.string(),
});

/** The most the lines of a paper, its discount or its payments may come to: $1
 * billion. Far above it, cents can no longer be counted exactly. */
const MAX_CENTS = 100_000_000_000;
/** 100%. */
const MAX_TAX_BASIS_POINTS = 10_000;

/** Guard every number that reaches the database. The math module also checks,
 * but rejecting at the boundary means bad data is never stored at all. */
export function assertPricing(fields: {
  lineItems?: LineItem[];
  discountCents?: number;
  paymentsCents?: number;
  taxRateBasisPoints?: number;
}): void {
  for (const line of fields.lineItems ?? []) {
    assertQuantity(line.qty);
    if (!Number.isSafeInteger(line.rateCents) || line.rateCents < 0) {
      throw new Error("Line rate must be whole cents, zero or more");
    }
  }
  const total = (fields.lineItems ?? []).reduce(
    (sum, line) => sum + lineAmountCents(line),
    0,
  );
  if (total > MAX_CENTS) {
    throw new ConvexError(
      "The lines come to over $1 billion. Check the quantities and prices.",
    );
  }
  for (const key of ["discountCents", "paymentsCents"] as const) {
    const value = fields[key];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_CENTS) {
      throw new Error(`${key} must be whole cents, from zero to $1 billion`);
    }
  }
  const rate = fields.taxRateBasisPoints;
  if (
    rate !== undefined &&
    (!Number.isSafeInteger(rate) || rate < 0 || rate > MAX_TAX_BASIS_POINTS)
  ) {
    throw new Error("Tax rate must be whole basis points, from 0 to 10,000");
  }
}

import { v } from "convex/values";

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
type LineItem = typeof lineItemValidator.type;

/** A packing slip's line. It has no price, and any unit. */
export const slipLineValidator = v.object({
  id: lineId,
  partNumber: v.string(),
  description: v.string(),
  qty: v.number(),
  unit: v.string(),
});

/** Guard every number that reaches the database. The math module also checks,
 * but rejecting at the boundary means bad data is never stored at all. */
export function assertPricing(fields: {
  lineItems?: LineItem[];
  discountCents?: number;
  paymentsCents?: number;
  taxRateBasisPoints?: number;
}): void {
  for (const line of fields.lineItems ?? []) {
    if (!Number.isFinite(line.qty) || line.qty < 0) {
      throw new Error(`Line quantity must be zero or more, got ${line.qty}`);
    }
    if (!Number.isInteger(line.rateCents) || line.rateCents < 0) {
      throw new Error("Line rate must be whole cents, zero or more");
    }
  }
  for (const key of ["discountCents", "paymentsCents"] as const) {
    const value = fields[key];
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      throw new Error(`${key} must be whole cents, zero or more`);
    }
  }
  const rate = fields.taxRateBasisPoints;
  if (rate !== undefined && (!Number.isFinite(rate) || rate < 0)) {
    throw new Error("Tax rate must be zero or more");
  }
}

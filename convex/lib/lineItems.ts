import { v } from "convex/values";

/** The priced line, and the rules for its money, that a quote and an invoice
 * share. */

/** Granbury, TX combined rate (6.25% state + 2% local), in basis points. */
export const DEFAULT_TAX_BASIS_POINTS = 825;

export const LINE_UNITS = ["hr", "ea", "ft", "lb", "lot"] as const;

export const lineItemValidator = v.object({
  qty: v.number(),
  unit: v.union(...LINE_UNITS.map((unit) => v.literal(unit))),
  description: v.string(),
  rateCents: v.number(),
  taxable: v.boolean(),
});
type LineItem = typeof lineItemValidator.type;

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

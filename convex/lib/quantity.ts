import { ConvexError } from "convex/values";

/** The quantity of a line on a quote, invoice or packing slip: what the box may
 * hold, and what the server takes. */

const MAX_QUANTITY = 1_000_000;
/** The smallest part of one. Far below it a quantity prints as 1e-7. */
const MIN_PART = 0.0001;

/** The limits as people read them. */
export const QUANTITY_LIMITS = `from ${MIN_PART} to ${MAX_QUANTITY.toLocaleString("en-US")}`;

export const inRange = (qty: number) =>
  qty === 0 || (qty >= MIN_PART && qty <= MAX_QUANTITY);

const PROBLEM = `Enter 0, or a number ${QUANTITY_LIMITS} without commas or units.`;

/** Why what is typed can't be a quantity, or null. The same words for every
 * mistake: they are read out again each time they change, while it is typed. */
export function quantityProblem(text: string): string | null {
  const typed = text.trim();
  // Not left to Number(): it reads 0x10 as 16 and 1e999 as infinity.
  const isNumber = /^(\d+\.?\d*|\.\d+)$/.test(typed);
  return isNumber && inRange(Number(typed)) ? null : PROBLEM;
}

/** The number to count with. One that can't be used counts as 0. */
export const quantityOf = (text: string): number =>
  quantityProblem(text) === null ? Number(text) : 0;

/** The same for a quantity that was worked out, not typed. It is rounded, since
 * 1.5 people for 2.2 hours comes out as 3.3000000000000003. */
export function usableQuantity(qty: number): number {
  const rounded = Number(qty.toFixed(4));
  return inRange(rounded) ? rounded : 0;
}

export function assertQuantity(qty: number): void {
  if (!inRange(qty)) {
    throw new Error(
      `Line quantity must be zero, or from ${MIN_PART} to ${MAX_QUANTITY}, got ${qty}`,
    );
  }
}

/** Refuse to copy lines into a new record while one was saved before quantities
 * had a limit. Give it every line, since the page numbers them all, and say
 * which are copied when some stay behind. */
export function assertCanCopy<Line extends { qty: number }>(
  lines: readonly Line[],
  {
    making,
    from,
    copied = () => true,
  }: { making: string; from: string; copied?: (line: Line) => boolean },
): void {
  const wrong = lines.findIndex((line) => copied(line) && !inRange(line.qty));
  if (wrong !== -1) {
    throw new ConvexError(
      `${making} not made. The quantity on line ${wrong + 1} can't be used. It must be 0, or ${QUANTITY_LIMITS}. Someone who can edit this ${from} has to correct it first.`,
    );
  }
}

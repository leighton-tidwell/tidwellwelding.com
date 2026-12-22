/** The quantity of a line on a quote, invoice or packing slip: what the box may
 * hold, and what the server takes. */

const MAX_QUANTITY = 1_000_000;
/** Smaller prints as 0, or as 1e-7. */
const MIN_PART = 0.0001;

const inRange = (qty: number) =>
  qty === 0 || (qty >= MIN_PART && qty <= MAX_QUANTITY);

/** Why what is typed can't be a quantity, or null. */
export function quantityProblem(text: string): string | null {
  const typed = text.trim();
  if (typed === "") return "Enter a quantity.";
  // Not left to Number(): it reads 0x10 as 16 and 1e999 as infinity.
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(typed)) {
    return "Use numbers only, without commas or units, such as 1000 or 2.5.";
  }
  return inRange(Number(typed))
    ? null
    : "Enter 0, or a quantity from 0.0001 to 1,000,000.";
}

/** The number to count with. One that can't be used counts as 0. */
export const quantityOf = (text: string): number =>
  quantityProblem(text) === null ? Number(text) : 0;

/** The same for a quantity that was worked out, not typed. */
export const usableQuantity = (qty: number): number => (inRange(qty) ? qty : 0);

export function assertQuantity(qty: number): void {
  if (!inRange(qty)) {
    throw new Error(
      `Line quantity must be zero, or from ${MIN_PART} to ${MAX_QUANTITY}, got ${qty}`,
    );
  }
}

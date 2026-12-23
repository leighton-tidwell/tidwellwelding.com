/** The most an hour of work can pay, in cents. A slip of the finger past it
 * would run through every timesheet. */
const MAX_CENTS_PER_HOUR = 100_000;

export const isPayRate = (cents: number | null): cents is number =>
  cents !== null &&
  Number.isSafeInteger(cents) &&
  cents >= 1 &&
  cents <= MAX_CENTS_PER_HOUR;

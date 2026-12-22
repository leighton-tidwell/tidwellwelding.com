/**
 * What counts as a reason for changing someone's time. Pure, so the form that
 * asks for one and the server function that stores it agree.
 */

/** Longest reason a timesheet correction may carry. */
export const MAX_REASON_CHARS = 500;

/** At least one letter or digit: "." or a space says nothing to an auditor. */
export function saysWhy(reason: string): boolean {
  return /[\p{L}\p{N}]/u.test(reason);
}

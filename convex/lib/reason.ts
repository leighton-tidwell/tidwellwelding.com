/**
 * What counts as a reason for changing someone's time. Pure, so the form that
 * asks for one and the server function that stores it agree.
 */

/** Longest reason a timesheet correction may carry. */
export const MAX_REASON_CHARS = 500;

/** At least three letters or digits: ".", "x" or a space tells an auditor
 * nothing. Hangul fillers count as letters but draw as blanks. */
export function saysWhy(reason: string): boolean {
  const drawn = reason.replace(/\p{Default_Ignorable_Code_Point}/gu, "");
  return (drawn.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 3;
}

import { ConvexError, v } from "convex/values";

/**
 * What counts as a reason: for changing someone's time, for undoing something
 * on a record, for putting one away. Pure, so the form that asks for one and
 * the server function that stores it agree.
 */

/** Longest reason, or note on one, anybody may leave. */
export const MAX_REASON_CHARS = 500;

/** At least three letters or digits: ".", "x" or a space tells an auditor
 * nothing. Hangul fillers count as letters but draw as blanks. */
export function saysWhy(reason: string): boolean {
  const drawn = reason.replace(/\p{Default_Ignorable_Code_Point}/gu, "");
  return (drawn.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 3;
}

/** Why a record is put away: one of these, with a note where it helps. */
export const ARCHIVE_REASONS = {
  mistake: "Made by mistake",
  duplicate: "Duplicate",
  replaced: "Replaced by a new one",
  test: "Test",
  other: "Other",
} as const;

export const archiveReasonValidator = v.object({
  kind: v.union(
    v.literal("mistake"),
    v.literal("duplicate"),
    v.literal("replaced"),
    v.literal("test"),
    v.literal("other"),
  ),
  note: v.optional(v.string()),
});
export type ArchiveReason = typeof archiveReasonValidator.type;

/** Archiving takes a pick; everything else says why in the person's words. */
export const reasonValidator = v.union(v.string(), archiveReasonValidator);
export type Reason = typeof reasonValidator.type;

/** Tabs from before a change needed a reason don't send one. */
const RELOAD = "Reload this page. This change now needs a reason.";
const TOO_LONG = `Keep the reason to ${MAX_REASON_CHARS} characters or fewer.`;

/** For a change that somebody else has made already, or one that asks for no
 * reason: a status going forward, an amount paid that did not go down. A reason
 * sent with it would be dropped without its writer knowing. */
export function refuseUnusedReason(
  reason: Reason | undefined,
  because = "Someone else has just made this change.",
) {
  if (reason === undefined) return;
  throw new ConvexError(`${because} Your reason was not saved.`);
}

export const TAKES_NO_REASON =
  "This change takes no reason, so nothing was changed.";

/** The reason, trimmed; refused when it says nothing or too much. */
export function requireReason(reason: Reason | undefined, what: string) {
  if (typeof reason !== "string") throw new ConvexError(RELOAD);
  const why = reason.trim();
  if (!saysWhy(why)) {
    throw new ConvexError(`Say why ${what} (a reason is required).`);
  }
  if (why.length > MAX_REASON_CHARS) throw new ConvexError(TOO_LONG);
  return why;
}

/** The pick, with its note trimmed or left off. "Other" says nothing alone. */
export function requireArchiveReason(
  reason: Reason | undefined,
): ArchiveReason {
  if (reason === undefined || typeof reason === "string") {
    throw new ConvexError(RELOAD);
  }
  const { kind } = reason;
  const note = reason.note?.trim();
  if (kind === "other" && !saysWhy(note ?? "")) {
    throw new ConvexError("Say why you are archiving it (Other needs a note).");
  }
  if (note && note.length > MAX_REASON_CHARS) throw new ConvexError(TOO_LONG);
  return note ? { kind, note } : { kind };
}

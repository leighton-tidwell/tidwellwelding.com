import { ConvexError } from "convex/values";

/**
 * The rules for a name that somebody types to sign. Reads no stored data and
 * asks for no sign-in, so that code outside convex/ can use it too.
 */

export const MAX_NAME = 100;

/** Characters that draw nothing, the blank braille cell, and line breaks. Not
 * the other wide or no-break spaces. */
export const HIDDEN =
  /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** Blanks that `HIDDEN` lets through, because Unicode counts them as visible: a
 * note head, two hieroglyph blanks, the Khitan filler and the stand-in for an
 * object. */
const BLANK = /[\u{1D159}\u{13441}\u{13442}\u{16FE4}\uFFFC]/u;

/** Refuses a name nobody could read back, or one over `MAX_NAME` characters, and
 * changes nothing in it. */
export function requireTypedName(typed: string): void {
  const tooLong = `Keep the name to ${MAX_NAME} characters or fewer.`;
  // Before normalizing: at most four typed units become one.
  if (typed.length > MAX_NAME * 4) throw new ConvexError(tooLong);
  // Without a letter, it could still be all marks or blanks.
  if (!/\p{L}/u.test(typed)) throw new ConvexError("Type your name.");
  if (HIDDEN.test(typed) || BLANK.test(typed)) {
    throw new ConvexError(
      "The name has a hidden character in it. Type it instead of pasting it.",
    );
  }
  // An accent typed as its own character doesn't count as one more.
  if (typed.normalize("NFC").length > MAX_NAME) throw new ConvexError(tooLong);
}

// Pure field rules shared by the quote form and both quote endpoints. No
// Convex imports: the browser bundle loads this file too.
//
// One table, so a field cannot be capped at one length by draftEstimate and
// another by submitQuote. It used to: `location` was 500 at the estimate step
// and 600 at submission, so a 550-character location passed the estimate and
// then failed the submission (issue #6). The stricter value wins here.
//
// These are rejection thresholds, not the (shorter) lengths a stored quote
// clips to — those live beside the row they are written to. The phone is
// stored whole, because its extension comes last.

import { phoneDigits } from "./emailTemplates";

export const FIELD_MAX = {
  name: 300,
  company: 300,
  phone: 100,
  email: 300,
  slot: 200,
  type: 200,
  material: 200,
  desc: 4000,
  dims: 500,
  thickness: 100,
  quantity: 100,
  timeline: 200,
  location: 500,
  compQuote: 100,
} as const;

/** Photo (or drawing) names a single request may carry. */
export const MAX_PHOTO_NAMES = 20;
/** Length of any one of those names. */
export const MAX_PHOTO_NAME_CHARS = 300;

/** An extension after too few digits to be a number: "555-0100 x-123" or
 * "555-010 ext 1234". A leading 1 is not counted. A bare "x" after 3 or 6
 * digits may be a separator, as in "817x555x0142". */
const SHORT_BEFORE_EXT =
  /^\D*(?:1\D*)?(?:(?:\d\D*){1,9}(?:ext|\s[x#][\s.:=(-]*\d)|[2-9]\D*(?:\d\D*){6,8}[x#,;])/i;

/** Whether a quote's phone is a US number with its area code. A leading 1 and
 * an extension are allowed but never count toward the ten digits. */
export function isQuotePhone(phone: string): boolean {
  const dialed = phoneDigits(phone);
  const typed = phone.replace(/\D/g, "");
  // phoneDigits keeps the "+" of any code but 1. Such a number passes only when
  // the ten digits typed are the ones dialed, as in "+817 555 0100".
  const digits = dialed === `+${typed}` ? typed : dialed;
  // An area code never starts with 0 or 1, so "+1 817 555 010" is one short.
  return /^[2-9]\d{9}$/.test(digits) && !SHORT_BEFORE_EXT.test(phone);
}

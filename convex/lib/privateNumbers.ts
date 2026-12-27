import { ConvexError } from "convex/values";

/**
 * Numbers that don't belong in text somebody types about a person: Social
 * Security, tax ID and card numbers. Pure, and it never repeats the text.
 */

const FOUND =
  "This looks like a Social Security, tax or card number. Take it out, then send again.";

/** 3-2-4 digits. */
const SOCIAL = /(?<!\d)\d{3}[ -]\d{2}[ -]\d{4}(?!\d)/;
/** 2-7 digits. */
const TAX = /(?<!\d)\d{2}-\d{7}(?!\d)/;
/** Either of them without its dashes. A longer number is no match. */
const NINE_DIGITS = /(?<!\d)\d{9}(?!\d)/;

const YEAR = String.raw`(?:19|20)\d{2}`;
const DATE = String.raw`${YEAR}-\d{1,2}-\d{1,2}|\d{1,2}-\d{1,2}-(?:${YEAR}|\d{2})`;
const PHONE = String.raw`(?:1[ -]?)?\d{3}[ -]?\d{3}[ -]?\d{4}`;
const ZIP = String.raw`\d{5}-\d{4}`;
const ONE_EVERYDAY = new RegExp(`^(?:${DATE}|${YEAR}|${PHONE}|${ZIP})$`);
/** A date, or more with a hyphen between them, also next to other numbers. Not
 * one that a hyphen without spaces joins to another number. */
const LONE_DATE = new RegExp(
  String.raw`(?<!\d|\d-)(?:${DATE})(?:-(?:${DATE}))*(?!\d|-\d)`,
  "g",
);
/** Groups as on a card whose last one can be part of a date: 4-4-4-4 or 4-6-4
 * digits, and 4-4-4 with 1 or 2 more, unless a year is first. Looks ahead, so
 * that one is also found right after another group. */
const CARD_GROUPS =
  /(?<!\d)(?=(\d{4}[ -](?:\d{4}[ -]\d{4}|\d{6})[ -]\d{4}|(?!19|20)(?:\d{4}[ -]){3}\d\d?)(?!\d))/g;

/** Whether a run is nothing but dates, years, phone numbers and
 * ZIP+4 codes. Two or more after each other can have a card's length. Not one
 * regular expression for the whole run: it can be split in very many ways. */
function isEveryday(run: string): boolean {
  const parts = run.split(/([ -])/);
  // Where a number can start: after a separator, with only whole ones before.
  const starts = new Set([0]);
  for (let from = 0; from < parts.length; from += 2) {
    if (!starts.has(from)) continue;
    // The longest is a phone number of four groups.
    for (let to = from + 1; to <= from + 7; to += 2) {
      if (ONE_EVERYDAY.test(parts.slice(from, to).join(""))) starts.add(to + 1);
    }
  }
  return starts.has(parts.length + 1);
}

/** One kind of dash and space, one at a time, and nothing that draws nothing. */
const plain = (text: string): string =>
  text
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/\s+/g, " ")
    .replace(/[\p{Pd}\u2212]+/gu, "-");

/** Without the spaces around a dash. */
const joined = (text: string): string => text.replace(/ ?-[ -]*/g, "-");

/** The check digit every card number ends in (Luhn). */
function passesCardCheck(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = Number(digits[digits.length - 1 - i]);
    const doubled = digit * 2;
    if (i % 2 === 0) sum += digit;
    else sum += doubled > 9 ? doubled - 9 : doubled;
  }
  return sum % 10 === 0;
}

/** A card may have other numbers right before or after it, so every row of
 * whole groups is tried. */
function hasCard(run: string): boolean {
  if (isEveryday(run)) return false;
  const groups = run.split(/[ -]/);
  return groups.some((_, from) => {
    let digits = "";
    for (const group of groups.slice(from, from + 19)) {
      digits += group;
      if (digits.length > 19) return false;
      if (digits.length >= 13 && passesCardCheck(digits)) return true;
    }
    return false;
  });
}

export function hasPrivateNumber(text: string): boolean {
  const spaced = plain(text);
  const line = joined(spaced);
  if (SOCIAL.test(line) || TAX.test(line)) return true;
  // First, because the end of a card can look like part of a date.
  if ([...line.matchAll(CARD_GROUPS)].some(([, card = ""]) => hasCard(card))) {
    return true;
  }
  // Dates before the spaces go, which tell them from a number beside them.
  const rest = joined(spaced.replace(LONE_DATE, "x"));
  return (rest.match(/\d(?:[ -]?\d)*/g) ?? []).some(hasCard);
}

/** For text that is about to be saved. */
export function refusePrivateNumbers(text: string): void {
  if (hasPrivateNumber(text)) throw new ConvexError(FOUND);
}

/** The same, and nine digits in a row are refused too. */
export function refusePrivateNumbersAndNineDigits(text: string): void {
  refusePrivateNumbers(text);
  if (NINE_DIGITS.test(plain(text))) throw new ConvexError(FOUND);
}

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
/** What can stand between two groups of one number. */
const BETWEEN = "[ ./_-]";
/** Like SOCIAL and TAX, or three groups of three, with anything of that between
 * the groups. For text without its dates. Not a price and a year after it, and
 * not a phone number after its country code or after another number. */
const NINE_IN_GROUPS = new RegExp(
  String.raw`(?<!\d)(?:(?!\d{3}\.\d\d )\d{3}${BETWEEN}\d{2}${BETWEEN}\d{4}|\d{2}${BETWEEN}\d{7}|(?<!\+(?:\d{1,3}${BETWEEN})?)\d{3}${BETWEEN}\d{3}(${BETWEEN})\d{3}(?!\1\d{4}(?!\d)))(?!\d)`,
);
/** 3-2-4 digits with a sentence that ends after the first three. NINE_IN_GROUPS
 * takes it for a price and a year. */
const SPLIT_SOCIAL = /(?<!\d)\d{3} ?\. \d{2}[ -]\d{4}(?!\d)/;
/** SOCIAL or TAX without its dashes. A longer number is no match. */
const NINE_DIGITS = /(?<!\d)\d{9}(?!\d)/;

const YEAR = String.raw`(?:19|20)\d{2}`;
const DATE = String.raw`${YEAR}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}[./-]\d{1,2}[./-](?:${YEAR}|\d{2})`;
const PHONE = String.raw`(?:1[ ./-]?)?\d{3}[ ./-]?\d{3}[ ./-]?\d{4}`;
const ZIP = String.raw`\d{5}[ ./-]\d{4}`;
const PRICE = String.raw`\d{1,7}\.\d{2}`;
const ONE_EVERYDAY = new RegExp(
  `^(?:${DATE}|${YEAR}|${PHONE}|${ZIP}|${PRICE})$`,
);
/** Two years with one more digit before or after them. */
const YEARS_AND_DIGIT = new RegExp(
  `^(?:\\d ${YEAR}[ /-]${YEAR}|${YEAR}[ /-]${YEAR} \\d)$`,
);
/** A date, or more with a hyphen between them, also next to other numbers. Not
 * one that a hyphen, dot, slash or underscore without spaces joins to another number. */
const LONE_DATE = new RegExp(
  String.raw`(?<!\d|\d[./_-])(?:${DATE})(?:-(?:${DATE}))*(?!\d|[./_-]\d)`,
  "g",
);
/** A phone number with its area code in brackets, unless more digits are joined
 * to it. */
const BRACKET_PHONE = /\(\d{3}\)[ ./-]{0,3}\d{3}[ ./-]{0,3}\d{4}(?![./_-]?\d)/g;
/** Groups as on a card that can look like part of a date or a phone number:
 * 4-4-4 digits with 3 or 4 more, 4-6 with 4 to 6 more, and 4-4-4 with 1 or 2
 * more, unless a year is first. Looks ahead, so that one is also found right
 * after another group. */
const CARD_GROUPS =
  /(?<!\d)(?=(\d{4}[ ./_-](?:\d{4}[ ./_-]\d{4}[ ./_-]\d{3,4}|\d{6}[ ./_-]\d{4,6})|(?!19|20)(?:\d{4}[ ./_-]){3}\d\d?)(?!\d))/g;

/** Whether a run is nothing but dates, years, phone numbers,
 * ZIP+4 codes and prices. Two or more after each other can have a card's length. Not one
 * regular expression for the whole run: it can be split in very many ways. */
function isEveryday(run: string): boolean {
  const parts = run.split(/([ ./_-])/);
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

/** A digit of any script as 0 to 9. Unicode keeps the ten of a script together,
 * in order. */
function asciiDigit(digit: string): string {
  const code = digit.codePointAt(0) ?? 0;
  let zero = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
  return String((code - zero) % 10);
}

/** One kind of dash, slash, dot, digit and space, one at a time. Control signs
 * stay: `plain` takes them out first. */
const oneKind = (text: string, digit = asciiDigit): string =>
  text
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/(?![0-9])\p{Nd}/gu, digit)
    .replace(/\s+/g, " ")
    .replace(/[\p{Pd}\u2212]+/gu, "-")
    .replace(/[/\\\u2044\u2215]+/g, "/")
    .replace(/[.\u00b7\u2022\u2219]+/g, ".")
    .replace(/_+/g, "_");

/** One kind of dash, slash, dot, digit and space, one at a time, and nothing
 * that draws nothing. A raised, lowered or circled digit or a fraction
 * (`\p{No}`) stays apart from the number beside it. */
const plain = (text: string): string =>
  oneKind(
    text
      .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]|[^\P{Cc}\s]/gu, "")
      .replace(/(?<=\p{Nd})(?=[\u00bc-\u00be\u2150-\u215f\u2189])/gu, "-")
      .replace(/(?<=\p{Nd})(?=\p{No})|(?<=\p{No})(?=\p{Nd})/gu, "_"),
  );

/** As it was typed: a sign can be part of the number, or end it. So can a digit
 * of another script, which the second one reads as a letter. */
const typed = (text: string): string[] => [
  oneKind(text),
  oneKind(text, () => "x"),
];

/** Without the spaces around a dash, slash or underscore, or before a dot. A
 * dot with a space after it ends a sentence. */
const joined = (text: string): string =>
  text
    .replace(/ ?-[ -]*/g, "-")
    .replace(/ ?([/_]) ?/g, "$1")
    .replace(/ \.(?=\d)/g, ".");
/** The same, with a sentence that ends between two numbers read over. */
const acrossSentences = (text: string): string =>
  joined(text).replace(/(?<=\d) ?\. (?=\d)/g, ".");

/** Without the brackets around a group that two and then four digits follow, as
 * in 3-2-4. A space stays on both sides, so that it joins no number before it. */
const withoutBrackets = (text: string): string =>
  text.replace(
    / ?[([{] ?(\d{1,3}) ?[)\]}] ?(?=-? ?\d{2} ?[ -] ?\d{4}(?!\d))/g,
    " $1 ",
  );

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
 * whole groups is tried, up to one that ends in the cents of a price. */
function hasCard(run: string): boolean {
  if (isEveryday(run)) return false;
  const cents = new Set(
    [...run.matchAll(/(?<=(?:^| )\d+\.)\d\d(?= |$)/g)].map(
      ({ index }) => index,
    ),
  );
  const groups = [...run.matchAll(/\d+/g)];
  return groups.some((_, from) => {
    let digits = "";
    for (const [i, { 0: group, index }] of groups
      .slice(from, from + 19)
      .entries()) {
      if (i > 0 && cents.has(index)) return false;
      digits += group;
      if (digits.length > 19) return false;
      if (digits.length >= 13 && passesCardCheck(digits)) return true;
    }
    return false;
  });
}

const EDGE_YEARS = new RegExp(
  `^(?:${YEAR}${BETWEEN})+|(?:${BETWEEN}${YEAR})+$`,
  "g",
);

/** Two job numbers, of four and five digits. */
const TWO_JOBS = /^\d{4} \d{5}$/;
/** Hours in quarters after each other, at least one of them with a dot. */
const HOURS =
  /^(?=.*\.)\d{1,2}(?:\.(?:00?|25|50?|75))?(?: \d{1,2}(?:\.(?:00?|25|50?|75))?)*$/;
const DAY = String.raw`(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])`;
const ITS_YEAR = String.raw`\/(?:${YEAR}|\d{2})`;
const INCH = String.raw`(?:\d{1,2}-)?\d{1,2}\/(?:2|4|8|16|32|64)`;
/** A day without its year, two days with a dash between them of which at most
 * one has its year, or an inch size such as 3/8 or 1-1/2, or two of those with a
 * dash between them. No dash, dot, slash or underscore may join it to another
 * number. */
const DAY_OR_INCH = new RegExp(
  String.raw`(?<![\d./_-])(?:${DAY}(?:-${DAY}(?:${ITS_YEAR})?|${ITS_YEAR}-${DAY})?|${INCH}(?:-${INCH})?)(?![\d./_-])`,
);

/** Nine digits in two groups or more, also with years before or after them. */
function hasNineInGroups(run: string): boolean {
  if (isEveryday(run)) return false;
  const usual = [YEARS_AND_DIGIT, TWO_JOBS, HOURS, DAY_OR_INCH];
  const parts = [run, run.replace(EDGE_YEARS, "")];
  if (parts.some((part) => usual.some((one) => one.test(part)))) return false;
  return parts.some(
    (part) => /\D/.test(part) && part.replace(/\D/g, "").length === 9,
  );
}

/** Numbers with at most one space, dot, slash, underscore or dash between them. */
const runsIn = (text: string): string[] =>
  text.match(/\d(?:[ ./_-]?\d)*/g) ?? [];

/** Without its dates and phone numbers in brackets. Before the spaces go, which
 * tell a date from a number beside it. */
const undated = (spaced: string): string =>
  spaced.replace(LONE_DATE, "x").replace(BRACKET_PHONE, "x");

/** A card, or nine digits in the groups of a Social Security or tax number. */
function hasUsualGroups(spaced: string): boolean {
  const line = acrossSentences(spaced);
  if (SOCIAL.test(line) || TAX.test(line)) return true;
  // First, because part of a card can look like a date or a phone number.
  if ([...line.matchAll(CARD_GROUPS)].some(([, card = ""]) => hasCard(card))) {
    return true;
  }
  const rest = undated(spaced);
  const across = acrossSentences(rest);
  if (NINE_IN_GROUPS.test(across) || SPLIT_SOCIAL.test(spaced)) return true;
  return [...runsIn(across), ...runsIn(joined(rest))].some(hasCard);
}

export function hasPrivateNumber(text: string): boolean {
  const spaced = withoutBrackets(plain(text));
  if ([spaced, ...typed(text).map(withoutBrackets)].some(hasUsualGroups)) {
    return true;
  }
  return runsIn(joined(undated(spaced))).some(hasNineInGroups);
}

/** For text that is about to be saved. */
export function refusePrivateNumbers(text: string): void {
  if (hasPrivateNumber(text)) throw new ConvexError(FOUND);
}

/** The same, and nine digits in a row are refused too. */
export function refusePrivateNumbersAndNineDigits(text: string): void {
  refusePrivateNumbers(text);
  if ([plain(text), ...typed(text)].some((one) => NINE_DIGITS.test(one))) {
    throw new ConvexError(FOUND);
  }
}

/**
 * What a signature page says: every text in its order, one fingerprint over all
 * of them, and the limits they keep to. Convex mutations load this file too, so
 * it doesn't read stored data or the clock, loads no font or PDF package, and
 * takes no text or time zone from the runtime, which can differ between two of
 * them.
 */

/**
 * Goes up with any change to the fields, their order, their labels, the font,
 * any text this file writes or changes itself, such as a time or "no name", or
 * how the page is drawn. Keep the code of every layout that saved records have.
 */
export const LAYOUT_VERSION = 1;

/** Longest texts, in UTF-16 units, as `length` counts them. */
export const TITLE_MAX = 120;
export const EDITION_MAX = 50;
export const STATEMENT_MAX = 2_000;
export const CONSENT_VERSION_MAX = 50;
export const CONSENT_WORDING_MAX = 10_000;
/** The most `requireTypedName` can let through, accents typed on their own. */
export const TYPED_NAME_MAX = 400;
/** No text is longer. The account's name and email get this one here; the server
 * has already refused any over its own limits, which are much shorter. */
export const TEXT_MAX = 100_000;

/** Convex promises only that an ID is a string. Today's have 31 to 37 lower-case
 * letters and digits, so this leaves room. */
const RECORD_ID_MAX = 64;
const RECORD_ID = new RegExp(`^[0-9A-Za-z_-]{1,${RECORD_ID_MAX}}$`);

/** From the start of 2007 in Central time, the first year of today's rule for
 * daylight time, to the end of 2100 in UTC. */
export const FIRST_TIME = Date.UTC(2007, 0, 1, 6);
export const LAST_TIME = Date.UTC(2101, 0, 1) - 1;
/** A document's date has no time zone, so it may be older. */
export const FIRST_DAY = Date.UTC(1900, 0, 1);

/** Take the place of the two values nobody knows until the record is saved. Each
 * is at least as wide as any real one, and is never a real one itself. */
export const RECORD_ID_STAND_IN = "—".repeat(RECORD_ID_MAX);
export const SIGNED_AT_STAND_IN =
  "September 30, 2100, 10:00:00 AM UTC\nSeptember 30, 2100, 10:00:00 AM CDT (Central)";

export const isRecordId = (id: string) => RECORD_ID.test(id);

const isBetween = (first: number, ms: number, last: number) =>
  Number.isInteger(ms) && ms >= first && ms <= last;
export const isPageTime = (ms: number) => isBetween(FIRST_TIME, ms, LAST_TIME);

const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );
const HOUR = 60 * 60 * 1000;

/** A day as the page prints it, the same in every time zone. */
export const dayText = (day: Date) =>
  `${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}, ${day.getUTCFullYear()}`;

function clock(ms: number, zone: string): string {
  const at = new Date(ms);
  const hour = at.getUTCHours();
  const [minute, second] = [at.getUTCMinutes(), at.getUTCSeconds()].map((n) =>
    String(n).padStart(2, "0"),
  );
  return `${dayText(at)}, ${hour % 12 || 12}:${minute}:${second} ${hour < 12 ? "AM" : "PM"} ${zone}`;
}

/** From the second Sunday of March to the first of November, 2 AM on the clock
 * both times. */
function isDaylightTime(ms: number): boolean {
  const year = new Date(ms).getUTCFullYear();
  const sunday = (month: number, from: number, hour: number) => {
    const weekday = new Date(Date.UTC(year, month, from)).getUTCDay();
    return Date.UTC(year, month, from + ((7 - weekday) % 7), hour);
  };
  return ms >= sunday(2, 8, 8) && ms < sunday(10, 1, 7);
}

/** An instant in milliseconds, in UTC and in Central time, one under the other. */
export function timeText(ms: number): string {
  if (!isPageTime(ms)) throw new Error("not a valid time");
  const [hours, zone] = isDaylightTime(ms) ? [5, "CDT"] : [6, "CST"];
  return `${clock(ms, "UTC")}\n${clock(ms - hours * HOUR, zone)} (Central)`;
}

/** Without the empty lines at its end. */
function withoutEmptyEnd(text: string): string {
  const end = text.trimEnd().length;
  const lineBreak = text.slice(end).search(/[\r\n]/);
  return lineBreak < 0 ? text : text.slice(0, end + lineBreak);
}

const ACTS = { received: "Received", agreed: "Agreed" };
const SHA_256 = /^[0-9a-f]{64}$/;

/** What one signature is about. Times are in milliseconds. */
export type SignatureFacts = {
  recordId: string;
  title: string;
  editionLabel: string;
  /** The day printed on the document, by its UTC day. */
  editionDate: number;
  /** Of the document's file, in lower-case hex. */
  sha256: string;
  act: keyof typeof ACTS;
  statement: string;
  consentWording: string;
  consentVersion: string;
  typedName: string;
  accountName?: string;
  accountEmail: string;
  releasedAt: number;
  passwordCheckedAt: number;
  signedAt: number | typeof SIGNED_AT_STAND_IN;
  /** The older record, when this one corrects it. */
  replaces?: { recordId: string; signedAt: number };
};

/** Each field's label, the longest text it takes, and whether that text may have
 * more than one line. The times have no limit: both their lines are ours. */
export const FIELDS = {
  recordId: { label: "Record ID", max: RECORD_ID_MAX },
  title: { label: "Document", max: TITLE_MAX },
  editionLabel: { label: "Edition", max: EDITION_MAX },
  editionDate: { label: "Date on the document", max: 50 },
  sha256: { label: "SHA-256 of the document's file", max: 64 },
  act: { label: "Received or agreed", max: 50 },
  statement: { label: "Statement", max: STATEMENT_MAX, lines: true },
  consentWording: {
    label: "Consent to sign electronically",
    max: CONSENT_WORDING_MAX,
    lines: true,
  },
  consentVersion: { label: "Version of the consent", max: CONSENT_VERSION_MAX },
  typedName: { label: "Signed electronically by", max: TYPED_NAME_MAX },
  accountName: { label: "Name on the account", max: TEXT_MAX },
  accountEmail: { label: "Email of the account", max: TEXT_MAX },
  releasedAt: { label: "The file was released to this session" },
  passwordCheckedAt: { label: "The password was checked" },
  signedAt: { label: "Signed" },
  replacedRecordId: { label: "Replaces the older record", max: RECORD_ID_MAX },
  replacedSignedAt: { label: "The older record was signed" },
} satisfies Record<string, { label: string; max?: number; lines?: true }>;

export type FieldName = keyof typeof FIELDS;
export type PageTexts = {
  layoutVersion: number;
  fields: { name: FieldName; label: string; text: string }[];
};

/**
 * The texts of the signature page, always in this order. An ID, a time, a SHA-256
 * or an act outside its format is an error, which doesn't repeat it. Nothing is
 * signed with blanks and answers yet, so there is no field for them.
 */
export function pageTexts(facts: SignatureFacts): PageTexts {
  const fields: PageTexts["fields"] = [];
  const add = (name: FieldName, text: string) =>
    fields.push({ name, label: FIELDS[name].label, text });
  const addId = (name: FieldName, id: string) => {
    if (!isRecordId(id)) throw new Error(`${name}: not a valid ID`);
    add(name, id);
  };
  const addTime = (name: FieldName, ms: number) => {
    if (!isPageTime(ms)) throw new Error(`${name}: not a valid time`);
    add(name, timeText(ms));
  };

  if (facts.recordId === RECORD_ID_STAND_IN) add("recordId", facts.recordId);
  else addId("recordId", facts.recordId);
  add("title", facts.title);
  add("editionLabel", facts.editionLabel);
  if (!isBetween(FIRST_DAY, facts.editionDate, LAST_TIME)) {
    throw new Error("editionDate: not a valid day");
  }
  add("editionDate", dayText(new Date(facts.editionDate)));
  if (!SHA_256.test(facts.sha256)) throw new Error("sha256: not a valid hash");
  add("sha256", facts.sha256);
  if (!Object.hasOwn(ACTS, facts.act)) throw new Error("act: not a valid act");
  add("act", ACTS[facts.act]);
  add("statement", withoutEmptyEnd(facts.statement));
  add("consentWording", withoutEmptyEnd(facts.consentWording));
  add("consentVersion", facts.consentVersion);
  add("typedName", facts.typedName);
  add("accountName", facts.accountName?.trim() ? facts.accountName : "no name");
  add("accountEmail", facts.accountEmail);
  addTime("releasedAt", facts.releasedAt);
  addTime("passwordCheckedAt", facts.passwordCheckedAt);
  if (facts.signedAt === SIGNED_AT_STAND_IN) add("signedAt", facts.signedAt);
  else addTime("signedAt", facts.signedAt);
  if (facts.replaces) {
    addId("replacedRecordId", facts.replaces.recordId);
    addTime("replacedSignedAt", facts.replaces.signedAt);
  }
  return { layoutVersion: LAYOUT_VERSION, fields };
}

/** As `addSignaturePages` takes them: the record ID stands at the top of every
 * page, so it isn't a row as well. */
export function pageRows({ fields }: PageTexts) {
  const recordId = fields.find(({ name }) => name === "recordId")?.text ?? "";
  return { recordId, lines: fields.filter(({ name }) => name !== "recordId") };
}

/**
 * The SHA-256 of the layout version and the texts, in hex. It covers all of them
 * but two, which nobody knows until the record is saved: the record's ID and the
 * time it was signed. Their names and labels still count.
 * Facts that give the same texts have the same fingerprint, such as two times in
 * one second. Texts that only look the same on the page don't, such as an accent
 * typed as its own character.
 */
export async function fingerprint(texts: PageTexts): Promise<string> {
  const fields = texts.fields.map(({ name, label, text }) =>
    name === "recordId" || name === "signedAt"
      ? { name, label }
      : { name, label, text },
  );
  const json = JSON.stringify([texts.layoutVersion, fields]);
  const hash = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(json),
  );
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

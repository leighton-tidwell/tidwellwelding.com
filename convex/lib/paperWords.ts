import { type Infer, v } from "convex/values";
import {
  EDITION_MAX,
  FIRST_DAY,
  LAST_TIME,
  STATEMENT_MAX,
  TITLE_MAX,
} from "../../src/lib/signed-pdf/page-texts";
import { whyNotPrintable } from "../../src/lib/signed-pdf/signature-page";
import { sha256Hex } from "../auth";
import { dayOf } from "./dates";
import { HIDDEN } from "./onboarding";
import type { signPaperWords } from "./signPapers";

/** The words of a paper: what the signer reads about it, and who it is for. */
export type PaperWords = Infer<typeof signPaperWords>;

/** The same words before they are checked, as the command line sends them. */
export const sentPaperWords = v.object({
  title: v.string(),
  editionLabel: v.string(),
  /** The day printed on the document, "YYYY-MM-DD". */
  editionDate: v.string(),
  act: v.string(),
  statement: v.string(),
  audience: v.string(),
});
type SentWords = Infer<typeof sentPaperWords>;

/** A day like "2027-01-02" at midnight UTC, or nothing for any other text and
 * for a day a signature page can't print. */
export function dayAt(day: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
  const ms = Date.parse(`${day}T00:00:00Z`);
  // February 30 is no day, though some runtimes read it as one in March.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day) {
    return;
  }
  if (ms >= FIRST_DAY && ms <= LAST_TIME) return ms;
}

/** Whether this can be the day of the owner's yes: not after today in Granbury. */
export const isPastDay = (day: string) =>
  dayAt(day) !== undefined && day <= dayOf(Date.now());

/** The length comes first: the other checks take long on a long text. */
const isPrintable = (text: string, max: number) =>
  text.length <= max && text === text.trim() && !whyNotPrintable(text);
const isLine = (text: string, max: number) =>
  isPrintable(text, max) && !HIDDEN.test(text) && !/\s{2}/.test(text);

/** Whether a signature page can print the words, and they are of a kind that can
 * be published. Only the statement may have more than one line. */
export const areWords = (words: SentWords): words is PaperWords =>
  isLine(words.title, TITLE_MAX) &&
  isLine(words.editionLabel, EDITION_MAX) &&
  dayAt(words.editionDate) !== undefined &&
  (words.act === "received" || words.act === "agreed") &&
  isPrintable(words.statement, STATEMENT_MAX) &&
  words.statement.split("\n").every((line) => !HIDDEN.test(line)) &&
  words.audience === "contractor";

/** One SHA-256 over all the words, exactly as they are. The order is part of it. */
export const wordsSha256 = (words: PaperWords): Promise<string> =>
  sha256Hex(
    JSON.stringify([
      words.title,
      words.editionLabel,
      words.editionDate,
      words.act,
      words.statement,
      words.audience,
    ]),
  );

import { FIELDS, type FieldName, type PageTexts, pageRows } from "./page-texts";
import {
  countSignaturePages,
  type NotPrintable,
  whyNotPrintable,
} from "./signature-page";

export const PAGES_MAX = 100;

type WhyNot = NotPrintable | "not one line";
/** Never holds a text. */
export type PageProblem =
  | { problem: "field"; field: FieldName; why: WhyNot }
  | { problem: "too many pages" };

/** Any space or line break but the plain space, or two spaces in a row. */
const NOT_ONE_LINE = /(?! )\p{White_Space}| {2}/u;

function whyNotField(field: FieldName, text: string): WhyNot | undefined {
  const rule: { label: string; max?: number; lines?: true } = FIELDS[field];
  if (rule.max !== undefined) {
    if (text.length > rule.max) return "too long";
    if (!rule.lines && NOT_ONE_LINE.test(text)) return "not one line";
  }
  return whyNotPrintable(text);
}

/**
 * The first reason why these texts can't become signature pages, or undefined
 * when they can. Ask before a signature is saved.
 */
export async function whyNotOnPages(
  texts: PageTexts,
): Promise<PageProblem | undefined> {
  for (const { name: field, text } of texts.fields) {
    const why = whyNotField(field, text);
    if (why) return { problem: "field", field, why };
  }
  const { recordId, lines } = pageRows(texts);
  if ((await countSignaturePages(recordId, lines)) > PAGES_MAX) {
    return { problem: "too many pages" };
  }
}

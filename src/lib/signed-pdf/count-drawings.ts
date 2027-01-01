import {
  PDFArray,
  PDFDict,
  type PDFDocument,
  PDFName,
  type PDFObject,
  PDFStream,
} from "pdf-lib";
import { SignedPdfError } from "./signature-page";

/** The most separate drawings in one paper. */
const MOST_DRAWINGS = 32;
export const TOO_MANY_DRAWINGS = "A file has too many separate drawings";

const CONTENTS = PDFName.of("Contents");
export const SUBTYPE = PDFName.of("Subtype");
const FORM = PDFName.of("Form");
export const PATTERN = PDFName.of("PatternType");
export const LETTERS = PDFName.of("CharProcs");

/** Every dictionary that has this key, in this part and in the lists inside it. */
export function having(key: PDFName, part?: PDFObject): PDFDict[] {
  if (part instanceof PDFStream) return having(key, part.dict);
  if (part instanceof PDFArray) {
    return part.asArray().flatMap((one) => having(key, one));
  }
  if (!(part instanceof PDFDict)) return [];
  const inside = part.values().flatMap((one) => having(key, one));
  return part.has(key) ? [part, ...inside] : inside;
}

/** The dictionary under this key. A paper can use the same word for something else. */
export function dictIn(
  dict: PDFDict | undefined,
  key: PDFName,
): PDFDict | undefined {
  const found = dict?.lookup(key);
  return found instanceof PDFDict ? found : undefined;
}

/** A font's letters, when they are small drawings. */
export const lettersOf = (font: PDFDict) =>
  dictIn(font, LETTERS)?.values() ?? [];

/** Whether this part is a form or a pattern: a drawing that others can use. */
export const isDrawing = (part: PDFObject): part is PDFStream =>
  part instanceof PDFStream &&
  (part.dict.get(SUBTYPE) === FORM || part.dict.has(PATTERN));

/**
 * Refuses a paper with more than MOST_DRAWINGS separate drawings: the parts of its
 * pages, forms, patterns, and letters that are small drawings. One that is used many
 * times counts once, and one that nothing uses counts too.
 */
export function checkDrawings(pdf: PDFDocument) {
  const found = new Set<PDFObject>();
  for (const { node } of pdf.getPages()) {
    const contents = node.Contents();
    const own = node.get(CONTENTS);
    const parts = contents instanceof PDFArray ? contents.asArray() : [own];
    for (const part of parts) if (part) found.add(part);
  }
  for (const [ref, part] of pdf.context.enumerateIndirectObjects()) {
    for (const font of having(LETTERS, part)) {
      for (const letter of lettersOf(font)) found.add(letter);
    }
    if (isDrawing(part)) found.add(ref);
  }
  if (found.size > MOST_DRAWINGS) {
    throw new SignedPdfError(TOO_MANY_DRAWINGS);
  }
}

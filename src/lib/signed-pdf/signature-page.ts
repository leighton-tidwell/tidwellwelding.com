import fontkit from "@pdf-lib/fontkit";
import {
  decodeFromBase64,
  degrees,
  PageSizes,
  PDFDocument,
  type PDFFont,
  rgb,
} from "pdf-lib";
import { NOTO_SANS_BASE64 } from "./noto-sans";
import { isPageTime, TEXT_MAX, timeText } from "./page-texts";

/** One labelled fact. Labels are ours, so an error may repeat them. */
export type SignatureLine = { label: string; text: string };

/** The message never holds what a person typed. */
export class SignedPdfError extends Error {
  override name = "SignedPdfError";
}

const [PAGE_WIDTH, PAGE_HEIGHT] = PageSizes.Letter;
const MARGIN = 50;
const LABEL_WIDTH = 125;
const TEXT_X = MARGIN + LABEL_WIDTH + 10;
const TEXT_WIDTH = PAGE_WIDTH - MARGIN - TEXT_X;
const SIZE = 9.5;
const LEADING = 14;
const ID_SIZE = 7;
const ID_LEADING = 10;
const ROW_GAP = 7;
const TITLE_Y = PAGE_HEIGHT - MARGIN - 10;

let letters: Set<number> | undefined;
/** A letter and its accent typed as two characters become the one the font has.
 * Unicode defines the two as the same text. */
const compose = (text: string) =>
  text.replaceAll("\r\n", "\n").normalize("NFC");

export type NotPrintable =
  "too long" | "has a character that can't be printed" | "empty";

/**
 * Why a signature page can't print this text, or undefined when it can. The
 * answer never holds the text. Ask before a signature is saved: one that can't
 * be printed could never get its PDF. Line breaks and runs of spaces pass here:
 * a field that has one line refuses both itself, and every field sets its own
 * limit on its length first.
 */
export function whyNotPrintable(text: string): NotPrintable | undefined {
  if (!letters) {
    letters = new Set(
      fontkit.create(decodeFromBase64(NOTO_SANS_BASE64)).characterSet,
    );
    letters.delete(0xffff); // Ends the font's own list. It isn't a letter.
    letters.add(0x0a); // A line break.
  }
  if (text.length > TEXT_MAX) return "too long";
  // No letter has four accents.
  if (/\p{M}{4}/u.test(text)) return "has a character that can't be printed";
  const composed = compose(text);
  if (!composed.trim()) return "empty";
  for (const char of composed) {
    if (!letters.has(char.codePointAt(0) as number)) {
      return "has a character that can't be printed";
    }
  }
}

/** An instant in milliseconds, in UTC and in shop time, one under the other. */
export function timeLine(label: string, ms: number): SignatureLine {
  if (!isPageTime(ms)) throw new SignedPdfError(`${label}: not a valid time`);
  return { label, text: timeText(ms) };
}

/** Every character ends up on exactly one line, spaces included. */
function wrap(text: string, font: PDFFont, width: number, size = SIZE) {
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= width;
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let line = "";
    for (const word of paragraph.match(/[^ ]+ *| +/g) ?? []) {
      if (fits(line + word)) {
        line += word;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const char of word) {
        if (!fits(line + char)) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    return [...lines, line];
  });
}

/** Where every line goes, page by page. Draws nothing: only the font goes in. */
async function layOut(
  pdf: PDFDocument,
  recordId: string,
  lines: SignatureLine[],
) {
  const id = { label: "Record ID", text: recordId };
  for (const { label, text } of [id, ...lines]) {
    if (whyNotPrintable(label)) {
      throw new SignedPdfError("A label can't be printed");
    }
    const why = whyNotPrintable(text);
    if (why) throw new SignedPdfError(`${label}: ${why}`);
  }
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(NOTO_SANS_BASE64, { subset: true });

  const idText = `Record ID: ${compose(recordId)}`;
  const idLines = wrap(idText, font, PAGE_WIDTH - 2 * MARGIN, ID_SIZE);
  // It is on every page, so it has to leave room for the lines.
  if (idLines.length > 10) throw new SignedPdfError("Record ID: too long");
  const firstLineY = TITLE_Y - 20 - idLines.length * ID_LEADING;

  const pages: { label?: string; text?: string; y: number }[][] = [[]];
  let y = firstLineY;
  for (const line of lines) {
    const [label, text] = [compose(line.label), compose(line.text)];
    let labels = wrap(label, font, LABEL_WIDTH);
    if (labels.length > 10) throw new SignedPdfError("A label is too long");
    const texts = wrap(text, font, TEXT_WIDTH);
    // A label stays whole, with its text beside it.
    if (y - (labels.length - 1) * LEADING < MARGIN) {
      pages.push([]);
      y = firstLineY;
    }
    for (let i = 0; labels.length > 0 || i < texts.length; i++) {
      if (y < MARGIN) {
        pages.push([]);
        y = firstLineY;
        // Every page starts with a label.
        labels = wrap(`${label} (continued)`, font, LABEL_WIDTH);
      }
      pages.at(-1)?.push({ label: labels.shift(), text: texts[i], y });
      y -= LEADING;
    }
    y -= ROW_GAP;
  }
  return { font, idLines, pages };
}

/** How many pages `addSignaturePages` adds for the same lines. */
export async function countSignaturePages(
  recordId: string,
  lines: SignatureLine[],
): Promise<number> {
  const { pages } = await layOut(await PDFDocument.create(), recordId, lines);
  return pages.length;
}

/**
 * Add signature pages with these lines to the end of `pdf`, each page with the
 * record's ID in small type. They hold nothing else, and nothing else about the
 * document changes: leaving out the fingerprint is leaving out its line.
 */
export async function addSignaturePages(
  pdf: PDFDocument,
  recordId: string,
  lines: SignatureLine[],
): Promise<void> {
  const { font, idLines, pages } = await layOut(pdf, recordId, lines);

  const color = rgb(0.35, 0.35, 0.35);
  for (const [i, rows] of pages.entries()) {
    const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    // Otherwise inherited from the original, which may be cropped or turned.
    page.setRotation(degrees(0));
    page.setCropBox(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
    page.setFont(font);
    const title = `Signature page ${i + 1} of ${pages.length}`;
    page.drawText(title, { x: MARGIN, y: TITLE_Y, size: 16 });
    for (const [n, line] of idLines.entries()) {
      const idY = TITLE_Y - 14 - n * ID_LEADING;
      page.drawText(line, { x: MARGIN, y: idY, size: ID_SIZE, color });
    }
    for (const { label, text, y } of rows) {
      if (label) page.drawText(label, { x: MARGIN, y, size: SIZE, color });
      if (text) page.drawText(text, { x: TEXT_X, y, size: SIZE });
    }
  }
}

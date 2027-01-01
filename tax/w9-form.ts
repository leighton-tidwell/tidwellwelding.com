/**
 * Fills in the official Form W-9. Nothing in src/ or convex/ may import this
 * folder.
 *
 * `fw9.pdf` beside this file is https://www.irs.gov/pub/irs-pdf/fw9.pdf,
 * unchanged. A new revision moves the boxes: look at each one in a picture
 * before changing the values below.
 */
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, type PDFFont, PDFName, type PDFPage } from "pdf-lib";
import { z } from "zod";
import { NOTO_SANS_BASE64 } from "../src/lib/signed-pdf/noto-sans";
import { whyNotPrintable } from "../src/lib/signed-pdf/signature-page";

export const W9_REVISION = "2024-03";
export const W9_SHA256 =
  "2d420cbb4123dcf1fb82595b2359cfbb5d81f00b9df9d359fcc7af361d093f53";
export const MAX_W9_BYTES = 1_048_572;

/** The message names a box at most. It never holds an answer. */
export class W9Error extends Error {
  override name = "W9Error";
}

// More than the widest box holds, accents typed apart included.
const MAX_LENGTH = 500;

/** Every box for text on this form has one line. */
export function whyNotOneLine(text: string): string | undefined {
  if (text.length > MAX_LENGTH) return "too long";
  if (/[\n\v\f\r\u0085\u2028\u2029]/.test(text)) return "has a line break";
  if (/\s{2}/.test(text)) return "has two spaces in a row";
  return whyNotPrintable(text);
}

const oneLine = z.string().superRefine((text, context) => {
  const message = whyNotOneLine(text);
  if (message) context.addIssue({ code: "custom", message });
});

const answersSchema = z.strictObject({
  name: oneLine,
  businessName: oneLine.optional(),
  /** Line 3a. */
  business: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.enum([
        "individual",
        "cCorporation",
        "sCorporation",
        "partnership",
        "trustOrEstate",
      ]),
    }),
    z.strictObject({ kind: z.literal("llc"), code: z.enum(["C", "S", "P"]) }),
    z.strictObject({ kind: z.literal("other"), text: oneLine }),
  ]),
  /** Line 3b: "you have any foreign partners, owners, or beneficiaries". */
  foreignPartners: z.boolean(),
  exemptPayeeCode: oneLine.optional(),
  fatcaCode: oneLine.optional(),
  address: oneLine,
  cityStateZip: oneLine,
  /** "ssn" is for a Social Security number or an ITIN. */
  numberKind: z.enum(["ssn", "ein"]),
  crossOutItem2: z.boolean(),
});

/** Everything but the tax number, which has its own step. */
export type W9Answers = z.infer<typeof answersSchema>;

export const BOX_NAMES: Record<keyof W9Answers, string> = {
  name: "Line 1",
  businessName: "Line 2",
  business: "Line 3a",
  foreignPartners: "Line 3b",
  exemptPayeeCode: "Line 4, exempt payee code",
  fatcaCode: "Line 4, FATCA code",
  address: "Line 5",
  cityStateZip: "Line 6",
  numberKind: "Part I",
  crossOutItem2: "Part II, item 2",
};

/** A copy of the answers: a later change to `input` doesn't reach it. */
export function checkAnswers(input: W9Answers): W9Answers {
  const { data, error } = answersSchema.safeParse(input);
  if (!data) {
    const issue = error.issues[0];
    const box = BOX_NAMES[issue?.path[0] as keyof W9Answers] ?? "The answers";
    // Zod's own messages can repeat what it was given.
    const why = issue?.code === "custom" ? issue.message : "not a valid answer";
    throw new W9Error(`${box}: ${why}`);
  }
  // The kinds that the form names on line 3b.
  const { business } = data;
  const has3b =
    business.kind === "partnership" ||
    business.kind === "trustOrEstate" ||
    (business.kind === "llc" && business.code === "P");
  if (data.foreignPartners && !has3b) {
    throw new W9Error(`${BOX_NAMES.foreignPartners}: not for this line 3a`);
  }
  return data;
}

// Positions are in points from the bottom left corner of page 1.
type Box = { x: number; y: number; width: number };
const TEXT_BOXES = {
  name: { x: 58.6, y: 659.97, width: 517.4 },
  businessName: { x: 58.6, y: 635.97, width: 517.4 },
  exemptPayeeCode: { x: 543.6, y: 587.97, width: 32.4 },
  fatcaCode: { x: 500.6, y: 551.97, width: 75.4 },
  address: { x: 58.6, y: 491.97, width: 329.45 },
  cityStateZip: { x: 58.6, y: 467.97, width: 329.45 },
} satisfies Partial<Record<keyof W9Answers, Box>>;
const LLC_CODE_BOX = { x: 417.6, y: 588.97, width: 28.8 };
const OTHER_TEXT_BOX = { x: 162.4, y: 551.97, width: 284 };

const CHECK_BOXES: Record<W9Answers["business"]["kind"], [number, number]> = {
  individual: [73, 603.72],
  cCorporation: [180, 603.72],
  sCorporation: [252, 603.72],
  partnership: [324, 603.72],
  trustOrEstate: [388.8, 603.72],
  llc: [73, 590.47],
  other: [73, 553.97],
};
const FOREIGN_PARTNERS_BOX = [440.6, 520.97] as const;

// Left end, right end and height of the line through each line of item 2.
const ITEM_2 = [
  [36, 560.6, 305.5],
  [45, 572.4, 295.9],
  [45, 206.6, 286.3],
] as const;

// Each group of digits starts at its x. The hyphens are printed on the form.
const NUMBER_BOXES = {
  ssn: { y: 395.97, groups: [417.6, 475.2, 518.4] },
  ein: { y: 347.97, groups: [417.6, 460.8] },
};
const DIGIT_WIDTH = 14.4;

const SIZE = 9;
const DIGIT_SIZE = 12;

export function embedFont(pdf: PDFDocument): Promise<PDFFont> {
  pdf.registerFontkit(fontkit);
  return pdf.embedFont(NOTO_SANS_BASE64, { subset: true });
}

function drawLine(page: PDFPage, x: number, y: number, dx: number, dy = 0) {
  page.drawLine({ start: { x, y }, end: { x: x + dx, y: y + dy } });
}

function check(page: PDFPage, [x, y]: readonly [number, number]) {
  drawLine(page, x + 1.5, y + 1.5, 5, 5);
  drawLine(page, x + 1.5, y + 6.5, 5, -5);
}

/** The filled forms that don't have their number yet, and its kind. */
const withoutNumber = new WeakMap<PDFDocument, W9Answers["numberKind"]>();

/** Forms whose number is being drawn, or was only half drawn. */
const drawing = new WeakSet<PDFDocument>();

/**
 * The form with every answer but the tax number, on the same 6 pages. `blank`
 * is the content of `fw9.pdf`; any other file is refused. The answers are part
 * of the page: there are no fields left to edit.
 */
export async function fillW9(
  blank: Uint8Array<ArrayBuffer>,
  input: W9Answers,
): Promise<PDFDocument> {
  const digest = await crypto.subtle.digest("SHA-256", blank);
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (sha256 !== W9_SHA256) {
    throw new W9Error("This is not the official form.");
  }
  const answers = checkAnswers(input);

  // Copying only the pages leaves the XFA layer, the scripts and the
  // usage-rights seal behind. The form's fields hang on page 1.
  const official = await PDFDocument.load(blank, { updateMetadata: false });
  official.getPage(0).node.delete(PDFName.of("Annots"));
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setLanguage("en-US");
  for (const page of await pdf.copyPages(official, official.getPageIndices())) {
    pdf.addPage(page);
  }

  const page = pdf.getPage(0);
  const font = await embedFont(pdf);
  const write = (box: string, text: string, { x, y, width }: Box) => {
    // The same letters with their accents: the font has no loose ones.
    const line = text.normalize("NFC");
    if (font.widthOfTextAtSize(line, SIZE) > width - 4) {
      throw new W9Error(`${box}: too long`);
    }
    page.drawText(line, { x: x + 2, y: y + 3, size: SIZE, font });
  };

  for (const key of Object.keys(TEXT_BOXES) as (keyof typeof TEXT_BOXES)[]) {
    const text = answers[key];
    if (text !== undefined) write(BOX_NAMES[key], text, TEXT_BOXES[key]);
  }
  const { business } = answers;
  check(page, CHECK_BOXES[business.kind]);
  if (business.kind === "llc") {
    write(BOX_NAMES.business, business.code, LLC_CODE_BOX);
  }
  if (business.kind === "other") {
    write(BOX_NAMES.business, business.text, OTHER_TEXT_BOX);
  }
  if (answers.foreignPartners) check(page, FOREIGN_PARTNERS_BOX);
  if (answers.crossOutItem2) {
    for (const [left, right, y] of ITEM_2)
      drawLine(page, left, y, right - left);
  }
  withoutNumber.set(pdf, answers.numberKind);
  return pdf;
}

/**
 * Writes the tax number on a form from `fillW9`, once, in the boxes for its
 * kind. Nine digits, with or without the hyphens that the form prints.
 */
export async function drawTaxNumber(
  pdf: PDFDocument,
  number: string,
): Promise<void> {
  const kind = withoutNumber.get(pdf);
  if (!kind) throw new W9Error("Part I: this form can't take a number");
  // An ITIN starts with 9, so 9 is fine.
  const groups =
    kind === "ein"
      ? /^(\d{2})-?(\d{7})$/.exec(number)
      : /^(?!000|666)(\d{3})-?(?!00)(\d{2})-?(?!0000)(\d{4})$/.exec(number);
  if (!groups) throw new W9Error("Part I: not a valid number");
  withoutNumber.delete(pdf);
  drawing.add(pdf);

  const font = await embedFont(pdf);
  const page = pdf.getPage(0);
  const digitWidth = font.widthOfTextAtSize("0", DIGIT_SIZE);
  const { y, groups: starts } = NUMBER_BOXES[kind];
  for (const [i, start] of starts.entries()) {
    for (const [n, digit] of [...(groups[i + 1] ?? "")].entries()) {
      page.drawText(digit, {
        x: start + n * DIGIT_WIDTH + (DIGIT_WIDTH - digitWidth) / 2,
        y: y + 7.5,
        size: DIGIT_SIZE,
        font,
      });
    }
  }
  drawing.delete(pdf);
}

/**
 * The finished file. The same answers give the same bytes. A saved form can't
 * take a number any more: fill in a new one for a copy that has it.
 */
export async function saveW9(pdf: PDFDocument): Promise<Uint8Array> {
  if (drawing.has(pdf)) {
    throw new W9Error("Part I: the number isn't on the form yet");
  }
  // pdf-lib keeps a page as it was at its first save: a number drawn after
  // that would be missing without an error.
  withoutNumber.delete(pdf);
  const bytes = await pdf.save();
  if (bytes.length > MAX_W9_BYTES) {
    throw new W9Error("The finished form is too large.");
  }
  return bytes;
}

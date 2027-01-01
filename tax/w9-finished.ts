/**
 * The finished W-9 files: the unsigned one to look at, and the two signed
 * copies. They are only made here, not stored or sent.
 */
import { ConvexError } from "convex/values";
import {
  degrees,
  PageSizes,
  type PDFDocument,
  type PDFFont,
  rgb,
} from "pdf-lib";
import { requireTypedName } from "../convex/lib/typedName";
import { LEGAL_NAME } from "../src/lib/business";
import { isPageTime, timeText } from "../src/lib/signed-pdf/page-texts";
import { wrap } from "../src/lib/signed-pdf/signature-page";
import {
  BOX_NAMES,
  checkAnswers,
  drawTaxNumber,
  embedFont,
  fillW9,
  saveW9,
  type W9Answers,
  W9Error,
  whyNotOneLine,
} from "./w9-form";

type W9Input = {
  /** The content of `fw9.pdf`. */
  blank: Uint8Array<ArrayBuffer>;
  answers: W9Answers;
  taxNumber: string;
  /** Prints TEST on every page. Only production leaves it out. */
  test: boolean;
};
type W9Signature = {
  typedName: string;
  /** The server's time, in milliseconds. */
  signedAt: number;
};

// Part II as the form prints it, then the line above the name field.
const CERTIFICATION = [
  "Under penalties of perjury, I certify that:",
  "1. The number shown on this form is my correct taxpayer identification number (or I am waiting for a number to be issued to me); and",
  "2. I am not subject to backup withholding because (a) I am exempt from backup withholding, or (b) I have not been notified by the Internal Revenue Service (IRS) that I am subject to backup withholding as a result of a failure to report all interest or dividends, or (c) the IRS has notified me that I am no longer subject to backup withholding; and",
  "3. I am a U.S. citizen or other U.S. person (defined below); and",
  "4. The FATCA code(s) entered on this form (if any) indicating that I am exempt from FATCA reporting is correct.",
];
const SIGNING =
  'By typing your name and pressing "Sign and send my W-9", you sign this form and make the certification above under penalties of perjury.';
const FULL_NOTE =
  "To the best of our knowledge, this electronic Form W-9 was submitted by the payee named on it.";
const HIDDEN_NOTE = `Number hidden. The signed original is kept by ${LEGAL_NAME}`;

// Positions are in points from the bottom left corner. The name and the time
// stand beside the two printed lines "Signature of" and "U.S. person".
const NAME_LINE = { x: 122, y: 204.5, size: 9 };
const TIME_LINE = { x: 122, y: 196.2, size: 6.5 };
const DATE_BOX = { x: 406, y: 196.2, size: 9 };
const SIGNATURE_WIDTH = 260;

const [PAGE_WIDTH, PAGE_HEIGHT] = PageSizes.Letter;
const MARGIN = 50;
const SIZE = 10;
const LEADING = 14;
const TEST_SIZE = 240;

/** Copies first: nothing a caller changes later can make two files differ. */
function copyInput({ blank, answers, taxNumber, test }: W9Input): W9Input {
  return {
    blank: blank.slice(),
    answers: checkAnswers(answers),
    taxNumber,
    test,
  };
}

/** The rules for every signature here, then those of a box on this form. */
function checkTypedName(typedName: string): string {
  try {
    requireTypedName(typedName);
  } catch (error) {
    if (!(error instanceof ConvexError)) throw error;
    throw new W9Error(`Typed name: ${error.data}`);
  }
  const why = whyNotOneLine(typedName);
  if (why) throw new W9Error(`Typed name: ${why}`);
  return typedName.normalize("NFC");
}

// The font also has small raised and lowered digits. NFKC makes them plain.
const digitsOf = (text: string) => text.normalize("NFKC").replace(/\D/g, "");

/** Whatever stands between its digits, the number is only in its own boxes. */
function refuseNumberIn(taxNumber: string, box: string, text: unknown) {
  if (typeof text !== "string") return;
  if (digitsOf(text).includes(digitsOf(taxNumber))) {
    throw new W9Error(`${box}: contains the tax number`);
  }
}

async function fillWithNumber({ blank, answers, taxNumber }: W9Input) {
  const pdf = await fillW9(blank, answers);
  await drawTaxNumber(pdf, taxNumber);
  for (const key of Object.keys(BOX_NAMES) as (keyof W9Answers)[]) {
    refuseNumberIn(taxNumber, BOX_NAMES[key], answers[key]);
  }
  const { business } = answers;
  if (business.kind === "other") {
    refuseNumberIn(taxNumber, BOX_NAMES.business, business.text);
  }
  return pdf;
}

/** The signature line on page 1, and one last page. */
function sign(
  pdf: PDFDocument,
  font: PDFFont,
  { crossOutItem2 }: W9Answers,
  { name, time, note }: { name: string; time: string; note: string },
) {
  if (font.widthOfTextAtSize(name, NAME_LINE.size) > SIGNATURE_WIDTH) {
    throw new W9Error("Typed name: too long");
  }
  const form = pdf.getPage(0);
  form.drawText(name, { ...NAME_LINE, font });
  form.drawText(`Electronically signed, ${time}`, { ...TIME_LINE, font });
  const [day, year] = time.split(", ");
  form.drawText(`${day}, ${year}`, { ...DATE_BOX, font });

  const page = pdf.addPage(PageSizes.Letter);
  let y = PAGE_HEIGHT - MARGIN - 10;
  page.drawText("Electronic signature", { x: MARGIN, y, size: 16, font });
  y -= 2 * LEADING;
  const write = (text: string, crossedOut = false) => {
    for (const line of wrap(text, font, PAGE_WIDTH - 2 * MARGIN, SIZE)) {
      page.drawText(line, { x: MARGIN, y, size: SIZE, font });
      if (crossedOut) {
        const end = MARGIN + font.widthOfTextAtSize(line.trimEnd(), SIZE);
        const at = y + 3.5;
        page.drawLine({ start: { x: MARGIN, y: at }, end: { x: end, y: at } });
      }
      y -= LEADING;
    }
    y -= LEADING / 2;
  };
  for (const [item, text] of CERTIFICATION.entries()) {
    write(text, item === 2 && crossOutItem2);
  }
  write(SIGNING);
  write(`Typed name: ${name}`);
  write(`Electronically signed: ${time}`);
  write(note);
}

function printTest(pdf: PDFDocument, font: PDFFont) {
  const width = font.widthOfTextAtSize("TEST", TEST_SIZE);
  for (const page of pdf.getPages()) {
    // Halfway along the text, and halfway up its capitals.
    const [along, up] = [width / 2, TEST_SIZE * 0.36];
    page.drawText("TEST", {
      x: page.getWidth() / 2 - (along - up) * Math.SQRT1_2,
      y: page.getHeight() / 2 - (along + up) * Math.SQRT1_2,
      size: TEST_SIZE,
      font,
      rotate: degrees(45),
      color: rgb(0.8, 0, 0),
      opacity: 0.2,
    });
  }
}

/** The filled-in form with its number and an empty signature line. */
export async function makeUnsignedW9(input: W9Input): Promise<Uint8Array> {
  const form = copyInput(input);
  const pdf = await fillWithNumber(form);
  if (form.test) printTest(pdf, await embedFont(pdf));
  return saveW9(pdf);
}

/**
 * Both signed copies. `hidden` starts from the blank form again and never gets
 * the number.
 */
export async function makeSignedW9(
  input: W9Input & W9Signature,
): Promise<{ full: Uint8Array; hidden: Uint8Array }> {
  const { typedName, signedAt } = input;
  const form = copyInput(input);
  const name = checkTypedName(typedName);
  if (!isPageTime(signedAt)) {
    throw new W9Error("Signing time: not a valid time");
  }
  // The second line is the Central time.
  const [, time = ""] = timeText(signedAt).split("\n");

  const withNumber = await fillWithNumber(form);
  refuseNumberIn(form.taxNumber, "Typed name", name);
  const withoutNumber = await fillW9(form.blank, form.answers);

  const finish = async (pdf: PDFDocument, note: string) => {
    const font = await embedFont(pdf);
    sign(pdf, font, form.answers, { name, time, note });
    if (form.test) printTest(pdf, font);
    return saveW9(pdf);
  };
  return {
    full: await finish(withNumber, FULL_NOTE),
    hidden: await finish(withoutNumber, HIDDEN_NOTE),
  };
}

import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFObject,
  type PDFPage,
  PDFRawStream,
  PDFStream,
  StandardFonts,
} from "pdf-lib";
import { SignedPdfError } from "./signature-page";

/** What the band says. */
export const SAMPLE_TEXT = "SAMPLE. Nobody signed this.";

/** On a page as wide as Letter. A wider page gets a bigger band. */
const LETTER_WIDTH = 612;
const TEXT_SIZE = 12;
/** All as a part of the text's size. */
const BAND = 2.375;
const BASELINE = 0.83;
const LINE = 0.0625;

type Point = [x: number, y: number];
type Sides = [left: number, low: number, right: number, top: number];

/** What a reader shows of the page, before it is turned. */
function shownBox(page: PDFPage): Sides {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  return [
    Math.max(media.x, crop.x),
    Math.max(media.y, crop.y),
    Math.min(media.x + media.width, crop.x + crop.width),
    Math.min(media.y + media.height, crop.y + crop.height),
  ];
}

/** Where a reader sees the page's top: its left end, the way to the right, the
 * way up and how long it is. */
function topOf([left, low, right, top]: Sides, angle: number) {
  const wide = right - left;
  const high = top - low;
  const turns: Record<
    number,
    { start: Point; along: Point; up: Point; width: number }
  > = {
    0: { start: [left, top], along: [1, 0], up: [0, 1], width: wide },
    90: { start: [left, low], along: [0, 1], up: [-1, 0], width: high },
    180: { start: [right, low], along: [-1, 0], up: [0, -1], width: wide },
    270: { start: [right, top], along: [0, -1], up: [1, 0], width: high },
  };
  const found = turns[((angle % 360) + 360) % 360];
  if (!found) throw new SignedPdfError("A page is turned in an unknown way");
  return found;
}

/** Never as 1e-7: a PDF has no such numbers. */
const plain = (...numbers: number[]) =>
  numbers.map((number) => Number(number.toFixed(5))).join(" ");

const codeOf = (stream: unknown) => {
  if (!(stream instanceof PDFRawStream))
    throw new SignedPdfError("A page has a part that can't be read");
  return new TextDecoder("latin1").decode(decodePDFRawStream(stream).decode());
};

/** A comment, the start or end of a list, a text in <>, a name, a word, or anything else. */
const PIECE =
  /%[^\r\n]*|<<|>>|<[\da-f\0\t\n\f\r ]*>|\/?[^\0\t\n\f\r ()<>[\]{}/%]+|[\s\S]/giy;
/** Readers don't agree on these: a sign that starts or ends nothing, and a word with
 * one of the counted ones inside. Some take 0Q apart and run the Q. */
const UNCLEAR = /^(?:[<>{}]$|(?![/%<]|(?:q|Q|BI|ID)$).*(?:q|Q|BI|ID))/;
const IN_TEXT = /\\[\s\S]|[()]/g;
const PICTURE_END = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g;
/** Everything that some reader could take for the end of a picture. */
const MAYBE_PICTURE_END = /EI(?=[\0\t\n\f\r ()<>[\]{}/%]|$)/g;

/** The first match from this place on, and where it ends. */
function find(what: RegExp, code: string, from: number) {
  what.lastIndex = from;
  const found = what.exec(code)?.[0];
  return { found, end: what.lastIndex };
}

/** Whether this code never closes, with Q, more than it opened itself, with q.
 * Only the real ones count: not a Q in a text, a name or a picture. Code that
 * readers could follow in different ways isn't taken. */
function keepsToItself(code: string): boolean {
  let open = 0;
  let texts = 0;
  let pictures = 0;
  const lists: string[] = []; // What ends each open list. Nothing runs in one.
  let inPicture = false; // From BI on. What is drawn starts after ID.
  for (let at = 0; at < code.length; ) {
    const { found, end } = find(texts > 0 ? IN_TEXT : PIECE, code, at);
    if (!found) return false; // A text that never ends.
    at = end;
    if (found === "(") texts += 1;
    if (found === ")" && texts > 0) texts -= 1;
    if (texts > 0) continue;
    if (UNCLEAR.test(found)) return false;
    if (found === "[") lists.push("]");
    if (found === "<<") lists.push(">>");
    if (/^(?:]|>>)$/.test(found) && lists.pop() !== found) return false;
    if (lists.length > 0 && /^(?:q|Q|BI|ID)$/.test(found)) return false;
    if (inPicture && /^(?:q|Q|BI)$/.test(found)) return false;
    if (found === "q") open += 1;
    if (found === "Q") open -= 1;
    if (open < 0) return false;
    if (found === "BI") inPicture = true;
    if (found === "ID") {
      const picture = find(PICTURE_END, code, at);
      if (!inPicture || !picture.found) return false;
      at = picture.end;
      inPicture = false;
      pictures += 1;
    }
  }
  if (texts > 0 || lists.length > 0 || inPicture) return false;
  return pictures === 0 || code.match(MAYBE_PICTURE_END)?.length === pictures;
}

/** The letters that are small drawings, of every font in this part. */
function drawnLetters(part: PDFObject): PDFObject[] {
  if (part instanceof PDFStream) return drawnLetters(part.dict);
  if (part instanceof PDFArray) return part.asArray().flatMap(drawnLetters);
  if (!(part instanceof PDFDict)) return [];
  const letters = part.lookup(PDFName.of("CharProcs"));
  const own = letters instanceof PDFDict ? letters.values() : [];
  return [...own, ...part.values().flatMap(drawnLetters)];
}

/**
 * The same PDF with a band above every page that says it is a sample. Each page
 * gets taller at the top that a reader sees, so the band covers nothing, and what
 * was cut off stays cut off. The same input always gives the same bytes. Throws a
 * SignedPdfError when a page or a part of one closes more than it opened, because
 * its drawing could then cover the band. Only for the sample: a signed copy never
 * goes through here.
 */
export async function addSampleBand(
  bytes: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.load(bytes, {
    throwOnInvalidObject: true,
    updateMetadata: false,
  });
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const letters = font.encodeText(SAMPLE_TEXT).toString();
  const widthOfOne = font.widthOfTextAtSize(SAMPLE_TEXT, 1);
  const check = (code: string) => {
    if (!keepsToItself(code)) {
      throw new SignedPdfError("A page closes more than it opened");
    }
  };
  for (const [, part] of context.enumerateIndirectObjects()) {
    for (const letter of drawnLetters(part)) {
      check(codeOf(context.lookup(letter)));
    }
    if (!(part instanceof PDFStream)) continue;
    const isForm = part.dict.get(PDFName.of("Subtype")) === PDFName.of("Form");
    if (isForm || part.dict.has(PDFName.of("PatternType"))) check(codeOf(part));
  }

  for (const page of pdf.getPages()) {
    const box = shownBox(page);
    const [left, low, right, top] = box;
    const { start, along, up, width } = topOf(box, page.getRotation().angle);
    const size = Math.min(
      TEXT_SIZE * Math.max(1, width / LETTER_WIDTH),
      (0.9 * width) / widthOfOne, // It has to fit on a narrow page too.
    );
    const height = BAND * size;

    // Other pages can share these lists, so this page gets its own.
    const { node } = page;
    const resources = node.Resources()?.clone() ?? context.obj({});
    const fonts =
      resources.lookupMaybe(PDFName.of("Font"), PDFDict)?.clone() ??
      context.obj({});
    const name = fonts.uniqueKey("SampleBand");
    fonts.set(name, font.ref);
    resources.set(PDFName.of("Font"), fonts);
    node.set(PDFName.of("Resources"), resources);

    // The band comes first, and what the page draws stays inside its old box.
    const before = [
      "q",
      `${plain(...along, ...up, ...start)} cm`,
      `0 g 0 0 ${plain(width, LINE * size)} re f`,
      `BT ${name} ${plain(size)} Tf ${plain((width - widthOfOne * size) / 2, BASELINE * size)} Td ${letters} Tj ET`,
      "Q",
      `q ${plain(left, low, right - left, top - low)} re W n`,
      "",
    ].join("\n");
    const add = (code: string) => context.register(context.flateStream(code));
    const contents = node.Contents();
    const own = node.get(PDFName.of("Contents"));
    const parts = contents instanceof PDFArray ? contents.asArray() : [];
    if (contents instanceof PDFStream && own) parts.push(own);
    check(parts.map((part) => codeOf(context.lookup(part))).join("\n"));
    node.set(
      PDFName.of("Contents"),
      context.obj([add(before), ...parts, add("\nQ\n")]),
    );

    const [upX, upY] = up;
    const x = left + Math.min(0, upX * height);
    const y = low + Math.min(0, upY * height);
    const wide = right - left + Math.abs(upX * height);
    const high = top - low + Math.abs(upY * height);
    page.setMediaBox(x, y, wide, high);
    page.setCropBox(x, y, wide, high);
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

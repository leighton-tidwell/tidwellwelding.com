import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFObject,
  type PDFPage,
  PDFRawStream,
  PDFRef,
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

const FILTER = PDFName.of("Filter");
const PLAIN_PACKING = PDFName.of("FlateDecode");
const RESOURCES = PDFName.of("Resources");
const FORM = PDFName.of("Form");
/** What a paper can put in place of plain black, for example. */
const DEFAULT_COLORS = ["DefaultGray", "DefaultRGB", "DefaultCMYK"];
const GROUP = PDFName.of("Group");
const COLORS = PDFName.of("CS");
const PLAIN_COLORS = ["DeviceGray", "DeviceRGB", "DeviceCMYK"].map((name) =>
  PDFName.of(name),
);

/** What a part of a page says, one letter for each byte. Only a part that every
 * reader unpacks in the same way is taken. */
function codeOf(part: PDFRawStream): string {
  const { dict } = part;
  const filter = dict.lookup(FILTER);
  const isAlone = filter instanceof PDFArray && filter.size() === 1;
  const packing = isAlone ? filter.lookup(0) : filter;
  const keys = dict.keys(); // `has` doesn't see a key that is null.
  if (
    keys.includes(PDFName.of("DecodeParms")) ||
    (keys.includes(FILTER) && packing !== PLAIN_PACKING)
  ) {
    throw new SignedPdfError("A page has a part that is packed in another way");
  }
  return Buffer.from(decodePDFRawStream(part).decode()).toString("latin1");
}

/** A comment, the start or end of a list, a text in <>, a name, a word, or anything else. */
const PIECE =
  /%[^\r\n]*|<<|>>|<[\da-f\0\t\n\f\r ]*>|\/?[^\0\t\n\f\r ()<>[\]{}/%]+|[\s\S]/giy;
/** Readers don't agree on these: a sign that starts or ends nothing, a picture inside
 * the code (BI, ID), a word with one of these or a q or Q inside, a name with a # that
 * lacks its two digits, and two bytes that some take for a blank. */
/** What a file has when it has layers or form fields. */
const LAYERS_AND_FIELDS = ["OCProperties", "AcroForm"].map((name) =>
  PDFName.of(name),
);
/** The most lists that code can have open at the same time. */
const DEEPEST = 32;
const UNCLEAR =
  /^(?:[<>{}]$|(?![/%<]|[qQ]$).*(?:q|Q|BI|ID)|\/.*#(?![\da-fA-F]{2})|[^%].*[\x80\xff]|[\x80\xff])/;
const IN_TEXT = /\\[\s\S]|[()]/g;
const NOTHING = /^[\0\t\n\f\r %]/;

/** Whether this code never closes, with Q, more than it opened itself, with q.
 * Only the real ones count: not a Q in a text, a name or a comment. Code with an
 * unclear piece, with a text or list that isn't closed right, or with too many lists
 * inside each other, isn't taken. In a list between << and >>, each name needs its
 * value. */
function keepsToItself(code: string): boolean {
  let open = 0;
  let texts = 0;
  // What ends each open list, and whether a name in it waits. Nothing runs in one.
  const lists: { end: "]" | ">>"; waits?: boolean }[] = [];
  for (let at = 0; at < code.length; ) {
    const what = texts > 0 ? IN_TEXT : PIECE;
    what.lastIndex = at;
    const found = what.exec(code)?.[0];
    if (!found) return false; // A text that never ends.
    at = what.lastIndex;
    if (found === "(") texts += 1;
    if (found === ")") texts -= 1;
    if (texts < 0) return false;
    if (texts > 0) continue;
    if (UNCLEAR.test(found)) return false;
    if (NOTHING.test(found)) continue;
    if (found === "[" || found === "<<") {
      lists.push({ end: found === "[" ? "]" : ">>" });
      if (lists.length > DEEPEST) return false;
      continue;
    }
    if (found === "]" || found === ">>") {
      const closed = lists.pop();
      if (closed?.end !== found || closed.waits) return false;
    }
    // A whole text or list counts as one here.
    const list = lists.at(-1);
    if (list && /^[qQ]$/.test(found)) return false;
    if (list?.end === ">>") {
      if (!list.waits && !found.startsWith("/")) return false;
      list.waits = !list.waits;
    }
    if (found === "q") open += 1;
    if (found === "Q") open -= 1;
    if (open < 0) return false;
  }
  return texts === 0 && lists.length === 0;
}

/** Whether this page mixes its colors as plain gray, RGB or CMYK, or doesn't say how.
 * The band is mixed with the page, so nothing else is taken, also not an entry that
 * points to nothing. */
function mixesPlainly({ node }: PDFPage): boolean {
  if (!node.has(GROUP)) return true;
  const group = node.lookup(GROUP);
  if (!(group instanceof PDFDict)) return false;
  const colors = group.lookup(COLORS);
  return !group.has(COLORS) || PLAIN_COLORS.some((plain) => plain === colors);
}

/** Whether the page has nothing on top of it but links as the cleaning writes them:
 * without a frame or a drawing. */
function hasOnlyLinks({ node }: PDFPage): boolean {
  const key = PDFName.of("Annots");
  if (!node.has(key)) return true;
  const all = node.lookup(key);
  if (!(all instanceof PDFArray)) return false;
  return all.asArray().every((_, at) => {
    const one = all.lookup(at);
    return (
      one instanceof PDFDict &&
      one.lookup(PDFName.of("Subtype")) === PDFName.of("Link") &&
      String(one.lookup(PDFName.of("Border"))) === "[ 0 0 0 ]" &&
      !["AP", "BS"].some((name) => one.get(PDFName.of(name), true))
    );
  });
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
 * SignedPdfError when a page or a part of one closes more than it opened, has
 * an unclear piece, or is packed in any way but the plain one, when a page mixes its
 * colors in any way but plain gray, RGB or CMYK, and when the file has layers, form
 * fields or notes. What was checked is packed again, so that a reader gets exactly
 * that, and each page draws it as one closed block with the page's own fonts, colors
 * and pictures. The band uses none of those. Only for the sample: a signed copy never
 * goes through here.
 */
export async function addSampleBand(
  bytes: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.load(bytes, {
    throwOnInvalidObject: true,
    updateMetadata: false,
  });
  const { catalog, context } = pdf;
  if (
    LAYERS_AND_FIELDS.some((key) => catalog.get(key, true)) ||
    !pdf.getPages().every(hasOnlyLinks)
  ) {
    throw new SignedPdfError(
      "A file with layers, form fields or notes isn't taken",
    );
  }
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const letters = font.encodeText(SAMPLE_TEXT).toString();
  const widthOfOne = font.widthOfTextAtSize(SAMPLE_TEXT, 1);
  const check = (code: string) => {
    if (!keepsToItself(code)) {
      throw new SignedPdfError("A page closes more than it opened");
    }
  };
  const codes = new Map<PDFObject, string>();
  /** What this part says. The same words, packed again, take its place. */
  const repack = (ref: PDFObject): string => {
    const known = codes.get(ref);
    if (known !== undefined) return known;
    const part = context.lookup(ref);
    if (!(ref instanceof PDFRef && part instanceof PDFRawStream)) {
      throw new SignedPdfError("A page has a part that can't be read");
    }
    const code = codeOf(part);
    // Each letter becomes the one byte that it stands for.
    const packed = context.flateStream(code).getContents();
    const dict = part.dict.clone(context);
    dict.set(FILTER, PLAIN_PACKING);
    context.assign(ref, PDFRawStream.of(dict, packed));
    codes.set(ref, code);
    return code;
  };
  for (const [ref, part] of context.enumerateIndirectObjects()) {
    for (const letter of drawnLetters(part)) check(repack(letter));
    if (!(part instanceof PDFStream)) continue;
    const isForm = part.dict.get(PDFName.of("Subtype")) === FORM;
    if (isForm || part.dict.has(PDFName.of("PatternType"))) check(repack(ref));
  }

  const added = new Map<string, PDFRef>();
  /** A part with this code. Pages with the same code, box and lists share it. */
  const add = (code: string, dict: Record<string, PDFObject> = {}) => {
    const lists = Object.entries(dict).map(([key, value]) => `${key} ${value}`);
    const key = [...lists, code].join("\n");
    const ref =
      added.get(key) ?? context.register(context.flateStream(code, dict));
    added.set(key, ref);
    return ref;
  };
  for (const page of pdf.getPages()) {
    if (!mixesPlainly(page)) {
      throw new SignedPdfError(
        "A page mixes its colors in another way. Export the PDF again in plain RGB",
      );
    }
    const box = shownBox(page);
    const [left, low, right, top] = box;
    const { start, along, up, width } = topOf(box, page.getRotation().angle);
    const size = Math.min(
      TEXT_SIZE * Math.max(1, width / LETTER_WIDTH),
      (0.9 * width) / widthOfOne, // It has to fit on a narrow page too.
    );
    const height = BAND * size;

    const { node } = page;
    const contents = node.Contents();
    const own = node.get(PDFName.of("Contents"));
    const parts = contents instanceof PDFArray ? contents.asArray() : [];
    if (contents instanceof PDFStream && own) parts.push(own);
    // One part, so that the page draws exactly what `check` was given.
    const code = parts.map((part) => `${repack(part)}\n`).join("");
    check(code);

    // It draws nothing outside its box, which is the page's old one.
    const paper = node.Resources() && node.getInheritableAttribute(RESOURCES);
    const block = {
      Type: PDFName.of("XObject"),
      Subtype: FORM,
      BBox: context.obj(box.map((side) => Number(plain(side)))),
      Resources: paper ?? context.obj({}),
    };

    // The page keeps the paper's lists too: Chrome looks there for a list that a part
    // inside the block lacks, and macOS before it mixes see-through colors. Other pages
    // can share these lists, so this page gets its own.
    const lists = node.Resources()?.clone() ?? context.obj({});
    const listOf = (name: string) => {
      const key = PDFName.of(name);
      const list = lists.lookupMaybe(key, PDFDict)?.clone() ?? context.obj({});
      lists.set(key, list);
      return list;
    };
    const fonts = listOf("Font");
    const bandFont = fonts.uniqueKey("SampleBand");
    fonts.set(bandFont, font.ref);
    // The band keeps its own colors. In Chrome a part with lists of its own, but none
    // for colors, doesn't get the paper's default ones either.
    const colors = listOf("ColorSpace");
    for (const name of DEFAULT_COLORS) colors.delete(PDFName.of(name));
    const forms = listOf("XObject");
    const blockName = forms.uniqueKey("SamplePage");
    if (code) forms.set(blockName, add(code, block));
    node.set(RESOURCES, lists);

    // The band comes first. Then the page's own drawing, as one closed block.
    const drawing = [
      "q",
      `${plain(...along, ...up, ...start)} cm`,
      `0 g 0 0 ${plain(width, LINE * size)} re f`,
      `BT ${bandFont} ${plain(size)} Tf ${plain((width - widthOfOne * size) / 2, BASELINE * size)} Td ${letters} Tj ET`,
      "Q",
      ...(code ? [`${blockName} Do`] : []),
      "",
    ].join("\n");
    node.set(PDFName.of("Contents"), add(drawing));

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

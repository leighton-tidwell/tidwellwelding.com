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
const SUBTYPE = PDFName.of("Subtype");
const FORM = PDFName.of("Form");
const IMAGE = PDFName.of("Image");
const PATTERN = PDFName.of("PatternType");
const LETTERS = PDFName.of("CharProcs");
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
/** What a file has when it has layers or form fields. */
const LAYERS_AND_FIELDS = ["OCProperties", "AcroForm"].map((name) =>
  PDFName.of(name),
);
/** The most lists that code can have open at the same time. */
const DEEPEST = 32;
/** The most `q` that one part can have open at the same time. */
const MOST_OPEN = 28;
/** The most parts that can be inside each other, below the page. */
const MOST_LEVELS = 20;
const TOO_DEEP = "A page has parts that are nested too deep";
/** The most that `levelCheck` looks at in one file: letters of names, entries, parts. */
const MOST_STEPS = 200_000;
const TOO_MANY = "A file uses too many names and parts";
/** What isn't clear: a sign that starts or ends nothing, a picture inside the code
 * (BI, ID), a word with one of these or a q or Q inside, a name with a # that lacks its
 * two digits or has 00, a name of more than 255 bytes with its slash, and the bytes 128
 * and 255. */
const UNCLEAR =
  /^(?:[<>{}]$|(?![/%<]|[qQ]$).*(?:q|Q|BI|ID)|\/.*#(?:00|(?![\da-fA-F]{2}))|\/.{255}|[^%].*[\x80\xff]|[\x80\xff])/;
const IN_TEXT = /\\[\s\S]|[()]/g;
const NOTHING = /^[\0\t\n\f\r %]/;

/** Whether this code closes, with Q, exactly what it opened itself, with q.
 * Only the real ones count: not one in a text, a name or a comment. Code with an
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
    if (open > MOST_OPEN) throw new SignedPdfError(TOO_DEEP);
  }
  return open === 0 && texts === 0 && lists.length === 0;
}

/** Whether this page mixes its colors as plain gray, RGB or CMYK, or doesn't say how.
 * An entry that points to nothing isn't taken. */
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

/** Every dictionary that has this key, in this part and in the lists inside it. */
function having(key: PDFName, part?: PDFObject): PDFDict[] {
  if (part instanceof PDFStream) return having(key, part.dict);
  if (part instanceof PDFArray) {
    return part.asArray().flatMap((one) => having(key, one));
  }
  if (!(part instanceof PDFDict)) return [];
  const inside = part.values().flatMap((one) => having(key, one));
  return part.has(key) ? [part, ...inside] : inside;
}

/** The dictionary under this key. A paper can use the same word for something else. */
function dictIn(dict: PDFDict | undefined, key: PDFName): PDFDict | undefined {
  const found = dict?.lookup(key);
  return found instanceof PDFDict ? found : undefined;
}

/** A font's letters, when they are small drawings. */
const lettersOf = (font: PDFDict) => dictIn(font, LETTERS)?.values() ?? [];

const FORMS = PDFName.of("XObject");
const PATTERNS = PDFName.of("Pattern");
const STATES = PDFName.of("ExtGState");
/** The lists that code takes other parts from, by name. */
const LISTS = [FORMS, PATTERNS, STATES];
const LIST_FOR: Record<string, PDFName[]> = {
  Do: [FORMS],
  gs: [STATES],
  scn: [PATTERNS],
  SCN: [PATTERNS],
  Tf: [], // Text counts for every font.
};
/** The way from an entry that isn't a drawing itself to the one it uses. */
const WAY = [STATES, PDFName.of("SMask"), PDFName.of("G")];
/** A name, and what is done with it if that comes next. */
const NAME =
  /\/[^\0\t\n\f\r ()<>[\]{}/%]*(?:[\0\t\n\f\r ]+(?:Do|gs|scn|SCN|[-+.\d]+[\0\t\n\f\r ]+Tf)(?![^\0\t\n\f\r ()<>[\]{}/%]))?/g;
const BLANKS = /[\0\t\n\f\r ]+/;
const SHOWS_TEXT = /T[jJ]|['"]/;

/**
 * Refuses code with more than MOST_LEVELS parts inside each other: forms, patterns,
 * soft masks and fonts whose letters are small drawings, in any mix. Parts that draw
 * each other in a circle have no end, so they are refused too. It counts what could be
 * drawn, which can be more than what is: a name that a part's own lists don't have can
 * be any part with that name, text can be in any of those fonts, and a pattern or mask
 * can still be in use in the deepest form. A file that needs more than MOST_STEPS for
 * this isn't taken.
 */
function levelCheck(
  { context }: PDFDocument,
  codeOfPart: (ref: PDFObject) => string,
) {
  const parts = context.enumerateIndirectObjects().map(([, part]) => part);
  const fonts = parts.flatMap((part) => having(LETTERS, part));
  const drawingsOf = (entry: PDFObject | undefined, way = WAY): PDFObject[] => {
    const found = context.lookup(entry);
    if (entry && found instanceof PDFStream) {
      const isPicture = found.dict.get(SUBTYPE) === IMAGE;
      return isPicture && !found.dict.has(PATTERN) ? [] : [entry];
    }
    if (!(found instanceof PDFDict)) return [];
    return way.flatMap((key, i) =>
      drawingsOf(found.get(key), way.slice(i + 1)),
    );
  };
  let steps = 0;
  const countSteps = (more: number) => {
    steps += more;
    if (steps > MOST_STEPS) throw new SignedPdfError(TOO_MANY);
  };
  /** The entries of every list in the file, by kind and name. */
  const anywhere = new Map<string, Set<PDFObject>>();
  for (const one of parts.flatMap((part) => having(RESOURCES, part))) {
    for (const kind of LISTS) {
      const list = dictIn(dictIn(one, RESOURCES), kind)?.entries() ?? [];
      countSteps(list.length); // Many parts can share one list.
      for (const [name, entry] of list) {
        const same = anywhere.get(`${kind}${name}`) ?? new Set();
        anywhere.set(`${kind}${name}`, same.add(entry));
      }
    }
  }
  const stopAfter = (level: number) => {
    if (level > MOST_LEVELS) throw new SignedPdfError(TOO_DEEP);
  };
  /** How many levels are inside, and which patterns and masks are chosen there. */
  type Inside = { levels: number; chosen: Set<PDFObject> };
  const inCode = (code: string, level: number, lists?: PDFDict): Inside => {
    const drawn = new Set<PDFObject>(SHOWS_TEXT.test(code) ? fonts : []);
    const chosen = new Set<PDFObject>();
    for (const word of new Set(code.match(NAME))) {
      countSteps(word.length); // pdf-lib never forgets a name.
      const [text = "", ...rest] = word.slice(1).split(BLANKS);
      const name = PDFName.of(
        text.replace(/#[\da-f]{2}/gi, (hex) => hex.toUpperCase()),
      );
      for (const kind of LIST_FOR[rest.at(-1) ?? ""] ?? LISTS) {
        const own = dictIn(lists, kind)?.get(name);
        const isThere = own && context.lookup(own);
        const same = isThere ? [own] : anywhere.get(`${kind}${name}`);
        const entries = [...(same ?? [])];
        countSteps(entries.length);
        for (const part of entries.flatMap((one) => drawingsOf(one))) {
          if (kind !== PATTERNS) drawn.add(part);
          if (kind !== FORMS) chosen.add(part);
        }
      }
    }
    let levels = 0;
    for (const part of drawn) {
      const inside = inPart(part, level + 1);
      levels = Math.max(levels, 1 + inside.levels);
      countSteps(1 + inside.chosen.size);
      for (const one of inside.chosen) chosen.add(one);
    }
    return { levels, chosen };
  };
  const known = new Map<PDFObject, Inside>();
  const inPart = (part: PDFObject, level: number): Inside => {
    const before = known.get(part);
    stopAfter(level + (before?.levels ?? 0));
    if (before) return before;
    const found = context.lookup(part);
    const dict = found instanceof PDFStream ? found.dict : (part as PDFDict);
    const codes = found instanceof PDFStream ? [part] : lettersOf(dict);
    const code = codes.map(codeOfPart).join("\n");
    // A letter can have lists of its own. Then a name can be any part with that name.
    const isMixed = codes.some(
      (one) => one !== part && having(RESOURCES, context.lookup(one)).length,
    );
    const lists = isMixed ? undefined : dictIn(dict, RESOURCES);
    const inside = inCode(code, level, lists);
    known.set(part, inside);
    return inside;
  };
  const totals = new Map<PDFObject, number>();
  /** The levels inside, with the chosen parts below the deepest one. */
  const total = ({ levels, chosen }: Inside, level: number): number => {
    let most = 0;
    for (const part of chosen) {
      countSteps(1);
      const at = level + levels + 1;
      const own = totals.get(part) ?? total(inPart(part, at), at);
      stopAfter(at + own);
      totals.set(part, own);
      most = Math.max(most, 1 + own);
    }
    return levels + most;
  };
  return (code: string, lists?: PDFDict) => total(inCode(code, 0, lists), 0);
}

/**
 * The same PDF with a band above every page that says it is a sample. Each page gets
 * taller at the top that a reader sees, so the band covers nothing, and what was cut
 * off stays cut off. The same input always gives the same bytes. Throws a
 * SignedPdfError when a page or a part of one doesn't close exactly what it opened, has
 * an unclear piece, has too much inside each other, uses too many names and parts, or
 * is packed in any way but the plain one, when a page mixes its colors in any way but
 * plain gray, RGB or CMYK, and when the file has layers, form fields or notes. What was
 * checked is packed again, so that a reader gets exactly that, and each page draws it
 * as one closed block with the page's own fonts, colors and pictures. The band uses
 * none of those. Only for the sample: a signed copy never goes through here.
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
      throw new SignedPdfError("A page doesn't close exactly what it opened");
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
    for (const letter of having(LETTERS, part).flatMap(lettersOf)) {
      check(repack(letter));
    }
    if (!(part instanceof PDFStream)) continue;
    const isForm = part.dict.get(SUBTYPE) === FORM;
    if (isForm || part.dict.has(PATTERN)) check(repack(ref));
  }
  const checkLevels = levelCheck(pdf, repack);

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
    checkLevels(code, node.Resources());

    // It draws nothing outside its box, which is the page's old one.
    const paper = node.Resources() && node.getInheritableAttribute(RESOURCES);
    const block = {
      Type: PDFName.of("XObject"),
      Subtype: FORM,
      BBox: context.obj(box.map((side) => Number(plain(side)))),
      Resources: paper ?? context.obj({}),
    };

    // The page keeps the paper's lists too. Other pages can share them, so this page
    // gets its own copy.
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
    // The paper's default colors stay in the block only.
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

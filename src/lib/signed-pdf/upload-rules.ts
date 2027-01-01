import { cleanOriginal } from "./clean-original";
import { TOO_MANY_DRAWINGS } from "./count-drawings";
import { commandsIn, lettersIn } from "./drawing-code";
import { DrawnShapes } from "./drawn-shapes";
import { FitsTogether } from "./fits-together";
import { checkFont, WIDE } from "./font-rules";
import { UPLOAD_LIMITS, type UploadKind } from "./limits";
import {
  type Dict,
  dictOf,
  must,
  PdfReader,
  plainName,
  Ref,
  Stream,
  UnreadablePdf,
  type Value,
} from "./pdf-reader";
import { SignedPdfError } from "./signature-page";
import { TOO_MUCH_CODE } from "./unpack-code";
import {
  type FoundProblem,
  inOrder,
  refusedUnread,
  seemsToHavePicture,
  type UploadProblem,
} from "./upload-problems";
import {
  checkNumbers,
  isColor,
  isMuchSmaller,
  placeIn,
  type Place as Scale,
  START,
} from "./upload-values";

/** Goes up with every change to what an upload may hold or how it is cleaned. It is
 * saved with each draft. */
export const RULES_VERSION = 5;

/** What the cleaning leaves out, so it is no reason to refuse a file. */
const LEFT_OUT = ["StructTreeRoot", "Outlines", "Metadata", "PieceInfo"].map(
  (name) => `/${name}`,
);
const HIDDEN = ["AA", "JS", "OC", "OCProperties", "EF"].map((key) => `/${key}`);
const PLAIN_MODES: unknown[] = [undefined, "/Normal", "/Compatible"];
const SOLID = /^[-+]?0*1(\.0*)?$/;
const NUMBER = /^[-+.\d]+$/;
/** Colors that are named after an ink. */
const INKS: unknown[] = ["/Separation", "/DeviceN"];
const OWN_COLORS = /^\/(?:Device(?:Gray|RGB|CMYK)|Pattern)$/;
/** How many numbers make a color for these. */
const PLAIN_COLORS = new Map(
  Object.entries({ g: 1, G: 1, rg: 3, RG: 3, k: 4, K: 4 }),
);
const LIST_FOR = new Map([
  ["Do", "/XObject"],
  ["gs", "/ExtGState"],
  ["sh", "/Shading"],
]);
/** What a state may set. Dashes are set in the code itself. */
const IN_A_STATE = new Set(
  "Type LW LC LJ ML RI FL SM SA BM ca CA SMask AIS TK OP op OPM BG BG2 UCR UCR2 TR TR2 HT"
    .split(" ")
    .map((key) => `/${key}`),
);
const SHOWS_TEXT = ["Tj", "TJ", "'", '"'];
/** What needs colors: lines, filled parts, texts and other drawings. */
const PAINTS = "f F f* B B* b b* S s Do".split(" ").concat(SHOWS_TEXT);
const MOST_LEVELS = 50;
const idOf = ({ n, generation }: Ref) => `${n} ${generation}`;

/** The pages of a file, in order. */
function pagesOf(pdf: PdfReader): Ref[] {
  const pages: Ref[] = [];
  const seen = new Set<string>();
  const waiting = [dictOf(pdf.resolve(pdf.root)).get("/Pages")];
  while (waiting.length > 0) {
    const next = waiting.pop();
    if (!(next instanceof Ref) || seen.has(idOf(next))) continue;
    seen.add(idOf(next));
    const kids = pdf.resolve(dictOf(pdf.resolve(next)).get("/Kids"));
    if (Array.isArray(kids)) waiting.push(...kids.toReversed());
    else pages.push(next);
  }
  return pages;
}

/** The parts on the way to the one that is looked at, the last one first. */
type Way = { id: string; before?: Way };
type Place = { page?: number; way?: Way };
/** The letters that a font draws, and where the first ones are. */
type Shown = Place & {
  font: Value | undefined;
  /** How many bytes a letter has. */
  size: number;
  codes: Set<number>;
  /** Whether all are filled with a plain color. */
  isPlain: boolean;
};
/** A color to paint with. Without a count it is the one around a form. */
type Color = {
  /** How many numbers it has. */
  count?: number;
  /** The last number of a list of colors, if it is from one. */
  last?: number;
  isSet: boolean;
};
/** What drawing code has set. */
type State = {
  font?: Value;
  /** How letters are written: 0 fills them, 1 draws their lines, 2 does both. */
  letters: string;
  fill: Color;
  line: Color;
  scale: Scale;
};

/** Everything in the file that an uploaded document may not have. Goes through all that the file uses, one part at a
 * time. Throws when a part can't be read. */
function* problemsIn(
  pdf: PdfReader,
  pages: Ref[],
  leftOut: string[],
): Generator<FoundProblem> {
  const fits = new FitsTogether(pdf);
  const shown = new Map<unknown, Shown>();
  let here: Place = {};

  const show = (value: Value | undefined, text: string, isPlain: boolean) => {
    const id = value instanceof Ref ? idOf(value) : value;
    let now = shown.get(id);
    if (!now) {
      const font = pdf.resolve(value);
      const isWide = font instanceof Map && font.get("/Subtype") === WIDE;
      const size = isWide ? 2 : 1;
      now = { font, size, codes: new Set(), isPlain, ...here };
      shown.set(id, now);
    }
    must(text.length % now.size === 0);
    now.isPlain &&= isPlain;
    for (let i = 0; i < text.length; i += now.size) {
      const more = now.size === 2 ? 256 * text.charCodeAt(i) : 0;
      now.codes.add(more + text.charCodeAt(i + now.size - 1));
    }
  };

  const checkState = (state: Dict) => {
    for (const [key, value] of state) {
      must(IN_A_STATE.has(key));
      must(!(Number(pdf.resolve(value)) < 0));
    }
  };

  /** Goes through drawing code, and follows what it sets. Each name must be in the
   * code's own lists. On a page the colors start as gray. */
  const draw = (
    parts: (Value | undefined)[],
    lists: Dict,
    { colors, scale }: { colors?: number; scale?: Scale },
  ) => {
    const known = new Map<string, Value | undefined>();
    const listed = (list: string, name: string) => {
      const id = `${list}${name}`;
      if (!known.has(id)) {
        const own = dictOf(pdf.resolve(lists.get(list)) ?? new Map());
        known.set(id, own.get(plainName(name)));
      }
      return known.get(id);
    };
    const spaces = new Map<string, Color>();
    const colorIn = (name: string): Color => {
      const space = OWN_COLORS.test(name) ? name : listed("/ColorSpace", name);
      const found = spaces.get(name) ?? {
        ...{ count: fits.colors(space), last: fits.last(space) },
        isSet: false,
      };
      spaces.set(name, found);
      return found;
    };
    const codes = function* () {
      for (const part of parts.map((one) => pdf.resolve(one))) {
        if (part instanceof Stream) yield pdf.unpack(part);
      }
    };
    const atFirst: Color = { count: colors, isSet: true };
    let now: State = {
      ...{ letters: "0", fill: atFirst, line: atFirst },
      scale: scale ?? START,
    };
    const before: State[] = [];
    const shapes = new DrawnShapes();
    for (const command of commandsIn(codes())) {
      const { name, values } = command;
      const [first = ""] = values;
      shapes.add(command, now.scale);
      const list = LIST_FOR.get(name);
      must(!list || listed(list, first));
      if (name === "gs")
        checkState(dictOf(pdf.resolve(listed("/ExtGState", first))));
      const what = name === name.toLowerCase() ? "fill" : "line";
      const count = PLAIN_COLORS.get(name);
      if (count) {
        must(isColor(values));
        now = { ...now, [what]: { count, isSet: true } };
      }
      if (/^cs$/i.test(name)) now = { ...now, [what]: colorIn(first) };
      if (/^scn?$/i.test(name)) {
        const color = now[what];
        const isPattern = first.startsWith("/");
        must(color.count === (isPattern ? 0 : values.length));
        must(isPattern ? !scale : isColor(values, color.last));
        must(!isPattern || listed("/Pattern", first));
        now = { ...now, [what]: { ...color, isSet: true } };
      }
      if (name === "Tr") now = { ...now, letters: first };
      if (name === "cm") {
        now = { ...now, scale: placeIn(now.scale, values.map(Number)) };
      }
      must(!PAINTS.includes(name) || (now.fill.isSet && now.line.isSet));
      const isPlain = now.fill.count !== 0;
      if (name === "Do") {
        // A form starts with what is set here, and has no other one inside.
        must(isPlain && now.letters === "0" && !scale);
        must(!isMuchSmaller(now.scale)); // Its shapes were measured as they are.
      }
      if (name === "q") before.push(now);
      if (name === "Q") {
        const last = before.pop();
        must(last);
        now = last;
      }
      if (name === "Tf") now = { ...now, font: listed("/Font", first) };
      if (SHOWS_TEXT.includes(name)) {
        must(now.letters !== "3", "hidden"); // 3 paints nothing.
        must(now.letters === "0", "font"); // The others draw lines around them.
        const texts = values.filter((one) => /^[(<]/.test(one));
        show(now.font, texts.map(lettersIn).join(""), isPlain);
      }
      must(name !== "d1"); // Only for the letters of a font.
    }
  };

  function* trying(check: () => void): Generator<UploadProblem> {
    try {
      check();
    } catch (error) {
      if (!(error instanceof UnreadablePdf)) throw error;
      yield error.problem;
    }
  }

  /** A page can get its lists from the parts above it. */
  const listsOf = (part: Dict): Dict => {
    let at = part;
    for (let i = 0; i < MOST_LEVELS && !at.has("/Resources"); i++) {
      at = dictOf(pdf.resolve(at.get("/Parent")) ?? new Map());
    }
    return dictOf(pdf.resolve(at.get("/Resources")) ?? new Map());
  };

  /** Whether all of a page is shown, not only a part of it. */
  const showsAll = (page: Dict): boolean => {
    const [all = [], crop = []] = ["/MediaBox", "/CropBox"].map((key) =>
      [pdf.resolve(page.get(key)) ?? []]
        .flat()
        .map((one) => Number(pdf.resolve(one))),
    );
    return !crop.some((side, i) => {
      const edge = all[i] ?? side;
      return i < 2 ? side > edge : side < edge;
    });
  };

  const scaleOf = (part: Dict): Scale => {
    const own = pdf.resolve(part.get("/Matrix")) ?? START.map(String);
    must(Array.isArray(own));
    return placeIn(
      START,
      own.map((one) => Number(pdf.resolve(one))),
    );
  };

  function* inPart(part: Dict, stream?: Stream): Generator<UploadProblem> {
    const at = (key: string) => pdf.resolve(part.get(key));
    if (part.has("/AcroForm")) yield "form";
    if (HIDDEN.some((key) => part.has(key))) yield "hidden";
    if (stream && at("/Subtype") === "/Image") yield "picture";
    // Only notes, links and form boxes have a place on the page of their own.
    if (part.has("/Rect") && at("/Subtype") !== "/Link") {
      yield at("/Subtype") === "/Widget" ? "form" : "hidden";
    }
    const isSolid = ["/ca", "/CA"].every((key) => {
      const value = at(key);
      const isNumber = typeof value === "string" && NUMBER.test(value);
      return !isNumber || SOLID.test(value);
    });
    if (
      !isSolid ||
      !PLAIN_MODES.includes(at("/BM")) ||
      ![undefined, "/None"].includes(at("/SMask") as string | undefined) ||
      at("/OP") === "true" ||
      at("/op") === "true"
    ) {
      yield "seeThrough";
    }
    // A pattern without colors of its own takes those of the code around it.
    if (at("/PaintType") === "2") yield "unreadable";
    if (at("/Type") === "/Page") {
      if (!showsAll(part)) yield "hidden";
      const contents = at("/Contents");
      const parts = Array.isArray(contents) ? contents : [contents];
      yield* trying(() => draw(parts, listsOf(part), { colors: 1 }));
    }
    const isPattern = part.has("/PatternType");
    if (stream && (at("/Subtype") === "/Form" || isPattern)) {
      // Only what is see-through needs a group.
      if (part.has("/Group")) yield "seeThrough";
      const lists = dictOf(at("/Resources") ?? new Map());
      const colors = isPattern ? 1 : undefined;
      yield* trying(() =>
        draw([stream], lists, { colors, scale: scaleOf(part) }),
      );
    } else if (isPattern) yield* trying(() => void scaleOf(part));
    yield* trying(() => checkNumbers(pdf, part));
  }

  const seen = new Set(pages.map(idOf));
  const shared = new Set<string>(); // Used by more than one page.
  const found = new Map<UploadProblem, Place>();
  for (const [i, start] of [...pages, pdf.root].entries()) {
    const waiting: { value: Value; way?: Way }[] = [{ value: pdf.read(start) }];
    for (let next = waiting.pop(); next; next = waiting.pop()) {
      let { value, way } = next;
      if (value instanceof Ref) {
        const id = idOf(value);
        if (seen.has(id)) {
          shared.add(id);
          continue;
        }
        seen.add(id);
        way = { id, before: way };
        value = pdf.read(value);
      }
      const stream = value instanceof Stream ? value : undefined;
      const part = stream?.dict ?? value;
      here = { page: i < pages.length ? i + 1 : undefined, way };
      if (Array.isArray(part)) {
        if (INKS.includes(part[0]) && !found.has("unreadable")) {
          found.set("unreadable", here);
        }
        waiting.push(...part.map((one) => ({ value: one, way })));
      }
      if (!(part instanceof Map)) continue;
      for (const [key, one] of part) {
        // What a page gets from the parts above it isn't only its own.
        if (key === "/Parent" || leftOut.includes(key)) continue;
        waiting.push({ value: one, way });
      }
      for (const code of inPart(part, stream)) {
        if (!found.has(code)) found.set(code, here);
      }
    }
  }
  for (const { font, codes, isPlain, page, way } of shown.values()) {
    try {
      checkFont(pdf, dictOf(font), codes, isPlain);
    } catch (error) {
      if (!(error instanceof UnreadablePdf)) throw error;
      found.set("font", { page, way });
      break;
    }
  }
  for (const [code, { page, way }] of found) {
    let isShared = false;
    for (let at = way; at; at = at.before) isShared ||= shared.has(at.id);
    yield { code, ...(page && !isShared && { page }) };
  }
}

/** What is wrong with a file, as far as it can be read. */
function look(
  file: Uint8Array,
  { pages: most, work }: { pages: number; work: number },
  leftOut: string[] = [],
): FoundProblem[] {
  const found: FoundProblem[] = [];
  try {
    const pdf = new PdfReader(Buffer.from(file).toString("latin1"), work);
    const pages = pagesOf(pdf);
    if (pages.length > most) {
      found.push({ code: "pages", found: pages.length, most });
    }
    for (const one of problemsIn(pdf, pages, leftOut)) found.push(one);
  } catch (error) {
    const isKnown = error instanceof UnreadablePdf;
    found.push({ code: isKnown ? error.problem : "unreadable" });
  }
  return found;
}

/** What the cleaning stopped at. The size is that of the cleaned file here, which
 * says nothing about the one that was sent. */
function problemOf({ cause }: SignedPdfError): UploadProblem {
  if (cause instanceof UnreadablePdf) {
    return cause.problem === "size" ? "detailed" : cause.problem;
  }
  const isDetailed =
    cause instanceof SignedPdfError &&
    [TOO_MUCH_CODE, TOO_MANY_DRAWINGS].includes(cause.message);
  return isDetailed ? "detailed" : "unreadable";
}

/**
 * Cleans an uploaded PDF, or says all that is wrong with it. It takes less than
 * `cleanOriginal`: only whole fonts that are in the file, plain colors and plain
 * drawing code. That is checked on the cleaned file, the one people read and sign.
 * The file as it was sent is only looked at again to say why it was refused.
 */
export async function cleanUpload(original: Uint8Array, kind: UploadKind) {
  const limits = UPLOAD_LIMITS[kind];
  const problems = refusedUnread(original, limits.bytes);
  if (problems.length > 0) return { problems };
  let found: FoundProblem[];
  try {
    const made = await cleanOriginal(original, {
      ...limits,
      emptyFontPrograms: true,
    });
    found = look(made.bytes, limits);
    if (found.length === 0) return made;
  } catch (error) {
    if (!(error instanceof SignedPdfError)) throw error;
    found = look(original, limits, LEFT_OUT);
    found.push({ code: problemOf(error) });
    if (seemsToHavePicture(original)) found.push({ code: "picture" });
  }
  const rest = found.filter(({ code }) => code !== "unreadable");
  // The others say more.
  return { problems: inOrder(rest.length > 0 ? rest : found) };
}

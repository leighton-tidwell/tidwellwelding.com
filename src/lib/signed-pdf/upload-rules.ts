import { cleanOriginal } from "./clean-original";
import { TOO_MANY_DRAWINGS } from "./count-drawings";
import { commandsIn, lettersIn } from "./drawing-code";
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

/** Goes up with every change to what an upload may hold or how it is cleaned. It is
 * saved with each draft. */
export const RULES_VERSION = 2;

/** What the cleaning leaves out, so it is no reason to refuse a file. */
const LEFT_OUT = ["StructTreeRoot", "Outlines", "Metadata", "PieceInfo"].map(
  (name) => `/${name}`,
);
const HIDDEN = ["AA", "JS", "OC", "OCProperties", "EF"].map((key) => `/${key}`);
const PLAIN_MODES: unknown[] = [undefined, "/Normal", "/Compatible"];
const SOLID = /^[-+]?0*1(\.0*)?$/;
const NUMBER = /^[-+.\d]+$/;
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
const SHOWS_TEXT = ["Tj", "TJ", "'", '"'];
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
};

/** Everything in the file that not every viewer draws in the same way, or that
 * isn't always on the page. Goes through all that the file uses, one part at a
 * time. Throws when a part can't be read. */
function* problemsIn(
  pdf: PdfReader,
  pages: Ref[],
  leftOut: string[],
): Generator<FoundProblem> {
  const fits = new FitsTogether(pdf);
  const shown = new Map<unknown, Shown>();
  let here: Place = {};

  const show = (value: Value | undefined, text: string) => {
    const id = value instanceof Ref ? idOf(value) : value;
    let now = shown.get(id);
    if (!now) {
      const font = pdf.resolve(value);
      const isWide = font instanceof Map && font.get("/Subtype") === WIDE;
      now = { font, size: isWide ? 2 : 1, codes: new Set(), ...here };
      shown.set(id, now);
    }
    must(text.length % now.size === 0);
    for (let i = 0; i < text.length; i += now.size) {
      const more = now.size === 2 ? 256 * text.charCodeAt(i) : 0;
      now.codes.add(more + text.charCodeAt(i + now.size - 1));
    }
  };

  /** Goes through drawing code as a viewer does. Each name must be in the code's own
   * lists, or a viewer can take any part. On a page the colors start as gray. */
  const draw = (parts: (Value | undefined)[], lists: Dict, colors?: number) => {
    const known = new Map<string, Value | undefined>();
    const listed = (list: string, name: string) => {
      const id = `${list}${name}`;
      if (!known.has(id)) {
        const own = dictOf(pdf.resolve(lists.get(list)) ?? new Map());
        known.set(id, own.get(plainName(name)));
      }
      return known.get(id);
    };
    const spaces = new Map<string, number>();
    const numbersOf = (space: string) => {
      const found =
        spaces.get(space) ??
        fits.colors(
          OWN_COLORS.test(space) ? space : listed("/ColorSpace", space),
        );
      spaces.set(space, found);
      return found;
    };
    const codes = function* () {
      for (const part of parts.map((one) => pdf.resolve(one))) {
        if (part instanceof Stream) yield pdf.unpack(part);
      }
    };
    /** The font, and how many numbers make a color to fill with and for lines. */
    type State = { font?: Value; fill?: number; line?: number };
    let now: State = { fill: colors, line: colors };
    const before: State[] = [];
    for (const { name, values } of commandsIn(codes())) {
      const [first = ""] = values;
      const list = LIST_FOR.get(name);
      must(!list || listed(list, first));
      const what = name === name.toLowerCase() ? "fill" : "line";
      const count = PLAIN_COLORS.get(name);
      if (count) now = { ...now, [what]: count };
      if (/^cs$/i.test(name)) now = { ...now, [what]: numbersOf(first) };
      if (/^scn?$/i.test(name)) {
        const isPattern = first.startsWith("/");
        must(now[what] === (isPattern ? 0 : values.length));
        must(!isPattern || listed("/Pattern", first));
      }
      if (name === "q") before.push(now);
      if (name === "Q") {
        const last = before.pop();
        must(last);
        now = last;
      }
      if (name === "Tf") now = { ...now, font: listed("/Font", first) };
      if (SHOWS_TEXT.includes(name)) {
        const texts = values.filter((one) => /^[(<]/.test(one));
        show(now.font, texts.map(lettersIn).join(""));
      }
      must(name !== "d1"); // Only for the letters of a font.
    }
  };

  function* inCode(...code: Parameters<typeof draw>): Generator<UploadProblem> {
    try {
      draw(...code);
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
      const contents = at("/Contents");
      const parts = Array.isArray(contents) ? contents : [contents];
      yield* inCode(parts, listsOf(part), 1);
    }
    const isPattern = part.has("/PatternType");
    if (stream && (at("/Subtype") === "/Form" || isPattern)) {
      const lists = dictOf(at("/Resources") ?? new Map());
      yield* inCode([stream], lists, isPattern ? 1 : undefined);
    }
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
      if (Array.isArray(part)) {
        waiting.push(...part.map((one) => ({ value: one, way })));
      }
      if (!(part instanceof Map)) continue;
      for (const [key, one] of part) {
        // What a page gets from the parts above it isn't only its own.
        if (key === "/Parent" || leftOut.includes(key)) continue;
        waiting.push({ value: one, way });
      }
      here = { page: i < pages.length ? i + 1 : undefined, way };
      for (const code of inPart(part, stream)) {
        if (!found.has(code)) found.set(code, here);
      }
    }
  }
  for (const { font, codes, page, way } of shown.values()) {
    try {
      checkFont(pdf, dictOf(font), codes);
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
 * `cleanOriginal`: a font that isn't in the file and anything see-through can look
 * different in another viewer, so they are refused. That is checked on the cleaned
 * file, the one people read and sign. The file as it was sent is only looked at
 * again to say why it was refused.
 */
export async function cleanUpload(original: Uint8Array, kind: UploadKind) {
  const limits = UPLOAD_LIMITS[kind];
  const problems = refusedUnread(original, limits.bytes);
  if (problems.length > 0) return { problems };
  let found: FoundProblem[];
  try {
    const made = await cleanOriginal(original, limits);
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

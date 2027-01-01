import { cleanOriginal, FONT_FILES } from "./clean-original";
import { TOO_MANY_DRAWINGS } from "./count-drawings";
import { UPLOAD_LIMITS, type UploadKind } from "./limits";
import {
  type Dict,
  dictOf,
  once,
  PdfReader,
  plainName,
  Ref,
  Stream,
  UnreadablePdf,
  type Value,
} from "./pdf-reader";
import { IN_TEXT, PIECE } from "./sample-band";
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
export const RULES_VERSION = 1;

/** What the cleaning leaves out, so it is no reason to refuse a file. */
const LEFT_OUT = ["StructTreeRoot", "Outlines", "Metadata", "PieceInfo"].map(
  (name) => `/${name}`,
);
const HIDDEN = ["AA", "JS", "OC", "OCProperties", "EF"].map((key) => `/${key}`);
const PLAIN_MODES: unknown[] = [undefined, "/Normal", "/Compatible"];
const SOLID = /^[-+]?0*1(\.0*)?$/;
const NUMBER = /^[-+.\d]+$/;
/** How a font file starts: TrueType, OpenType, CFF and Type 1. */
const FONT_STARTS = ["\0\x01\0\0", "true", "OTTO", "\x01\0", "%!"];
const BLANK_OR_COMMENT = /^[\0\t\n\f\r %]/;
const MOST_LEVELS = 50;
const idOf = ({ n, generation }: Ref) => `${n} ${generation}`;

/** The words of drawing code, without its texts and comments. */
function* wordsOf(code: string) {
  let texts = 0;
  for (let at = 0; at < code.length; ) {
    const what = texts > 0 ? IN_TEXT : PIECE;
    what.lastIndex = at;
    const found = what.exec(code)?.[0];
    if (!found) return;
    at = what.lastIndex;
    if (found === "(") texts += 1;
    else if (texts > 0) texts -= found === ")" ? 1 : 0;
    else if (!BLANK_OR_COMMENT.test(found)) yield found;
  }
}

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

/** Everything in the file that not every viewer draws in the same way, or that
 * isn't always on the page. Goes through all that the file uses, one part at a
 * time. Throws when a part can't be read. */
function* problemsIn(
  pdf: PdfReader,
  pages: Ref[],
  leftOut: string[],
): Generator<FoundProblem> {
  const fonts = new Map<string, boolean>();

  const isInFile = (value: Value | undefined) =>
    once(fonts, "", value, () => {
      const font = pdf.resolve(value);
      if (!(font instanceof Map)) return false;
      const kind = pdf.resolve(font.get("/Subtype"));
      if (kind === "/Type3") return true; // Its letters are looked at below.
      const inside = pdf.resolve(font.get("/DescendantFonts"));
      const own = Array.isArray(inside) ? dictOf(pdf.resolve(inside[0])) : font;
      const about = pdf.resolve(own.get("/FontDescriptor"));
      if (!(about instanceof Map)) return false;
      const data = FONT_FILES.map((key) => pdf.resolve(about.get(key))).find(
        (one) => one instanceof Stream,
      );
      if (!data) return false;
      const start = pdf.unpack(data).slice(0, 4);
      return FONT_STARTS.some((one) => start.startsWith(one));
    });

  /** A font that the code's own lists don't have can be any font. */
  function* inCode(parts: (Value | undefined)[], lists: Dict) {
    const own = dictOf(pdf.resolve(lists.get("/Font")) ?? new Map());
    const streams = parts.map((part) => pdf.resolve(part));
    const code = streams.map((one) =>
      one instanceof Stream ? pdf.unpack(one) : "",
    );
    let before = ["", ""];
    for (const word of wordsOf(code.join("\n"))) {
      if (word === "BI") {
        yield "picture" as const;
        return; // What follows isn't code.
      }
      const [name = "", size = ""] = before;
      const isKnown =
        name.startsWith("/") && isInFile(own.get(plainName(name)));
      if (word === "Tf" && !isKnown) yield "font" as const;
      before = [size, word];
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
    if (at("/Type") === "/Page") {
      const contents = at("/Contents");
      const parts = Array.isArray(contents) ? contents : [contents];
      yield* inCode(parts, listsOf(part));
    }
    if (stream && (at("/Subtype") === "/Form" || part.has("/PatternType"))) {
      yield* inCode([stream], dictOf(at("/Resources") ?? new Map()));
    }
    if (at("/Subtype") === "/Type3") {
      const letters = [...dictOf(at("/CharProcs") ?? new Map()).values()];
      for (const letter of letters.map((one) => pdf.resolve(one))) {
        // Not every viewer uses the lists of a single letter.
        const hasOwn =
          letter instanceof Stream && letter.dict.has("/Resources");
        if (hasOwn) yield "font";
      }
      yield* inCode(letters, dictOf(at("/Resources") ?? new Map()));
    }
  }

  const seen = new Set(pages.map(idOf));
  const shared = new Set<string>(); // Used by more than one page.
  const found = new Map<UploadProblem, { page?: number; way?: Way }>();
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
      const page = i < pages.length ? i + 1 : undefined;
      for (const code of inPart(part, stream)) {
        if (!found.has(code)) found.set(code, { page, way });
      }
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

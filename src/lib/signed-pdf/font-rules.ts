import { commandsIn } from "./drawing-code";
import { DrawnShapes } from "./drawn-shapes";
import { FontFile } from "./font-file";
import {
  type Dict,
  dictOf,
  must,
  type PdfReader,
  Stream,
  type Value,
  whole,
} from "./pdf-reader";
import { START } from "./upload-values";

/** The two ways of a simple font to say which letter a code is. Blank for the codes
 * that a PDF doesn't give the same letter as others do, or none at all. */
const LETTERS = new Map(
  [
    ["/WinAnsiEncoding", "windows-1252", /[\x7f\x81\x8d\x8f\x90\x9d]/],
    [
      "/MacRomanEncoding",
      "macintosh",
      /[\x7f\xad\xb0\xb2\xb3\xb6-\xba\xbd\xc3\xc5\xd7\xdb\xf0]/,
    ],
  ].map(([name, like, not]) => [
    name,
    Array.from({ length: 256 }, (_, code) =>
      code < 32 || (not as RegExp).test(String.fromCharCode(code))
        ? ""
        : new TextDecoder(like as string).decode(Uint8Array.of(code)),
    ),
  ]),
);
const MAC = new Map(
  Array.from({ length: 256 }, (_, code) => [
    new TextDecoder("macintosh").decode(Uint8Array.of(code)),
    code,
  ]),
);
/** A blank and a hyphen with a meaning of their own look like the plain ones. */
const PLAIN = new Map([
  ["\u00a0", " "],
  ["\u00ad", "-"],
]);
/** This kind of font has two bytes a letter, the others one. */
export const WIDE = "/Type0";
const SYMBOLS = 4;
const PLAIN_LETTERS = 32;
/** Where the letters of a font with symbols can start. One of the first two has to
 * have the letter. */
const OWN_LETTERS = [0xf000, 0, 0xf100, 0xf200];
/** What a small drawing for a letter may have: its size, then lines to fill. */
const IN_DRAWING = ["m", "l", "c", "v", "y", "h", "re", "f", "f*"];

/** A font with one letter a byte. */
function simpleFont(
  pdf: PdfReader,
  font: Dict,
  file: FontFile,
  codes: Set<number>,
) {
  const at = (key: string) => pdf.resolve(font.get(key));
  const about = dictOf(at("/FontDescriptor"));
  const flags = whole(pdf.resolve(about.get("/Flags")));
  const kind = flags & (SYMBOLS | PLAIN_LETTERS);
  must(kind === SYMBOLS || kind === PLAIN_LETTERS);
  const [first, last] = [whole(at("/FirstChar")), whole(at("/LastChar"))];
  must(font.has("/Widths"));
  const names = LETTERS.get(String(at("/Encoding")));
  must(kind === SYMBOLS ? !font.has("/Encoding") : names);
  const tables = file.letterTables();
  // The other tables may only come beside one of these.
  const own = ["mac", kind === SYMBOLS ? "symbols" : "windows"];
  must(tables.some((table) => own.includes(table.kind)));

  /** The drawings that the tables have for a code. */
  const drawingsOf = (code: number): number[] => {
    const inSymbols = (find: (code: number) => number): number[] => {
      const found = OWN_LETTERS.map((start) => find(start + code));
      return found[0] || found[1] ? found.filter((one) => one > 0) : [];
    };
    if (kind === SYMBOLS) {
      return tables.flatMap(({ kind: table, find }) => {
        const found = table === "symbols" ? inSymbols(find) : [find(code)];
        return found.length > 0 ? found : [0];
      });
    }
    const letter = names?.[code];
    must(letter);
    return [letter, PLAIN.get(letter) ?? letter].flatMap((one) =>
      tables.flatMap(({ kind: table, find }) => {
        const mac = MAC.get(one);
        if (table === "windows" || table === "other") {
          return [find(one.charCodeAt(0))];
        }
        const inMac = mac === undefined ? [] : [find(mac)];
        const found = table === "mac" ? inMac : inSymbols(find);
        // These two needn't have the letter: a Mac has fewer.
        const own = found.filter((one) => one > 0);
        return own.length > 0 || tables.length > 1 ? own : [0];
      }),
    );
  };
  for (const code of codes) {
    must(code >= first && code <= last);
    const [drawing = 0, ...others] = drawingsOf(code);
    must(drawing > 0);
    const isBlank = file.isBlank(drawing);
    for (const other of others) {
      must(other === drawing || (isBlank && other > 0 && file.isBlank(other)));
    }
  }
}

/** A font whose letters are small drawings in the PDF itself. */
function drawnFont(pdf: PdfReader, font: Dict, codes: Set<number>) {
  const at = (key: string) => pdf.resolve(font.get(key));
  const names = new Map<number, Value>();
  let next = 0;
  const list = pdf.resolve(dictOf(at("/Encoding")).get("/Differences"));
  must(Array.isArray(list));
  for (const one of list) {
    const name = String(pdf.resolve(one));
    if (name.startsWith("/")) names.set(next++, name);
    else next = whole(name);
  }
  const first = whole(at("/FirstChar"));
  const widths = at("/Widths");
  must(Array.isArray(widths));
  const drawings = dictOf(at("/CharProcs"));
  for (const code of codes) {
    const drawing = pdf.resolve(drawings.get(String(names.get(code))));
    must(drawing instanceof Stream);
    let box: number[] | undefined;
    const shapes = new DrawnShapes();
    for (const command of commandsIn([pdf.unpack(drawing)])) {
      const { name, values } = command;
      const numbers = values.map(Number);
      if (!box) {
        must(name === "d1");
        must(numbers[0] === Number(pdf.resolve(widths[code - first])));
        box = numbers.slice(2);
        continue;
      }
      must(IN_DRAWING.includes(name));
      shapes.add(command, START);
      const [x = 0, y = 0, width = 0, height = 0] = numbers;
      const points = name === "re" ? [x, y, x + width, y + height] : numbers;
      const [left = 0, low = 0, right = 0, high = 0] = box;
      // All of it is inside the box.
      for (const [i, point] of points.entries()) {
        const [from, to] = i % 2 === 0 ? [left, right] : [low, high];
        must(point >= from - 1 && point <= to + 1);
      }
    }
    must(box);
  }
}

/** Throws unless the font has one drawing for each of these letters. */
export function checkFont(
  pdf: PdfReader,
  font: Dict,
  codes: Set<number>,
  isPlain: boolean,
) {
  const kind = pdf.resolve(font.get("/Subtype"));
  if (kind === "/Type3") {
    must(isPlain);
    return drawnFont(pdf, font, codes);
  }
  const inside = pdf.resolve(font.get("/DescendantFonts"));
  const isWide = kind === WIDE && Array.isArray(inside);
  const own = isWide ? dictOf(pdf.resolve(inside[0])) : font;
  const at = (key: string) => pdf.resolve(own.get(key));
  must(at("/Subtype") === (isWide ? "/CIDFontType2" : "/TrueType"));
  const data = pdf.resolve(dictOf(at("/FontDescriptor")).get("/FontFile2"));
  must(data instanceof Stream);
  const file = new FontFile(pdf.unpack(data), (cost) => pdf.spend(cost));
  if (!isWide) return simpleFont(pdf, font, file, codes);
  // A code is the number of its drawing.
  must(pdf.resolve(font.get("/Encoding")) === "/Identity-H");
  must(at("/CIDToGIDMap") === "/Identity");
  for (const code of codes) file.isBlank(code);
}

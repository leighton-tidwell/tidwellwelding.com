import { writePdf } from "./testPaper.setup";

// Everything here is made up. Convex does not deploy this file: its name has two dots.
export const two = (...numbers: number[]) =>
  numbers
    .map((one) => String.fromCharCode((one >> 8) & 255, one & 255))
    .join("");
const four = (one: number) => two(Math.floor(one / 65_536), one % 65_536);

export const [BLANK, SQUARE, TALL, PAIR] = [1, 2, 3, 4];
/** A box from 50 to the right, as the drawing of a letter. It can say that it starts
 * somewhere else. */
export const box = (high: number, left = 50) =>
  two(1, left, 0, 450, high, 3, 0) +
  "\x01\x01\x01\x01" +
  two(50, 400, 0, -400, 0, 0, high, 0);
/** The first is for letters that the font doesn't have, the last one is made of two
 * others. */
export const drawings = (
  square = box(400),
  pair = two(0x23, SQUARE, 0, 0, 0x03, TALL, 0, 0),
) => [box(600), "", square, box(700), two(-1, 50, 0, 450, 700) + pair];

type Letters = (code: number) => number;
/** Every letter is a square, only the blank is blank. */
export const squares: Letters = (code) => (code === 32 ? BLANK : SQUARE);
/** A table that gives the codes 32 to 126 their drawings, in one of four ways to write one. */
export type LetterList = {
  /** Who made the kind of table, and which of theirs it is. */
  owner: number;
  kind: number;
  format: 0 | 4 | 6 | 12;
  letters?: Letters;
  /** What is added to each code. */
  from?: number;
  /** More letters, for the formats 4 and 12, with the lowest codes first. */
  more?: { from: number; letters: Letters }[];
  /** The length that the list gives for itself, if not its real one. */
  length?: number;
};
function letterList(list: LetterList) {
  const { format, letters = squares, from = 0, more = [], length } = list;
  const all = Array.from({ length: 95 }, (_, i) => letters(i + 32));
  const first = from + 32;
  if (format === 0) {
    const bytes = [...Array(32).fill(0), ...all, ...Array(129).fill(0)];
    return two(0, length ?? 262, 0) + String.fromCharCode(...bytes);
  }
  if (format === 6) return two(6, length ?? 10 + 2 * 95, 0, first, 95, ...all);
  if (format === 4) {
    // Groups of letters, and then the last one, which each such table has.
    const groups = [{ from, letters }, ...more];
    const count = groups.length + 1;
    const starts = [...groups.map((one) => one.from + 32), 0xffff];
    const places = groups.map((_, i) => 2 * (count - i + 95 * i));
    const drawn = groups.flatMap((one) =>
      Array.from({ length: 95 }, (_, i) => one.letters(i + 32)),
    );
    return two(
      ...[4, length ?? 16 + 8 * count + 2 * drawn.length, 0, 2 * count],
      ...[2 * 2 ** Math.floor(Math.log2(count)), Math.floor(Math.log2(count))],
      ...[0, ...starts.map((one) => Math.min(one + 94, 0xffff)), 0, ...starts],
      ...[...groups.map(() => 0), 1, ...places, 0, ...drawn],
    );
  }
  const groups = [{ from, letters }, ...more].flatMap((one) =>
    Array.from({ length: 95 }, (_, i) => {
      const code = one.from + 32 + i;
      return [code, code, one.letters(i + 32)].map(four).join("");
    }),
  );
  const count = groups.length;
  return (
    two(12, 0) +
    [length ?? 16 + 12 * count, 0, count].map(four).join("") +
    groups.join("")
  );
}

export const WINDOWS: LetterList = { owner: 3, kind: 1, format: 4 };
export const MAC: LetterList = { owner: 1, kind: 0, format: 0 };
export const SYMBOLS: LetterList = {
  owner: 3,
  kind: 0,
  format: 4,
  from: 0xf000,
};

/** A small TrueType font. Its tables can be replaced, or left out with `undefined`. */
export function fontFile(
  lists: LetterList[] = [WINDOWS],
  other: Record<string, string | undefined> = {},
  glyphs = drawings(),
) {
  let end = 0;
  const places = ["", ...glyphs].map((one) => {
    end += one.length / 2;
    return end;
  });
  let at = 4 + 8 * lists.length;
  const written = lists.map(letterList);
  const directory = lists.map(({ owner, kind }, i) => {
    const entry = two(owner, kind) + four(at);
    at += written[i]?.length ?? 0;
    return entry;
  });
  const tables = Object.entries({
    cmap: two(0, lists.length) + directory.join("") + written.join(""),
    glyf: glyphs.join(""),
    head:
      two(1, 0, 1, 0, 0, 0, 0x5f0f, 0x3cf5, 3, 1000) +
      two(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 500, 700, 0, 8, 2, 0, 0),
    hhea: two(1, 0, 800, -200, 0, 500, 0, 0, 500, 0, 0, 0, 0, 0, 0, 0, 0, 5),
    hmtx: glyphs.map((one) => two(500, one ? 50 : 0)).join(""),
    loca: two(...places),
    maxp: two(1, 0, 5, 16, 4, 16, 4, 2, 0, 0, 0, 0, 0, 0, 2, 2),
    ...other,
  }).filter((entry): entry is [string, string] => entry[1] !== undefined);
  let start = 12 + 16 * tables.length;
  let data = "";
  const entries = tables.map(([name, table]) => {
    const entry = name + four(0) + four(start) + four(table.length);
    const padded = table.padEnd(4 * Math.ceil(table.length / 4), "\0");
    start += padded.length;
    data += padded;
    return entry;
  });
  return (
    two(1, 0, tables.length, 64, 2, 16 * tables.length - 64) +
    entries.join("") +
    data
  );
}

export const streamOf = (data: string, keys = "") =>
  `<<${keys}/Length ${data.length}>>\nstream\n${data}\nendstream`;
export const WORDS = "BT /F 12 Tf 50 200 Td (Page) Tj ET";
/** A font with a letter a byte, and the keys that say which letter that is. */
export const SIMPLE = `/Subtype/TrueType/FontDescriptor 8 0 R/FirstChar 32/LastChar 255/Widths[${Array(224).fill(500).join(" ")}]`;
export const WINDOWS_LETTERS = "/Encoding/WinAnsiEncoding";

export type Parts = {
  /** More keys for the catalog, the first page, its lists and the font. */
  root?: string;
  page?: string;
  lists?: string;
  font?: string;
  /** What the font is called. */
  name?: string;
  /** What the first page draws. */
  first?: string;
  code?: string;
  /** More keys for the code, such as how it is packed. */
  codeKeys?: string;
  /** What kind of letters the font has. */
  flags?: number;
  file?: string;
  fileKeys?: string;
  /** Parts of its own, from number 10 on. */
  more?: string[];
};
/** Two pages of text in a font that is in the file. */
export function uploadPaper(parts: Parts = {}) {
  const { root = "", page = "", lists = "", code = WORDS, more = [] } = parts;
  const {
    first = WORDS,
    codeKeys = "",
    flags = 32,
    name = "MadeUp",
    file = fontFile(),
    fileKeys = "",
  } = parts;
  const { font = SIMPLE + WINDOWS_LETTERS } = parts;
  const pageWith = (contents: number, own: string, ownLists: string) =>
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${contents} 0 R/Resources<</Font<</F 7 0 R>>${ownLists}>>${own}>>`;
  return writePdf([
    `<</Type/Catalog/Pages 2 0 R${root}>>`,
    "<</Type/Pages/Count 2/Kids[3 0 R 4 0 R]>>",
    pageWith(5, "", ""),
    pageWith(6, page, lists),
    streamOf(first),
    streamOf(code, codeKeys),
    `<</Type/Font/BaseFont/${name}${font}>>`,
    `<</Type/FontDescriptor/FontName/${name}/Flags ${flags}/FontBBox[0 -200 500 800]/ItalicAngle 0/Ascent 800/Descent -200/CapHeight 700/StemV 80/FontFile2 9 0 R>>`,
    streamOf(file, fileKeys),
    ...more,
  ]);
}

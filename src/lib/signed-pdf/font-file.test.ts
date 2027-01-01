import { describe, expect, test } from "vitest";
import {
  box,
  drawings,
  fontFile,
  MAC,
  SQUARE,
  TALL,
  two,
  WINDOWS,
} from "../../../convex/testUpload.setup";
import { FontFile, withoutPrograms } from "./font-file";
import { UnreadablePdf } from "./pdf-reader";

// Every font here is made up.
const head = (unit: number, mark = 0x5f0f, long = 0) =>
  two(1, 0, 1, 0, 0, 0, mark, 0x3cf5, 3, unit) +
  two(...Array(15).fill(0), long, 0);
const withTable = (name: string, table?: string) =>
  fontFile([WINDOWS], { [name]: table });
const withSquare = (square: string) =>
  fontFile([WINDOWS], {}, drawings(square));
/** A list of letters with this body. */
const withLetters = (...list: number[]) =>
  withTable("cmap", two(0, 1, 3, 1, 0, 12, ...list));
/** Reads all that is needed to draw the letter "a". */
const draw = (data: string) => {
  const file = new FontFile(data, () => {});
  const [table] = file.letterTables();
  return file.isBlank(table?.find(97) ?? 0);
};
const withPart = (lines: number, how: number) =>
  withSquare(two(lines, 50, 0, 450, 700, how, TALL, 0, 0, 0));
const OUTLINE = two(1, 50, 0, 450, 400);
/** A square, and then an outline of three points: each one is a step from the last. */
const withMore = (...steps: [x: number, y: number][]) => {
  const all = [[50, 0], [400, 0], [0, 400], [-400, 0], ...steps];
  const places = [0, 1].flatMap((i) => all.map((step) => step[i] ?? 0));
  const ends = two(2, 50, 0, 450, 400, 3, 6, 0);
  return withSquare(`${ends}${"\x01".repeat(7)}${two(...places)}\0`);
};

describe("a font file", () => {
  test("gives the drawing of a letter", () => {
    const file = new FontFile(fontFile(), () => {});
    const [table] = file.letterTables();
    expect([32, 97, 127, 0xffff].map((code) => table?.find(code))).toEqual([
      1,
      SQUARE,
      0,
      0,
    ]);
    expect([1, SQUARE, TALL].map((one) => file.isBlank(one))).toEqual([
      true,
      false,
      false,
    ]);
  });

  test.each([
    ["another start", `OTTO${fontFile().slice(4)}`],
    ["a table twice", fontFile().replace("maxp", "head")],
    ["a table that is cut off", fontFile().slice(0, -8)],
    ["no mark in its head", withTable("head", head(1000, 0x5f0e))],
    ["letters of no size", withTable("head", head(0))],
    ["an unknown way to list places", withTable("head", head(1000, 0x5f0f, 2))],
    ["the numbers of another format", withTable("maxp", two(0, 0x5000, 5))],
    [
      "more widths than letters",
      fontFile([WINDOWS], {
        hhea: two(...Array(17).fill(0), 6),
        hmtx: two(...Array(12).fill(50)),
      }),
    ],
    [
      "lines that end before they start",
      withSquare(`${two(2, 50, 0, 450, 400, 3, 1, 0)}\x37\x37\x37\x37\0\0\0\0`),
    ],
    ["points that are cut off", withSquare(`${OUTLINE}${two(3, 0)}\x01\x01`)],
    [
      "points without their places",
      withSquare(`${OUTLINE}${two(3, 0)}\x01\x01\x01\x01`),
    ],
    [
      "more points than it says",
      withSquare(`${OUTLINE}${two(3, 0)}\x39\x09${"\0".repeat(40)}`),
    ],
    ["a repeat count of zero", withSquare(`${OUTLINE}${two(0, 0)}\x39\0`)],
    ["a line count below -1", withPart(-2, 3)],
    ["a reserved bit on a part", withPart(-1, 0x2003)],
    ["two sizes on a part", withPart(-1, 3 | 8 | 64)],
    ["more lists of letters than a real font", fontFile(Array(33).fill(MAC))],
    ["letters in an unknown format", withLetters(2, 30, ...Array(20).fill(0))],
    [
      "half a group of letters",
      withLetters(4, 32, 0, 3, 2, 0, 0, 0xffff, 0, 0xffff, 1, 0, 0, 0, 0),
    ],
    [
      "groups of letters out of order",
      withLetters(
        ...[4, 32, 0, 4, 4, 1, 0],
        ...[126, 100, 0, 97, 90, 0xffa1, 0, 0, 0],
      ),
    ],
  ])("with %s is refused", (_, data) => {
    expect(() => draw(data)).toThrow(UnreadablePdf);
  });

  test("can have 32 lists of letters", () => {
    expect(draw(fontFile(Array(32).fill(MAC)))).toBe(false);
  });

  test("can have a letter near to where it says", () => {
    expect(draw(withSquare(box(400, 130)))).toBe(false);
    expect(() => draw(withSquare(box(400, 131)))).toThrow(UnreadablePdf);
  });

  test.each<[string, [number, number][]]>([
    [
      "a triangle",
      [
        [0, 0],
        [99, 0],
        [0, 99],
      ],
    ],
    [
      "a single point",
      [
        [0, 0],
        [0, 0],
        [0, 0],
      ],
    ],
  ])("can have a letter with %s in it", (_, steps) => {
    expect(draw(withMore(...steps))).toBe(false);
  });

  test.each<[string, [number, number][]]>([
    [
      "a line",
      [
        [0, 0],
        [99, 0],
        [99, 0],
      ],
    ],
    [
      "a line that is turned",
      [
        [0, 0],
        [30, 60],
        [-10, -20],
      ],
    ],
    [
      "a point very far away",
      [
        [0, 0],
        [32_767, 0],
        [0, 99],
      ],
    ],
  ])("can't have a letter with %s in it", (_, steps) => {
    expect(() => draw(withMore(...steps))).toThrow(UnreadablePdf);
  });
});

describe("a font without its programs", () => {
  const TABLES = ["fpgm", "prep", "cvt "];
  const square = box(400);
  /** A letter of lines and one made of others, both with a program this long. */
  const letters = (bytes: string, long = bytes.length) =>
    drawings(
      `${square.slice(0, 12)}${two(long)}${bytes}${square.slice(14)}`,
      two(0x23, SQUARE, 0, 0, 0x103, TALL, 0, 0, bytes.length) + bytes,
    );
  const withPrograms = (bytes: string) =>
    fontFile(
      [WINDOWS],
      Object.fromEntries(TABLES.map((name) => [name, bytes])),
      letters(bytes),
    );
  const emptied = (data: string) => withoutPrograms(data, () => {});

  test("has zeros in their place and nothing else is changed", () => {
    const font = withPrograms("made up!");
    expect(font.split("made up!")).toHaveLength(6);
    const plain = emptied(font);
    expect(plain).toBe(withPrograms("\0".repeat(8)));
    expect(emptied(plain)).toBe(plain);
  });

  test("is the same font if it has none", () => {
    expect(emptied(fontFile())).toBe(fontFile());
  });

  const made = (pair: string) =>
    fontFile([WINDOWS], {}, drawings(undefined, pair));
  const both = fontFile([WINDOWS], { fpgm: "ab", "cvt ": "abcd" });
  const entry = both.indexOf("fpgm") + 8;
  const place = both.indexOf("cvt ") + 10;
  test.each([
    [
      "a program that goes on after its letter",
      fontFile([WINDOWS], {}, letters("made up!", 9000)),
    ],
    [
      "a program that goes on after a letter made of others",
      made(two(0x103, SQUARE, 0, 0, 9000)),
    ],
    ["a letter whose parts go on after it", made(two(0x23, SQUARE, 0, 0))],
    [
      "a program in the place of another table's entry",
      both.slice(0, entry) + two(0, place, 0, 2) + both.slice(entry + 8),
    ],
  ])("can't be made from one with %s", (_, font) => {
    expect(() => emptied(font)).toThrow(UnreadablePdf);
  });
});

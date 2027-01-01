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
import { FontFile } from "./font-file";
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
/** Reads all that a viewer needs for the letter "a". */
const draw = (data: string) => {
  const file = new FontFile(data, () => {});
  const [table] = file.letterTables();
  return file.isBlank(table?.find(97) ?? 0);
};
const OUTLINE = two(1, 50, 0, 450, 400);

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
    expect(draw(withSquare(box(400, 99)))).toBe(false);
    expect(() => draw(withSquare(box(400, 101)))).toThrow(UnreadablePdf);
  });
});

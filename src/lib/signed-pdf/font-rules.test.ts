import { describe, expect, test } from "vitest";
import {
  BLANK,
  box,
  drawings,
  fontFile,
  type LetterList,
  MAC,
  PAIR,
  type Parts,
  uploadPaper as paper,
  SIMPLE,
  SQUARE,
  SYMBOLS,
  streamOf,
  TALL,
  two,
  WINDOWS,
  WINDOWS_LETTERS,
  WORDS,
} from "../../../convex/testUpload.setup";
import { cleanUpload } from "./upload-rules";

// Every font here is made up. Each one draws "Page" on the first page.
const all = (drawing: number) => () => drawing;
const withLists = (...lists: LetterList[]) => ({ file: fontFile(lists) });
const symbols = (...lists: LetterList[]) => ({
  ...withLists(...lists),
  flags: 4,
  font: SIMPLE,
});
const withTable = (name: string, table?: string) => ({
  file: fontFile([WINDOWS], { [name]: table }),
});
const withDrawings = (...own: Parameters<typeof drawings>) => ({
  file: fontFile([WINDOWS], {}, drawings(...own)),
});
/** Every letter is made of two others, which stand there in this way. */
const ofTwo = (...pair: number[]) => ({
  file: fontFile(
    [{ ...WINDOWS, letters: all(PAIR) }],
    {},
    drawings(undefined, two(...pair)),
  ),
});
/** Symbols in one list, where a second place has these letters. */
const twice = (from: number, letters: (code: number) => number) => ({
  ...SYMBOLS,
  ...{ format: 12 as const, letters: all(SQUARE) },
  ...(from < 0xf000
    ? { from, more: [{ from: 0xf000, letters }] }
    : { more: [{ from, letters }] }),
});
const simple = (keys: string) => ({ font: SIMPLE + keys });
/** A font with two bytes a letter: the number of its drawing. */
const wide = (
  letters: string,
  keys = "/CIDToGIDMap/Identity",
  encoding = "/Identity-H",
  kind = "/CIDFontType2",
) => {
  const code = `BT /F 12 Tf 50 200 Td <${letters}> Tj ET`;
  return {
    ...{ first: code, code },
    font: `/Subtype/Type0/Encoding${encoding}/DescendantFonts[10 0 R]`,
    more: [
      `<</Type/Font/Subtype${kind}/BaseFont/MadeUp/FontDescriptor 8 0 R/DW 500/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>${keys}>>`,
    ],
  };
};
const LINES = "50 0 400 400 re f";
/** A font whose letters are drawn in the PDF itself. */
const drawn = (
  drawing = `500 0 50 0 450 400 d1 ${LINES}`,
  names = "80/P 97/a 101/e 103/g",
) => ({
  font: `/Subtype/Type3/FontBBox[0 0 500 700]/FontMatrix[.001 0 0 .001 0 0]/Resources<<>>/FirstChar 80/LastChar 103/Widths[${Array(24).fill(500).join(" ")}]/Encoding<</Differences[${names}]>>/CharProcs<</P 10 0 R/a 10 0 R/e 10 0 R/g 10 0 R>>`,
  more: [streamOf(drawing)],
});

const TILE = streamOf(
  "0 0 9 9 re f",
  "/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 9 9]/XStep 9/YStep 9/Resources<<>>",
);

const look = async (parts: Parts) => {
  const made = await cleanUpload(paper(parts), "sign");
  return "problems" in made ? made.problems : [];
};

describe("the font of an uploaded PDF", () => {
  test.each<[string, Parts]>([
    ["its letters in long groups", withLists({ ...WINDOWS, format: 12 })],
    ["its letters in one list", withLists({ ...WINDOWS, format: 6 })],
    ["the same letters for a Mac", withLists(WINDOWS, MAC)],
    ["only letters for a Mac", withLists(MAC)],
    [
      "letters named as on a Mac",
      { ...withLists(WINDOWS, MAC), ...simple("/Encoding/MacRomanEncoding") },
    ],
    ["symbols", symbols(SYMBOLS)],
    ["symbols that a Mac has too", symbols(SYMBOLS, MAC)],
    ["letters made of two others", ofTwo(0x23, SQUARE, 0, 0, 0x03, TALL, 9, 9)],
    ["symbols that are in its list twice", symbols(twice(0, all(SQUARE)))],
    ["two bytes a letter", wide("00020003")],
    ["letters drawn in the PDF", drawn()],
  ])("can have %s", async (_, parts) => {
    expect(await look(parts)).toEqual([]);
  });

  const wrong = { letters: all(TALL) };
  test.each<[string, Parts]>([
    // Which drawing a letter has.
    [
      "other letters for a Mac than for Windows",
      withLists(WINDOWS, { ...MAC, ...wrong }),
    ],
    [
      "other letters in its long groups",
      withLists(WINDOWS, { ...WINDOWS, kind: 10, format: 12, ...wrong }),
    ],
    [
      "other letters for no system",
      withLists(WINDOWS, { ...WINDOWS, owner: 0, kind: 3, ...wrong }),
    ],
    [
      "other letters among its symbols",
      withLists(WINDOWS, { ...SYMBOLS, ...wrong }),
    ],
    ["other symbols in a second place", symbols(twice(0, all(TALL)))],
    ["other symbols in a later place", symbols(twice(0xf100, all(TALL)))],
    ["symbols only in a later place", symbols({ ...SYMBOLS, from: 0xf100 })],
    ["other symbols for a Mac", symbols(SYMBOLS, { ...MAC, ...wrong })],
    [
      "letters only in long groups",
      withLists({ ...WINDOWS, kind: 10, format: 12 }),
    ],
    [
      "letters only for no system",
      withLists({ ...WINDOWS, owner: 0, kind: 3 }),
    ],
    [
      "a kind of table that nobody knows",
      withLists(WINDOWS, { ...WINDOWS, kind: 7 }),
    ],
    ["symbols, and names for them", { ...symbols(SYMBOLS), font: undefined }],
    ["plain letters without their names", simple("")],
    ["both symbols and plain letters", { flags: 36 }],
    [
      "letters that the PDF names again",
      simple("/Encoding<</BaseEncoding/WinAnsiEncoding/Differences[80/Q]>>"),
    ],
    [
      "no drawing for a letter",
      withLists({ ...WINDOWS, letters: (code) => (code === 97 ? 0 : SQUARE) }),
    ],
    [
      "a blank for a letter that another table draws",
      withLists({ ...WINDOWS, letters: all(BLANK) }, MAC),
    ],
    [
      "fewer letters than it uses",
      {
        font: `${SIMPLE.replace("LastChar 255", "LastChar 99")}${WINDOWS_LETTERS}`,
      },
    ],
    [
      "no widths in the PDF",
      { font: `${SIMPLE.replace("/Widths", "/Other")}${WINDOWS_LETTERS}` },
    ],
    ["a code that stands for no letter", { code: "BT /F 12 Tf <81> Tj ET" }],
    ["a code that it lacks", { code: "BT /F 12 Tf <80> Tj ET" }],
    // The file itself.
    [
      "a list for a Mac with another length than it has",
      withLists(WINDOWS, { ...MAC, length: 0 }),
    ],
    [
      "one list with another length than it has",
      withLists({ ...WINDOWS, format: 6, length: 0 }),
    ],
    [
      "long groups with another length than they have",
      withLists({ ...WINDOWS, format: 12, length: 0 }),
    ],
    ["no list of letters", withTable("cmap")],
    ["no widths", withTable("hmtx")],
    ["too few widths", withTable("hmtx", two(500, 0))],
    ["no drawings", withTable("glyf")],
    ["drawings that are cut off", withTable("glyf", box(600))],
    ["drawings out of order", withTable("loca", two(0, 9, 3, 20, 30, 40))],
    ["no number of drawings", withTable("maxp", two(1, 0, 0))],
    ["a second way to draw its letters", withTable("sbix", two(1, 0))],
    ["letters as another format draws them", withTable("CFF ", two(1, 0))],
    [
      "a letter with fewer points than it says",
      withDrawings(two(1, 50, 0, 450, 400, 99, 0)),
    ],
    [
      "a letter with its lines out of order",
      withDrawings(two(2, 50, 0, 450, 400, 3, 2, 0)),
    ],
    [
      "a letter that starts far from where its width says",
      withDrawings(box(400, 150)),
    ],
    [
      "a letter made of others that hold on to its points",
      ofTwo(0x21, SQUARE, 0, 0, 0x03, TALL, 0, 0),
    ],
    [
      "a letter made of others that move with their size",
      ofTwo(0x23, SQUARE, 0, 0, 0x80b, TALL, 300, 300, 0x2000),
    ],
    ["a letter made of itself", ofTwo(0x23, PAIR, 0, 0, 0x03, TALL, 0, 0)],
    ["a letter made of one it lacks", ofTwo(0x03, 99, 0, 0)],
    // Two bytes a letter.
    ["a wide letter that it lacks", wide("0063")],
    ["wide letters with a list of their own", wide("0002", "")],
    [
      "wide letters in another order",
      wide("0002", "/CIDToGIDMap/Identity", "/Identity-V"),
    ],
    [
      "wide letters of another format",
      wide("0002", "/CIDToGIDMap/Identity", "/Identity-H", "/CIDFontType0"),
    ],
    // Drawn letters.
    [
      "drawn letters that are written as lines",
      { ...drawn(), code: WORDS.replace("BT", "BT 1 Tr") },
    ],
    [
      "drawn letters that are filled with a pattern",
      {
        ...drawn(),
        lists: "/Pattern<</P 11 0 R>>",
        code: `/Pattern cs /P scn ${WORDS}`,
        more: [...drawn().more, TILE],
      },
    ],
    ["a drawn letter that isn't there", drawn(undefined, "80/P 97/a 101/e")],
    ["a drawn letter without its size", drawn(LINES)],
    ["a drawn letter with only its width", drawn(`500 0 d0 ${LINES}`)],
    [
      "a drawn letter that starts with something else",
      drawn(`500 0 50 0 450 400 cm ${LINES}`),
    ],
    ["an empty drawn letter", drawn("")],
    [
      "a drawn letter with another width than the list",
      drawn(`400 0 50 0 450 400 d1 ${LINES}`),
    ],
    [
      "a drawn letter outside its size",
      drawn(`500 0 50 0 450 400 d1 50 0 400 600 re f`),
    ],
    [
      "a drawn letter with a flat shape",
      drawn("500 0 50 0 450 400 d1 50 0 m 450 0 l f"),
    ],
    [
      "a drawn letter in a color",
      drawn(`500 0 50 0 450 400 d1 100 g ${LINES}`),
    ],
  ])("can't have %s", async (_, parts) => {
    expect((await look(parts)).map(({ code }) => code)).toEqual(["font"]);
  });

  test("can't have half a letter in a text", async () => {
    const [found] = await look(wide("000200"));
    expect(found?.code).toBe("unreadable");
  });
});

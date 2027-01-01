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
} from "../../../convex/testUpload.setup";
import { cleanOriginal } from "./clean-original";
import { cleanUpload } from "./upload-rules";

// Every font here is made up. Each one writes the same line on both pages.
type Row = [name: string, parts: Parts];
const LINE = "BT /F 24 Tf 20 60 Td (Line 1 of 9) Tj ET";
const withLine = (code: string): Parts => ({ first: code, code });

const look = async (parts: Parts) => {
  const made = await cleanUpload(paper(parts), "sign");
  return "problems" in made ? made.problems.map(({ code }) => code) : [];
};
const expectEach = (codes: string[], rows: Row[]) =>
  test.each(rows)("%s", async (_, parts) => {
    expect(await look({ ...withLine(LINE), ...parts })).toEqual(codes);
  });

/** Writes numbers over a part of a table. */
const put = (table: string, at: number, ...numbers: number[]) =>
  table.slice(0, at) + two(...numbers) + table.slice(at + 2 * numbers.length);
/** A table of a finished font. */
function tableOf(name: string, font = fontFile()) {
  const entry = font.indexOf(name);
  const [start = 0, length = 0] = [8, 12].map((at) =>
    Buffer.from(font, "latin1").readUInt32BE(entry + at),
  );
  return font.slice(start, start + length);
}
/** A font that says that one of its tables is after its end. */
function without(name: string) {
  const font = fontFile();
  return { file: put(font, font.indexOf(name) + 8, 0, font.length + 5000) };
}

const withLists = (...lists: LetterList[]) => ({ file: fontFile(lists) });
const symbols = (...lists: LetterList[]) => ({
  ...withLists(...lists),
  flags: 4,
  font: SIMPLE,
});
const withTables = (tables: Record<string, string>) => ({
  file: fontFile([WINDOWS], tables),
});
/** A table with these numbers in one place. */
const withNumbers = (name: string, at: number, ...numbers: number[]) =>
  withTables({ [name]: put(tableOf(name), at, ...numbers) });
const withSquare = (square: string) => ({
  file: fontFile([WINDOWS], {}, drawings(square)),
});
/** Every letter is made of one other, which stands there in this way. */
const ofOne = (...numbers: number[]) => ({
  file: fontFile(
    [{ ...WINDOWS, letters: () => PAIR }],
    {},
    drawings(undefined, two(...numbers)),
  ),
});
const named = (names: string) => ({
  font: `${SIMPLE}/Encoding<</Type/Encoding${names}/Differences[49/nine]>>`,
});

/** Another drawing for the 1 only. */
const otherOne = (code: number) =>
  code === 49 ? TALL : code === 32 ? BLANK : SQUARE;
const only = (letter: number, drawing: number) => (code: number) =>
  code === letter ? drawing : 0;
const but = (letter: number) => (code: number) =>
  code === letter ? 0 : code === 32 ? BLANK : SQUARE;
/** Symbols that are in their list in two places. */
const twice = (low: LetterList["letters"], high: LetterList["letters"]) => ({
  ...symbols({
    ...SYMBOLS,
    from: 0,
    letters: low,
    more: high && [{ from: 0xf000, letters: high }],
  }),
});

const wide = (
  letters: string,
  { keys = "/DW 556", order = "Identity", ...parts }: Parts & WideKeys = {},
): Parts => ({
  ...withLine(`BT /F 24 Tf 20 60 Td <${letters}> Tj ET`),
  font: "/Subtype/Type0/Encoding/Identity-H/DescendantFonts[10 0 R]",
  more: [
    `<</Type/Font/Subtype/CIDFontType2/BaseFont/${parts.name ?? "MadeUp"}/FontDescriptor 8 0 R/CIDSystemInfo<</Registry(Adobe)/Ordering(${order})/Supplement 0>>/CIDToGIDMap/Identity${keys}>>`,
  ],
  ...parts,
});
type WideKeys = { keys?: string; order?: string };

const DRAWN = "BT /F 60 Tf 20 20 Td (a) Tj ET";
const SHAPE = "0 0 1000 1000 re f";
const SIZE = "1000 0 0 0 1000 1000 d1";
/** A font whose only letter is drawn in the PDF itself. */
const drawn = (
  drawing = `${SIZE} ${SHAPE}`,
  { matrix = ".001 0 0 .001 0 0", size = "0 0 1000 1000", width = 1000 } = {},
  code = DRAWN,
): Parts => ({
  ...withLine(code),
  font: `/Subtype/Type3/FontBBox[${size}]/FontMatrix[${matrix}]/FirstChar 97/LastChar 97/Widths[${width}]/Encoding<</Type/Encoding/Differences[97/a]>>/CharProcs<</a 10 0 R>>/Resources<<>>`,
  more: [streamOf(drawing)],
});

const NAMES = [
  ...["Symbol", "ZapfDingbats", "Wingdings", "Arial", "Wingdings-Regular"],
  "ABCDEF+Symbol",
];

describe("an uploaded PDF can have a font", () => {
  const square = box(400);
  const maxp = tableOf("maxp");
  // A program that gives each of the four points a new height.
  const MOVES = [177, 0, 18_609, 256, 18_609, 512, 18_609, 768, 18_432];
  const program = (commands: number[]) =>
    `${square.slice(0, 12)}${two(2 * commands.length, ...commands)}${square.slice(14)}`;
  expectEach(
    [],
    [
      // Its lists.
      ["with the blank in a low place", twice(only(32, BLANK), but(32))],
      ["with the 1 in a low place", twice(only(49, SQUARE), but(49))],
      ["of symbols", symbols(SYMBOLS)],
      ["of symbols with a list for a Mac only", symbols(MAC)],
      ["of symbols with plain lists", symbols(MAC, WINDOWS)],
      ["of plain letters with a list of symbols", withLists(MAC, SYMBOLS)],
      ...([0, 65_000, 16] as const).map(
        (length): Row => [
          `with a list that says it is ${length} long`,
          withLists({ ...WINDOWS, length }),
        ],
      ),
      ["with a list without its search numbers", withNumbers("cmap", 20, 0)],
      [
        "with two lists, where the last one says it is 0 long",
        withLists(MAC, { ...WINDOWS, length: 0 }),
      ],
      ...([12, 0, 6] as const).map(
        (format): Row => [
          `with a list in format ${format}`,
          withLists({ ...WINDOWS, format }),
        ],
      ),
      // Its drawings.
      ["with a letter 80 units from its start", withSquare(box(400, 130))],
      [
        "with a letter that says it is empty",
        withSquare(put(square, 2, 50, 0, 50, 0)),
      ],
      [
        "with a letter that says it is less high",
        withSquare(put(square, 2, 50, 0, 450, 200)),
      ],
      ["with a letter without lines", withSquare(two(0, 0, 0, 0, 0, 0))],
      ["that says it is empty", withNumbers("head", 36, 0, 0, 0, 0)],
      [
        "with a smaller letter in another one",
        ofOne(0x000b, SQUARE, 600, 1000, 0x2000),
      ],
      [
        "with a smaller letter in its own place",
        ofOne(0x100b, SQUARE, 600, 1000, 0x2000),
      ],
      ["with the width of another letter", ofOne(0x203, SQUARE, 0, 0)],
      [
        "with a letter that is turned around",
        ofOne(0x100b, SQUARE, 1200, 0, -0x4000),
      ],
      ["with programs for a letter", withSquare(program(MOVES))],
      [
        "with zeros for a letter's programs",
        withSquare(program(MOVES.map(() => 0))),
      ],
      // Its other tables.
      [
        "without its highest numbers",
        withTables({ maxp: maxp.slice(0, 6).padEnd(maxp.length, "\0") }),
      ],
      [
        "with only its number of drawings",
        withTables({ maxp: maxp.slice(0, 6) }),
      ],
      [
        "with names for letters that nobody can read",
        withTables({ post: two(2, 0) + "\xff".repeat(40) }),
      ],
      [
        "with facts that nobody can read",
        withTables({ "OS/2": "\xff".repeat(20) }),
      ],
      [
        "with a name that nobody can read",
        withTables({ name: "\xff".repeat(20) }),
      ],
      ["with a line height of version 0", withNumbers("hhea", 0, 0, 0)],
      ["with a start of version 0", withNumbers("head", 0, 0, 0)],
      ["with drawings of kind 5", withNumbers("head", 52, 5)],
      ["with widths of kind 5", withNumbers("hhea", 32, 5)],
      [
        "with programs that do nothing",
        withTables({
          "cvt ": "\x01",
          fpgm: "\x2d".repeat(9),
          prep: "\xff".repeat(9),
        }),
      ],
      [
        "with all marks set",
        withTables({
          head: put(put(tableOf("head"), 16, 0xffff), 44, 0xffff),
        }),
      ],
      ...NAMES.flatMap((name): Row[] => [
        [`called ${name}`, { name }],
        [`of symbols, called ${name}`, { ...symbols(SYMBOLS), name }],
      ]),
      // Two bytes a letter.
      ["with two bytes a letter", wide("000200030002")],
      ["with a letter it lacks", wide("000200000002")],
      [
        "with a drawing for letters it lacks",
        wide("000200000000", {
          file: fontFile([WINDOWS], {}, [box(700), ...drawings().slice(1)]),
        }),
      ],
      ...["Japan1", "Korea1", "GB1", "CNS1", "UCS"].map(
        (order): Row => [`in the order ${order}`, wide("00020003", { order })],
      ),
      [
        "with two bytes a letter and no list",
        wide("00020003", { file: fontFile([WINDOWS], { cmap: undefined }) }),
      ],
      [
        "with two bytes a letter and a list that nobody can read",
        wide("00020003", {
          file: fontFile([WINDOWS], { cmap: "\xff".repeat(30) }),
        }),
      ],
      [
        "with two bytes a letter, called Wingdings",
        wide("0002", { name: "Wingdings" }),
      ],
      [
        "with two bytes a letter, called Symbol",
        wide("0002", { name: "Symbol", flags: 4 }),
      ],
      ["with all its letters in order", wide("0001000200030004")],
      [
        "with two bytes a letter and space between words",
        {
          ...wide(""),
          ...withLine("BT /F 24 Tf 60 Tw 20 60 Td <000200010003> Tj ET"),
        },
      ],
      [
        "with other widths in the PDF",
        wide("00020003", { keys: "/DW 100/W[0[900 900 900]]" }),
      ],
      ["with no width in the PDF", wide("00020003", { keys: "/DW 0" })],
      ["without widths in the PDF", wide("00020003", { keys: "" })],
      // Letters that the PDF draws.
      ["that is drawn in the PDF", drawn()],
      [
        "that is drawn in its full size",
        drawn("1 0 0 0 0 0 d1 0 0 1 1 re f", {
          matrix: "1 0 0 1 0 0",
          size: "0 0 1 1",
          width: 1,
        }),
      ],
      [
        "that is drawn from the other corner",
        drawn("1 0 1 1 0 0 d1 0 0 1 1 re f", {
          matrix: "1 0 0 1 0 0",
          size: "0 0 1 1",
          width: 1,
        }),
      ],
      ...["0 0 0 0", "0 0 1 1", "5000 5000 6000 6000"].map(
        (size): Row => [
          `that is drawn and says its size is ${size}`,
          drawn(undefined, { size }),
        ],
      ),
      [
        "that is drawn upside down",
        drawn(
          undefined,
          { matrix: "-.001 0 0 -.001 0 0" },
          "BT /F 60 Tf 80 80 Td (a) Tj ET",
        ),
      ],
      [
        "that is drawn to the side",
        drawn(
          undefined,
          { matrix: "0 .001 -.001 0 0 0" },
          "BT /F 60 Tf 80 20 Td (a) Tj ET",
        ),
      ],
      ["that is drawn twice", drawn(`${SIZE} ${SHAPE} ${SHAPE}*`)],
      [
        "that is drawn in another place",
        drawn(undefined, { matrix: ".001 0 0 .001 1 0" }),
      ],
      [
        "that is drawn and goes up",
        drawn(
          `1000 500 0 0 1000 1000 d1 ${SHAPE}`,
          {},
          "BT /F 40 Tf 20 20 Td (aa) Tj ET",
        ),
      ],
      [
        "that is drawn with its size in the text",
        drawn(undefined, {}, "BT /F 0 Tf 60 0 0 60 20 20 Tm (a) Tj ET"),
      ],
    ],
  );
});

describe("an uploaded PDF can't have a font", () => {
  const plain = WINDOWS_LETTERS.replace("/Encoding", "/BaseEncoding");
  const lists: [string, LetterList][] = [
    ["for a Mac", { ...MAC, letters: otherOne }],
    ["among its symbols", { ...SYMBOLS, letters: otherOne }],
    ["for no system", { ...WINDOWS, owner: 0, kind: 3, letters: otherOne }],
  ];
  // A curve that goes around once, far to the right of the letter.
  const far =
    two(2, 50, 0, 450, 400, 3, 7, 0) +
    "\x01".repeat(8) +
    two(0, 32_767, 32_767, 2, 50, 0, 400, 0) +
    two(0, 0, 0, 0, 0, 400, 0, -400);
  const broken = "\0\x01\0\0made up";
  expectEach(
    ["font"],
    [
      // Which drawing a letter has.
      ...lists.flatMap(([where, list]): Row[] => [
        [`with another 1 ${where}`, withLists(list, WINDOWS)],
        [
          `of symbols with another 1 ${where}`,
          { ...withLists(list, WINDOWS), flags: 4 },
        ],
        [
          `of symbols without names with another 1 ${where}`,
          symbols(list, WINDOWS),
        ],
      ]),
      ["of symbols with a new name for the 1", { ...named(""), flags: 4 }],
      [
        "of symbols with plain names and a new one for the 1",
        { ...named(plain), flags: 4 },
      ],
      [
        "of both kinds with a new name for the 1",
        { ...named(plain), flags: 36 },
      ],
      ["with another 1 in a low place", twice(only(49, TALL), but(0))],
      [
        "with another 1 in a later place",
        symbols({
          ...SYMBOLS,
          more: [{ from: 0xf100, letters: only(49, TALL) }],
        }),
      ],
      ["of symbols with a list for Windows only", symbols(WINDOWS)],
      [
        "with only a list for a Mac that says it is 0 long",
        {
          ...withLists({ ...MAC, length: 0 }),
          font: `${SIMPLE}/Encoding/MacRomanEncoding`,
        },
      ],
      [
        "with a list in format 12 that says it is 0 long",
        withLists({ ...WINDOWS, format: 12, length: 0 }),
      ],
      // The file itself.
      ["that isn't one, called Arial", { file: broken, name: "ABCDEF+Arial" }],
      ...["Symbol", "ZapfDingbats"].map(
        (name): Row => [
          `that isn't one, called ${name}`,
          { file: broken, name, flags: 4, font: SIMPLE },
        ],
      ),
      ...["glyf", "loca", "head", "hmtx", "cmap"].map(
        (name): Row => [`with its table ${name} after its end`, without(name)],
      ),
      ["with a letter that is too wide", withSquare(far)],
      // Letters that the PDF draws.
      ["that is drawn in white", drawn(`${SIZE} 1 g ${SHAPE}`)],
      ["that is drawn with only its width", drawn(`1000 0 d0 1 g ${SHAPE}`)],
      ["that is drawn without its size", drawn(SHAPE)],
      [
        "that is drawn larger than it says",
        drawn(`1000 0 0 0 10 10 d1 ${SHAPE}`),
      ],
      [
        "that is drawn without a shape",
        drawn("1000 0 1000 1000 0 0 d1 0 0 m f"),
      ],
      [
        "that is drawn and not filled",
        drawn("1000 0 0 0 1000 1000 d1 0 0 500 1000 re"),
      ],
      [
        "that is drawn with a curve",
        drawn(`${SIZE} 0 0 0 1000 1000 1000 c 1000 0 l f`),
      ],
      ...[
        ["with lines", `0 g 1 G ${DRAWN.replace("BT", "BT 1 Tr")}`],
        ["filled and with lines", `1 g 0 G ${DRAWN.replace("BT", "BT 2 Tr")}`],
      ].map(
        ([how, code]): Row => [
          `that is drawn, ${how}`,
          drawn(undefined, {}, code),
        ],
      ),
      [
        "that is drawn, in a shading",
        {
          ...drawn(),
          code: `/Pattern cs /P scn ${DRAWN}`,
          lists:
            "/Pattern<</P<</PatternType 2/Shading<</ShadingType 2/ColorSpace/DeviceGray/Coords[0 0 300 0]/Extend[true true]/Function<</FunctionType 2/Domain[0 1]/N 1/C0[0]/C1[1]>>>>>>>>",
        },
      ],
    ],
  );
  expectEach(
    ["hidden"],
    [
      [
        "that is drawn, but not shown",
        drawn(undefined, {}, DRAWN.replace("BT", "BT 3 Tr")),
      ],
    ],
  );
});

describe("the programs in a font", () => {
  const square = box(400);
  const withPrograms = (bytes: string, long = bytes.length) =>
    paper({
      file: fontFile(
        [WINDOWS],
        { fpgm: bytes, prep: bytes, "cvt ": bytes },
        drawings(
          `${square.slice(0, 12)}${two(long)}${bytes}${square.slice(14)}`,
        ),
      ),
    });
  const [some, none] = [withPrograms("made up!"), withPrograms("\0".repeat(8))];
  const cleaned = async (file: Uint8Array) => {
    const made = await cleanUpload(file, "sign");
    if ("problems" in made) throw new Error("The file is refused.");
    return made;
  };

  test("are emptied in an upload", async () => {
    const made = await cleaned(some);
    expect(made.sha256).toBe((await cleaned(none)).sha256);
    expect((await cleaned(made.bytes)).sha256).toBe(made.sha256);
  });

  test("stay in a document that isn't an upload", async () => {
    const [one, other] = [await cleanOriginal(some), await cleanOriginal(none)];
    expect(one.sha256).not.toBe(other.sha256);
  });

  test("end inside their letter", async () => {
    const made = await cleanUpload(withPrograms("made up!", 9000), "sign");
    expect(made).toMatchObject({ problems: [{ code: "font" }] });
  });
});

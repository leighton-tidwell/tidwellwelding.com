import { deflateSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import {
  type Parts,
  uploadPaper as paper,
  streamOf,
  two,
} from "../../../convex/testUpload.setup";
import { cleanUpload } from "./upload-rules";

// Every PDF here is made up. A test is called after what its second page draws, or
// says it in words where several pages draw the same with other parts.
type Row = [name: string, parts?: Parts];
const ONE = "BT /F 24 Tf 20 60 Td (One line) Tj ET";
const TWO = "BT /F 24 Tf 20 20 Td (Another line) Tj ET";
const WORD = "BT /F 24 Tf 20 20 Td (Line) Tj ET";
const BOTH = `${ONE} ${TWO}`;

const look = async (parts: Parts) => {
  const made = await cleanUpload(paper(parts), "sign");
  return "problems" in made ? made.problems.map(({ code }) => code) : [];
};
const expectEach = (codes: string[], rows: Row[]) =>
  test.each(rows)("%s", async (code, parts = {}) => {
    expect(await look({ code, ...parts })).toEqual(codes);
  });

const colors = (space: string) => ({ lists: `/ColorSpace<</C ${space}>>` });
/** The second line in a color of its own. */
const colored = (space: string, numbers: string) => ({
  ...colors(space),
  code: `${ONE} /C cs ${numbers} scn ${TWO}`,
});
/** The change from one color to another. */
const change = (from: string | number, to: string | number, keys = "/N 1") =>
  `<</FunctionType 2/Domain[0 1]/C0[${from}]/C1[${to}]${keys}>>`;
const steps = (bound: number) =>
  `<</FunctionType 3/Domain[0 1]/Bounds[${bound}]/Encode[0 1 0 1]/Functions[${change(0, 0)}${change(1, 1)}]>>`;
const ink = (by: string, name = "Ink", base = "Gray") =>
  `[/Separation/${name}/Device${base} ${by}]`;
const inks = (names: string, by = change(1, 0)) =>
  `[/DeviceN[${names}]/DeviceGray ${by}]`;
const numbered = (count: number) =>
  Array.from({ length: count }, (_, i) => `/I${i}`).join("");
const white = "/WhitePoint[.9505 1 1.089]";

const ON = "/Extend[true true]";
const shade = (coords: string, keys = ON, by = change(1, 1), type = 2) =>
  `<</ShadingType ${type}/ColorSpace/DeviceGray/Coords[${coords}]/Function ${by}${keys}>>`;
const shaded = (...own: Parameters<typeof shade>) => ({
  code: `${BOTH} /S sh`,
  lists: `/Shading<</S ${shade(...own)}>>`,
});
const patternOf = (...own: Parameters<typeof shade>) =>
  `/Pattern<</P<</PatternType 2/Shading ${shade(...own)}>>>>`;
const shadedText = (...own: Parameters<typeof shade>) => ({
  code: `${ONE} /Pattern cs /P scn ${TWO}`,
  lists: patternOf(...own),
});
const tileOf = (code: string, keys: string) =>
  streamOf(
    code,
    `/PatternType 1/PaintType 1/TilingType 1/Resources<<>>${keys}`,
  );
const tiled = (code: string, keys: string) => ({
  code: `${BOTH} /Pattern cs /P scn 0 0 300 120 re f`,
  lists: "/Pattern<</P 10 0 R>>",
  more: [tileOf(code, keys)],
});

const BOX = "/BBox[0 0 300 120]";
const formOf = (code: string, keys: string) =>
  streamOf(code, `/Type/XObject/Subtype/Form${keys}`);
const withForm = (code: string, keys = BOX, lists = "") => ({
  lists: "/XObject<</X 10 0 R>>",
  more: [formOf(code, `/Resources<</Font<</F 7 0 R>>${lists}>>${keys}`)],
});
const inForm = (...own: Parameters<typeof withForm>) => ({
  code: `/X Do ${ONE}`,
  ...withForm(...own),
});
/** A form in a form, which has these lists. */
const formInForm = (lists: string) => ({
  code: `${ONE} /X Do`,
  lists: "/XObject<</X 10 0 R/Y 11 0 R>>",
  more: [
    formOf("/Y Do", BOX + lists),
    formOf(TWO, `${BOX}/Resources<</Font<</F 7 0 R>>>>`),
  ],
});
const state = (keys: string) => ({ lists: `/ExtGState<</G<<${keys}>>>>` });

const four = (number: number) => two(Math.floor(number / 65_536), number);
const withProfile = (data: string) => ({
  ...colors("[/ICCBased 10 0 R]"),
  code: `/C cs 0 sc ${ONE}`,
  more: [streamOf(data, "/N 1/Alternate/DeviceGray")],
});
/** A small profile for grays, which go from dark to light in this way. */
function profile(...curve: number[]) {
  const point = [63_190, 65_536, 54_061].map(four).join("");
  const tags = [
    ["wtpt", `XYZ \0\0\0\0${point}`],
    ["kTRC", `curv\0\0\0\0${four(curve.length)}${two(...curve)}`],
    ["desc", `desc\0\0\0\0${four(2)}x${"\0".repeat(83)}`],
    ["cprt", "text\0\0\0\0x\0\0\0"],
  ] as const;
  let at = 132 + 12 * tags.length;
  const places = tags.map(([name, { length }]) => {
    at += length;
    return name + four(at - length) + four(length);
  });
  const date = two(2027, 1, 1, 0, 0, 0);
  const start = `${four(at)}\0\0\0\0${four(0x02400000)}mntrGRAYXYZ ${date}acsp`;
  const head = (start + "\0".repeat(28) + point).padEnd(128, "\0");
  const data = tags.map(([, tag]) => tag).join("");
  return head + four(tags.length) + places.join("") + data;
}

describe("an uploaded PDF can draw", () => {
  const SIDE = "/BBox[0 0 50 50]";
  const square = "1 g 0 0 50 50 re f";
  expectEach(
    [],
    [
      [ONE],
      [`${ONE} q .85 0 0 .85 0 0 cm 20 20 .24 .24 re f Q`],
      // Colors.
      ["a profile that is light", withProfile(profile(65_535, 65_535))],
      ["a profile from dark to light", withProfile(profile(0, 65_535))],
      ["an empty profile", withProfile(`${"\0".repeat(16)}GRAY${four(0)}`)],
      [`${ONE} 1 g ${TWO}`],
      [`${ONE} 1 g /C cs 0 0 0 1 scn ${TWO}`, colors("/DeviceCMYK")],
      [`${ONE} 1 1 1 1 k ${TWO}`],
      ["a color from a list", colored("[/Indexed/DeviceGray 1<ff00>]", "1")],
      // The size and place of letters.
      [`${ONE} BT /F 0 Tf 24 0 0 24 20 20 Tm (Another line) Tj ET`],
      [`${ONE} BT /F -24 Tf -1 0 0 -1 20 20 Tm (Another line) Tj ET`],
      [`${ONE} BT /F 24 Tf 0 Tz 20 20 Td (Another line) Tj ET`],
      [`${ONE} BT /F 24 Tf -100 Tz 280 20 Td (Another line) Tj ET`],
      [`${ONE} BT /F 24 Tf 20 20 Td <4c 69 6e 65> Tj ET`],
      [`${ONE} BT /F 24 Tf 50 Tw 20 20 Td (A A) Tj ET`],
      [`${ONE} BT /F 24 Tf 20 TL 20 40 Td 3 2 (One) " (Two) ' ET`],
      ["BT /F 24 Tf 20 60 Td [(One) -99999 99999 ( line)] TJ ET"],
      [
        "a long text with less space between its words",
        {
          code: `${ONE} BT /F 24 Tf -27.8 Tw 20 20 Td (${" ".repeat(32_800)}Line) Tj ET`,
        },
      ],
      [
        "a long text with less space between its letters",
        {
          code: `${ONE} BT /F 24 Tf -6.672 Tc 20 20 Td (${" ".repeat(32_800)}) Tj 0 Tc (Line) Tj ET`,
        },
      ],
      [
        "text at a place with many digits",
        {
          code: `${ONE} BT /F 24 Tf 20 20.${"0".repeat(300)}9 Td (Another line) Tj ET`,
        },
      ],
      // What stands between commands.
      ["text after a note", { code: `${ONE} %x\r${TWO}` }],
      [
        "text with zeros for spaces",
        { code: `${ONE}\0${WORD.replaceAll(" ", "\0")}` },
      ],
      [
        "text with new pages for spaces",
        { code: `${ONE}\f${WORD.replaceAll(" ", "\f")}` },
      ],
      [BOTH],
      // Shapes.
      [`q 0 0 m W n ${TWO} Q ${ONE}`],
      [`${BOTH} 1 g 0 0 m 1 0 l 1 1 l h 300 0 l 300 120 l f`],
      [`${ONE} 1 g -999999 -999999 999999 999999 re f 0 g ${TWO}`],
      // Shadings and tiles.
      ["text in two colors", shadedText("0 0 300 0", ON, change(0, 1))],
      ["text in a shading", shadedText("0 0 100 0", "", change(0, 0))],
      ["a shading to one side", shaded("150 0 151 0", "/Extend[true false]")],
      [
        "a shading between two circles",
        shaded("50 20 5 250 20 20", ON, undefined, 3),
      ],
      ["tiles with space between", tiled(square, `${SIDE}/XStep 100/YStep 50`)],
      ["tiles to the left", tiled(square, `${SIDE}/XStep -100/YStep -50`)],
      [
        "one long tile",
        tiled(
          "1 g 0 0 1000 50 re f",
          "/BBox[0 0 1000 50]/XStep 5000/YStep 120/Matrix[1 0 0 1 -500 0]",
        ),
      ],
      [
        "tiles that lie on each other",
        tiled(
          `${square} 0 g 50 0 50 50 re f`,
          "/BBox[0 0 100 50]/XStep 50/YStep 50",
        ),
      ],
      [
        "very small tiles",
        tiled("1 g 0 0 1 1 re f", "/BBox[0 0 .01 .01]/XStep .01/YStep .01"),
      ],
      [
        "tiles from the other corner",
        tiled(square, "/BBox[50 50 0 0]/XStep 50/YStep 50"),
      ],
      [
        "text in tiles",
        {
          ...tiled("0 g 0 0 50 50 re f", `${SIDE}/XStep 50/YStep 50`),
          code: `${ONE} /Pattern cs /P scn ${TWO}`,
        },
      ],
      // Forms, marks and states.
      ["a form from the other corner", inForm(TWO, "/BBox[300 120 0 0]")],
      ["a form without a size", inForm(TWO, "/BBox[0 0 0 0]")],
      [`1 g /X Do 0 g ${ONE}`, withForm(TWO)],
      [
        `/OC /X BDC ${TWO} EMC ${ONE}`,
        { lists: "/Properties<</X<</Name(x)>>>>" },
      ],
      [`/OC <</Type/OCG/Name(x)>> BDC ${TWO} EMC ${ONE}`],
      [`/OC <</Type/OCMD/OCGs[]/P/AllOff>> BDC ${TWO} EMC ${ONE}`],
      [`EMC EMC ${TWO} ${ONE}`],
      [
        `${ONE} /G gs ${TWO}`,
        state("/HT/Default/SA true/FL 100/SM 1/BG2/Default/TR/Identity"),
      ],
      ["text on a turned page", { code: BOTH, page: "/Rotate 180" }],
    ],
  );
});

describe("an uploaded PDF can't draw", () => {
  const at = (place: string) =>
    `${ONE} BT /F 24 Tf ${place} Td (Another line) Tj ET`;
  const cut = (shape: string) => `q ${shape} W n ${TWO} Q ${ONE}`;
  const small = ".001 0 0 .001 0 0 cm ";
  const large = "1000 0 0 1000 0 0 cm ";
  const pattern = "/Pattern cs /P scn BT /F 24 Tf 0 20 Td (Line) Tj ET";
  const changing = patternOf("0 0 300 0", ON, steps(0.5));
  const moved = `q 1 0 0 1 150 0 cm /X Do Q ${ONE}`;
  expectEach(
    ["unreadable"],
    [
      // Numbers and commands.
      ...[
        ...["20 2-500", "20 --20", "20 20.0.900", "20 +-20"],
        ...["20 2e3", "20 20-", "20 .", "20 - 20"],
      ].map((place): Row => [at(place)]),
      ["BT /F 24 Tf 20 60 Td (One) Tj 20 Td (line) Tj ET"],
      ["BT /F 24 Tf 9 900 20 60 Td (One line) Tj ET"],
      ["BT /F 24 Tf 20 60 Td (One) Tj XX 300 0 Td (line) Tj ET"],
      ["BT /F 24 Tf 20 60 Td (One)Tj 0 -40 TdX (line)Tj ET"],
      ["/F 24 Tf 1 0 0 1 20 60 Tm (One line) Tj"],
      ["BT /F 24 Tf 20 60 Td (One) Tj BT 20 20 Td (line) Tj ET"],
      // Forms.
      ["a form that its form doesn't list", formInForm("/Resources<<>>")],
      ["a form in a form without lists", formInForm("")],
      [
        "a form without a size on the page",
        inForm(TWO, `${BOX}/Matrix[0 0 0 0 0 0]`),
      ],
      [`3 Tr 50 Tz /X Do 0 Tr 100 Tz ${ONE}`, withForm(TWO)],
      [
        "a form with a shading",
        { ...withForm(pattern, BOX, changing), code: moved },
      ],
      [
        "a form with a shading and a place of its own",
        inForm(pattern, `${BOX}/Matrix[1 0 0 1 150 0]`, changing),
      ],
      [
        "a form with tiles",
        {
          code: `q 1 0 0 1 50 0 cm /X Do Q ${ONE}`,
          lists: "/XObject<</X 10 0 R>>",
          more: [
            ...withForm(
              `${TWO} /Pattern cs /P scn 0 0 300 50 re f`,
              BOX,
              "/Pattern<</P 11 0 R>>",
            ).more,
            tileOf("1 g 0 0 150 120 re f", `${BOX}/XStep 300/YStep 120`),
          ],
        },
      ],
      [`${ONE} /G gs 20 10 m 200 10 l S`, state("/LW 20/D[[1 5]0]/ML 1/LC 1")],
      [`/G gs ${ONE}`],
      // Inks.
      [
        `0 g ${ONE}`,
        {
          lists: `/ColorSpace<</DefaultGray${ink(change(1, 1))}>>`,
        },
      ],
      [
        "a first line in all inks",
        { ...colors(ink(change(1, 1), "All")), code: `/C cs 1 scn ${ONE}` },
      ],
      [
        "a first line in black ink",
        { ...colors(ink(change(1, 1), "Black")), code: `/C cs 1 scn ${ONE}` },
      ],
      ["the ink Black", colored(ink(change(1, 1), "Black"), "1")],
      ["the ink All", colored(ink(change(1, 1), "All"), "1")],
      ["the ink None", colored(ink(change(0, 0), "None"), "1")],
      ["the ink Cyan", colored(ink(change(1, 1), "Cyan"), "1")],
      ["an ink above 1", colored(ink(change(1, 0)), "9")],
      ["an ink below 0", colored(ink(change(1, 0)), "-9")],
      [
        "an ink made of four colors",
        colored(ink(change("0 0 0 0", "-9 -9 -9 1"), "Ink", "CMYK"), "1"),
      ],
      [
        "an ink from a table",
        {
          ...colored(inks(numbered(1), "10 0 R"), "1"),
          more: [
            streamOf(
              "\0\0\0\0",
              "/FunctionType 0/Domain[0 1]/Range[0 1]/Size[1]/BitsPerSample 8",
            ),
          ],
        },
      ],
      ["a list with the ink None", colored(inks("/None", change(1, 0)), "1")],
      ["a list with the ink All", colored(inks("/All", change(1, 1)), "1")],
      ["twenty inks", colored(inks(numbered(20)), "1 ".repeat(20))],
      ["two inks", colored(inks(numbered(2)), "0 1")],
      ["an ink with no steps", colored(ink(change(1, 0, "/N 0")), "0")],
      ["an ink with steps back", colored(ink(change(1, 0, "/N -1")), "0")],
      ["an ink with many steps", colored(ink(change(1, 0, "/N 99")), ".5")],
      [
        "an ink up to a half",
        colored(ink(change(0, 2).replace("[0 1]", "[0 .5]")), "1"),
      ],
      [
        "an ink from a half on",
        colored(ink(change(1, 0).replace("[0 1]", "[.5 1]")), ".1"),
      ],
      [
        "an ink with a range",
        colored(ink(change(0, 1, "/N 1/Range[0 .1]")), "1"),
      ],
      ["an ink from 9 to -9", colored(ink(change(9, -9)), ".5")],
      ["an ink in two parts, at its end", colored(ink(steps(1)), "1")],
      ["an ink in two parts, at its start", colored(ink(steps(0)), "0")],
      // Colors.
      ...[
        ...["-5 g", "9 -3 9 rg", "3 g", "-5 -5 -5 1 k", "-9 -9 -9 9 k"],
        ...["0 0 0 9 k", "9 9 9 0 k", "-2 0 0 1 k", "-999 -999 -999 999 k"],
        ...["0 0 0 -5 k", "20 -20 20 1 k"],
        // A kind of color without a color.
        ...["1 g /DeviceRGB cs", "1 g /DeviceGray cs", "1 g /Pattern cs"],
      ].map((color): Row => [`${ONE} ${color} ${TWO}`]),
      [`1 g /Q cs 0 scn ${ONE}`],
      [
        "no color of four",
        { ...colors("/DeviceCMYK"), code: `${ONE} 1 g /C cs ${TWO}` },
      ],
      [
        "no color of an ink",
        { ...colors(ink(change(1, 0))), code: `${ONE} 1 g /C cs ${TWO}` },
      ],
      [
        "no color from a list",
        {
          ...colors("[/Indexed/DeviceGray 1<00ff>]"),
          code: `${ONE} 1 g /C cs ${TWO}`,
        },
      ],
      [
        "an ink that is named again",
        {
          ...colors(ink(change(1, 0))),
          code: `${ONE} /C cs 1 scn /C cs ${TWO}`,
        },
      ],
      ["color 9 of two", colored("[/Indexed/DeviceGray 1<ff00>]", "9")],
      ["color .6 of two", colored("[/Indexed/DeviceGray 1<ff00>]", ".6")],
      ["color -1 of two", colored("[/Indexed/DeviceGray 1<ff00>]", "-1")],
      [
        "a list with too few colors",
        colored("[/Indexed/DeviceGray 1<ff>]", "1"),
      ],
      ...(
        [
          [`/CalGray<<${white}/Gamma 100>>`, ".99"],
          [`/CalGray<<${white}/Gamma .001>>`, ".01"],
          [`/CalRGB<<${white}/Gamma[100 100 100]>>`, ".99 .99 .99"],
          [`/CalRGB<<${white}/Matrix[9 9 9 9 9 9 9 9 9]>>`, ".2 .2 .2"],
          [`/CalRGB<<${white}/Matrix[0 0 0 0 0 0 0 0 0]>>`, "1 1 1"],
          [`/Lab<<${white}/Range[-100 100 -100 100]>>`, "100 0 0"],
          [`/Lab<<${white}/Range[0 0 0 0]>>`, "50 99 99"],
          ["/Lab<</WhitePoint[.01 1 .01]>>", "100 0 0"],
        ] as const
      ).map(([kind, numbers]): Row => [kind, colored(`[${kind}]`, numbers)]),
      // Shapes.
      ...[
        ...["10 10 0 0 re", "0 0 m 300 120 l", "0 0 m h", "0 20 300 0 re"],
        ...["0 25 300 .01 re"],
      ].map((shape): Row => [cut(shape)]),
      [`q 0 0 300 120 re 0 0 300 50 re W* W n ${TWO} Q ${ONE}`],
      [`${ONE} 1 g 0 0 0 0 re 300 0 l 300 120 l f 0 g ${TWO}`],
      [`${ONE} 1 g 0 0 0 0 re 0 0 m 300 0 l 300 120 l f 0 g ${TWO}`],
      [`${BOTH} 1 g 300 120 -300 -60 re 0 0 l f`],
      [`${BOTH} 1 g 150 0 m 151 0 l h 300 0 300 120 v f`],
      [`${ONE} 20 30 200 0 re f 20 40 m 220 40 l f 20 45 0 0 re f`],
      [`${ONE} 1 J 30 w 50 30 m 50 30 l S 2 J 100 30 m h S`],
      [`${ONE} q 0 0 0 0 0 0 cm ${TWO} Q 1 g 0 0 1 1 re f`],
      [`${ONE} q 99999 0 0 99999 0 0 cm .00001 0 0 .00001 0 0 cm ${TWO} Q`],
      [
        "text that gets larger, then smaller",
        { code: `${ONE} q ${large.repeat(14)}${small.repeat(14)}${TWO} Q` },
      ],
      [
        "text that gets smaller, then larger",
        { code: `${ONE} q ${small.repeat(14)}${large.repeat(14)}${TWO} Q` },
      ],
      // Shadings.
      [
        "text in a shading with a background",
        shadedText("0 0 100 0", "/Background[0]", change(0, 0)),
      ],
      [
        "text in a shading with a size",
        shadedText("0 0 300 0", `/BBox[0 0 100 120]${ON}`, change(0, 0)),
      ],
      ["a shading with a background", shaded("0 0 1 0", "/Background[1]")],
      ["a shading from a point to itself", shaded("5 5 5 5")],
      [
        "a shading from a circle to itself",
        shaded("150 60 10 150 60 10", ON, undefined, 3),
      ],
      [
        "a shading to a circle below 0",
        shaded("150 60 0 150 60 -100", ON, undefined, 3),
      ],
      ["a shading with a size", shaded("0 0 300 0", `${ON}/BBox[0 0 300 50]`)],
      [
        "a shading with a size from the other corner",
        shaded("0 0 300 0", `${ON}/BBox[300 50 0 0]`),
      ],
      ["a shading that goes back", shaded("0 0 300 0", `${ON}/Domain[1 0]`)],
      [
        "a shading from a table",
        {
          code: `${BOTH} /S sh`,
          lists:
            "/Shading<</S<</ShadingType 1/ColorSpace/DeviceGray/Matrix[300 0 0 50 0 0]/Function 10 0 R>>>>",
          more: [
            streamOf(
              "\xff\xff\xff\xff",
              "/FunctionType 0/Domain[0 1 0 1]/Range[0 1]/Size[2 2]/BitsPerSample 8",
            ),
          ],
        },
      ],
    ],
  );

  // Letters are filled, with one color or a pattern.
  const lines = (before: string, text: string) =>
    `${ONE} ${before} BT /F 24 Tf ${text} ET`;
  expectEach(
    ["font"],
    [
      [lines("1 G", "1 Tr 20 20 Td (Another line) Tj")],
      [lines("0 w", "1 Tr 20 20 Td (Another line) Tj")],
      [lines("1 g 0 G", "2 Tr 20 20 Td (Another line) Tj")],
      [lines("[0 50] 0 d 1 w", "1 Tr 20 20 Td (Another line) Tj")],
      [lines("1 G 30 w", "1 Tr 20 20 Td (Line) Tj")],
      [
        lines("/Pattern CS /P SCN 3 w", "1 Tr 20 20 Td (Another line) Tj"),
        { lists: patternOf("0 0 300 0", ON, change(0, 0)) },
      ],
    ],
  );
  expectEach(
    ["hidden"],
    [
      [`${ONE} BT 3 Tr /F 24 Tf 20 20 Td (Another line) Tj ET`],
      ["a part of its page", { code: BOTH, page: "/CropBox[0 50 300 120]" }],
    ],
  );
  const group = `${BOX}/Group<</S/Transparency/I true`;
  expectEach(
    ["seeThrough"],
    [
      [
        "a form with a shading in a group",
        { ...withForm(pattern, `${group}>>`, changing), code: moved },
      ],
      [`3 Tr 1 g /X Do 0 g 0 Tr ${ONE}`, withForm(TWO, `${group}/K true>>`)],
    ],
  );
  test.each([
    ["very many empty texts", "()".repeat(3_900_000)],
    ["very many short texts", "(abc)".repeat(1_550_000)],
    ["very many longer texts", "(abcdefghijklm)".repeat(510_000)],
    ["a very long line of texts", `BT[${"()".repeat(3_800_000)}]TJ ET`],
    ["very many numbers", "10 ".repeat(2_600_000)],
    ["very many names", "/A".repeat(3_900_000)],
    ["very many empty names", "/".repeat(7_800_000)],
  ])("%s", async (_, data) => {
    const code = deflateSync(data, { level: 9 }).toString("latin1");
    const codeKeys = "/Filter/FlateDecode";
    expect(await look({ code, codeKeys, first: "" })).toEqual(["detailed"]);
  });
});

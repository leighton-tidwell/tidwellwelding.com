import { deflateSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { drawnPaper, testPaper } from "../../../convex/testPaper.setup";
import {
  fontFile,
  type Parts,
  uploadPaper as paper,
  streamOf,
  WINDOWS,
  WORDS,
} from "../../../convex/testUpload.setup";
import { UPLOAD_LIMITS } from "./limits";
import { cleanUpload } from "./upload-rules";

// Every PDF here is made up.
const problemsOf = async (file: Uint8Array) => {
  const made = await cleanUpload(file, "sign");
  return "problems" in made ? made.problems : [];
};

describe("an uploaded PDF", () => {
  test("with its font inside is cleaned", async () => {
    const made = await cleanUpload(paper(), "sign");
    expect(made).toMatchObject({ pages: 2 });
  });

  test.each<[string, Parts]>([
    [
      "says that nothing is see-through",
      {
        lists: "/ExtGState<</G<</ca 1/CA 1.0/BM/Normal/SMask/None/OP false>>>>",
      },
    ],
    [
      "has a name in a text that looks like a font",
      { code: "BT /F 12 Tf (/Other 9 Tf BI) Tj ET" },
    ],
  ])("that %s is cleaned", async (_, parts) => {
    expect(await problemsOf(paper(parts))).toEqual([]);
  });

  const picture = streamOf(
    "x",
    "/Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8",
  );
  const state = (keys: string) => ({ lists: `/ExtGState<</G<<${keys}>>>>` });
  test.each<[string, string, Parts]>([
    [
      "a picture",
      "picture",
      { lists: "/XObject<</I 10 0 R>>", more: [picture] },
    ],
    [
      "a picture in its drawing code",
      "picture",
      { code: "BI /W 1 /H 1 ID x EI" },
    ],
    ["a font that isn't in the file", "font", { font: "/Subtype/Type1" }],
    ["a font file that is none", "font", { file: "nothing" }],
    [
      "a font that its page doesn't list",
      "font",
      { code: "BT /G 12 Tf (x) Tj ET" },
    ],
    ["something see-through", "seeThrough", state("/ca 0.5")],
    ["a way of mixing colors", "seeThrough", state("/BM/Multiply")],
    ["a soft mask", "seeThrough", state("/SMask<</S/Alpha>>")],
    ["overprint", "seeThrough", state("/OP true")],
  ])(
    "with %s is refused, with the first page that has it",
    async (_, code, parts) => {
      // Both pages use the same font.
      const page = "font" in parts || "file" in parts ? 1 : 2;
      expect(await problemsOf(paper(parts))).toEqual([{ code, page }]);
    },
  );

  const form = (code: string, lists = "", keys = "") =>
    streamOf(
      code,
      `/Type/XObject/Subtype/Form/BBox[0 0 99 99]/Resources<<${lists}>>${keys}`,
    );
  const tile = (paint: number) =>
    streamOf(
      "0 0 9 9 re f",
      `/PatternType 1/PaintType ${paint}/TilingType 1/BBox[0 0 9 9]/XStep 9/YStep 9/Resources<<>>`,
    );
  const fill = "0 0 9 9 re f";
  const drawing = { lists: "/XObject<</X 10 0 R>>", code: "/X Do" };
  const tiles = {
    lists: "/Pattern<</P 10 0 R>>",
    code: `/Pattern cs /P scn ${fill}`,
  };
  const list = "/ColorSpace<</L[/Indexed/DeviceRGB 1<000000ffffff>]>>";
  const change = (to = 1, way = 1) =>
    `<</FunctionType 2/Domain[0 1]/C0[0]/C1[${to}]/N ${way}>>`;
  const shading = (
    coords = "0 0 99 0",
    keys = "",
    by = change(),
    color = "/DeviceGray",
  ) => ({
    lists: `/Shading<</H<</ShadingType 2/ColorSpace${color}/Coords[${coords}]/Function ${by}${keys}>>>>`,
    code: "/H sh",
  });
  // One triangle, grid or patch, whole and in black.
  const mesh = (kind: number) => {
    const places = ["\0\0", "\0\xff", "\xff\xff", "\xff\0"];
    const ring =
      "\0\0 \0U \0\xaa \0\xff U\xff \xaa\xff \xff\xff \xff\xaa \xffU \xff\0 \xaa\0 U\0";
    const patch = `\0${ring.replaceAll(" ", "")}`;
    const data = [
      places
        .slice(1)
        .map((place) => `\0${place}\0`)
        .join(""),
      places.map((place) => `${place}\0`).join(""),
      `${patch}\0\0\0\0`,
      `${patch}UUU\xaa\xaa\xaa\xaaU\0\0\0\0`,
    ][kind - 4];
    const more = kind === 5 ? "/VerticesPerRow 2" : "/BitsPerFlag 8";
    const keys = `/ShadingType ${kind}/ColorSpace/DeviceGray/BitsPerCoordinate 8/BitsPerComponent 8/Decode[0 99 0 99 0 1]${more}`;
    return {
      lists: "/Shading<</H 10 0 R>>",
      code: "/H sh",
      more: [streamOf(data ?? "", keys)],
    };
  };
  const ink = `[/Separation/Ink/DeviceGray${change()}]`;
  const inks = `[/DeviceN[/Ink]/DeviceGray${change()}]`;
  test("can use each part that it lists", async () => {
    const font = "/Font<</F 7 0 R>>";
    const inForm = { ...drawing, more: [form(WORDS, font)] };
    expect(await problemsOf(paper(inForm))).toEqual([]);
    expect(await problemsOf(paper({ ...tiles, more: [tile(1)] }))).toEqual([]);
    const fromList = {
      lists: list,
      code: `q /L cs 1 scn ${fill} Q .5 sc ${fill}`,
    };
    expect(await problemsOf(paper(fromList))).toEqual([]);
    expect(await problemsOf(paper(shading()))).toEqual([]);
  });

  test.each([
    ["smaller", "q .1 0 0 .1 50 50 cm"],
    ["turned", "q 0 1 -1 0 500 0 cm"],
    ["far down in a long print", "q .24 0 0 .24 0 0 cm 3 0 0 3 300 -21300 cm"],
  ])("can draw a part %s", async (_, place) => {
    expect(await problemsOf(paper({ code: `${place} ${fill} Q` }))).toEqual([]);
  });

  test.each<[string, Parts]>([
    ["draws a part that it doesn't list", { code: "/X Do" }],
    ["sets a state that it doesn't list", { code: "/G gs" }],
    ["shades with something it doesn't list", { code: "/H sh" }],
    ["has a color that it doesn't list", { code: `/S cs 1 scn ${fill}` }],
    ["has a pattern that it doesn't list", { code: tiles.code }],
    ["gives a color too many numbers", { code: `1 0 0 sc ${fill}` }],
    [
      "keeps the count of numbers from a state that has ended",
      { code: `q 1 0 0 rg Q 1 0 0 sc ${fill}` },
    ],
    [
      "paints before it has set a color",
      { lists: list, code: `/L cs ${fill}` },
    ],
    [
      "has the color of an ink",
      { lists: `/ColorSpace<</S ${ink}>>`, code: `/S cs 1 scn ${fill}` },
    ],
    [
      "has a color made of inks",
      { lists: `/ColorSpace<</S ${inks}>>`, code: `/S cs 1 scn ${fill}` },
    ],
    [
      "has an ink in a list of colors",
      {
        lists: `/ColorSpace<</L[/Indexed${ink} 1<00ff>]>>`,
        code: `/L cs 1 sc ${fill}`,
      },
    ],
    ["shades with an ink", shading(undefined, "", undefined, ink)],
    ["has a color above 1", { code: `2 g ${fill}` }],
    ["has a color below 0", { code: `0 -1 0 rg ${fill}` }],
    [
      "has a color past the end of its list",
      { lists: list, code: `/L cs 2 sc ${fill}` },
    ],
    [
      "has a color between two of its list",
      { lists: list, code: `/L cs .5 sc ${fill}` },
    ],
    ["draws very small", { code: `.0001 0 0 .0001 0 0 cm ${fill}` }],
    [
      "draws very big in two steps",
      { code: `${"100 0 0 100 0 0 cm ".repeat(2)}${fill}` },
    ],
    ["draws flat", { code: `1 0 0 0 0 0 cm ${fill}` }],
    ["draws very far away", { code: `1 0 0 1 99999 0 cm ${fill}` }],
    [
      "has a part that is very small",
      { ...drawing, more: [form(fill, "", "/Matrix[.0001 0 0 .0001 0 0]")] },
    ],
    [
      "has a part inside a part",
      {
        ...drawing,
        more: [form("/Y Do", "/XObject<</Y 11 0 R>>"), form(fill)],
      },
    ],
    [
      "has a pattern inside a part",
      {
        ...drawing,
        more: [form(tiles.code, "/Pattern<</P 11 0 R>>"), tile(1)],
      },
    ],
    [
      "has a part while letters are written as lines",
      { ...drawing, code: "BT 1 Tr ET /X Do", more: [form(fill)] },
    ],
    [
      "has a part while a pattern is the color",
      {
        lists: `${drawing.lists}${tiles.lists.replace("10", "11")}`,
        code: "/Pattern cs /P scn /X Do",
        more: [form(fill), tile(1)],
      },
    ],
    ["shades from a point to itself", shading("9 9 9 9")],
    ["shades with a background", shading(undefined, "/Background[1]")],
    ["shades in a box", shading(undefined, "/BBox[0 0 9 9]")],
    ["shades to a color above 1", shading(undefined, "", change(2))],
    ["shades without a change", shading(undefined, "", change(1, 0))],
    ...[4, 5, 6, 7].map((kind): [string, Parts] => [
      `shades with a mesh of kind ${kind}`,
      mesh(kind),
    ]),
    ["ends a state that it didn't start", { code: "Q" }],
    ["has text without a font", { code: "BT (x) Tj ET" }],
    ["has a command that doesn't exist", { code: `${WORDS} xyz` }],
    ["has the size of a letter on a page", { code: "500 0 0 0 9 9 d1" }],
    [
      "has a part that uses the lists of its page",
      { ...drawing, more: [form(WORDS)] },
    ],
    [
      "has a pattern that gets its color from the page",
      { ...tiles, more: [tile(2)] },
    ],
  ])("that %s is refused", async (_, parts) => {
    const found = await problemsOf(paper(parts));
    expect(found).toHaveLength(1);
    expect(["unreadable", "font"]).toContain(found[0]?.code);
  });

  test("with a part in a group of its own is refused", async () => {
    const more = [form(fill, "", "/Group<</S/Transparency>>")];
    const found = await problemsOf(paper({ ...drawing, more }));
    expect(found.map(({ code }) => code)).toEqual(["seeThrough"]);
  });

  const set = (keys: string) => ({
    lists: `/ExtGState<</G<<${keys}>>>>`,
    code: "/G gs 0 0 m 9 9 l S",
  });
  test.each([
    ["its lines", "/Type/ExtGState/LW 2/LC 1/LJ 1/ML 4/SA true"],
    ["how it is printed", "/RI/Perceptual/HT/Default/TR/Identity/OPM 1"],
  ])("can set %s in a state", async (_, keys) => {
    expect(await problemsOf(paper(set(keys)))).toEqual([]);
  });

  test.each([
    ["dashes", "/D[[3]0]"],
    ["something unknown", "/Other 1"],
    ["a line less wide than nothing", "/LW -1"],
  ])("with %s in a state is refused", async (_, keys) => {
    expect(await problemsOf(paper(set(keys)))).toEqual([
      { code: "unreadable", page: 2 },
    ]);
  });

  const painted = (way: number) => ({ code: `${way} Tr ${WORDS}` });
  test.each<[string, Parts]>([
    ["fills its letters", painted(0)],
    ["sets another way, but not for letters", { code: `q 3 Tr Q ${WORDS}` }],
    ["says that the whole page is shown", { page: "/CropBox[0 0 612 792.0]" }],
    ["says that more than the page is", { page: "/CropBox[-9 0 700 800]" }],
  ])("that %s is cleaned", async (_, parts) => {
    expect(await problemsOf(paper(parts))).toEqual([]);
  });

  test.each<[string, Parts]>([
    ["has letters that aren't painted", painted(3)],
    [
      "shows a part of a page, from the left",
      { page: "/CropBox[9 0 612 792]" },
    ],
    ["shows a part of a page, from the top", { page: "/CropBox[0 0 612 700]" }],
  ])("that %s is refused", async (_, parts) => {
    expect(await problemsOf(paper(parts))).toEqual([
      { code: "hidden", page: 2 },
    ]);
  });

  test.each([1, 2])("with lines around its letters is refused", async (way) => {
    expect(await problemsOf(paper(painted(way)))).toEqual([
      { code: "font", page: 2 },
    ]);
  });

  test.each([
    ["half its size", ".5 0 0 .5 0 0", []],
    ["a third of its size", ".3 0 0 .3 0 0", [{ code: "unreadable", page: 2 }]],
    ["less high", "1 0 0 .3 0 0", [{ code: "unreadable", page: 2 }]],
  ])("can draw a part at %s, or not", async (_, place, problems) => {
    const parts = { ...drawing, code: `${place} cm /X Do` };
    const found = await problemsOf(paper({ ...parts, more: [form(fill)] }));
    expect(found).toEqual(problems);
  });

  test.each([
    ["on the page", "0 0 m 9 0 l f"],
    ["that is small only there", ".1 0 0 .1 0 0 cm 0 0 9 1 re f"],
  ])("with a shape without a size %s is refused", async (_, code) => {
    expect(await problemsOf(paper({ code }))).toEqual([
      { code: "unreadable", page: 2 },
    ]);
  });

  test("with a form is refused", async () => {
    const box = "<</Type/Annot/Subtype/Widget/FT/Tx/Rect[0 0 9 9]>>";
    const parts = {
      root: "/AcroForm<</Fields[10 0 R]>>",
      page: "/Annots[10 0 R]",
    };
    const found = await problemsOf(paper({ ...parts, more: [box] }));
    expect(found.map(({ code }) => code)).toEqual(["form"]);
  });

  test("with several problems names them all, the picture first", async () => {
    const parts = {
      font: "/Subtype/Type1",
      lists: "/XObject<</I 10 0 R>>/ExtGState<</G<</ca 0.5>>>>",
    };
    const found = await problemsOf(paper({ ...parts, more: [picture] }));
    expect(found.map(({ code }) => code)).toEqual([
      "picture",
      "seeThrough",
      "font",
    ]);
  });

  test("with too many pages says how many", async () => {
    const most = UPLOAD_LIMITS.sign.pages;
    expect(await problemsOf(testPaper("long", most))).toEqual([]);
    const found = await problemsOf(testPaper("long", most + 1));
    expect(found).toEqual([{ code: "pages", found: most + 1, most }]);
  });

  test("that is too big says how big, and names a picture too", async () => {
    const big = new Uint8Array(UPLOAD_LIMITS.sign.bytes + 1);
    const size = { code: "size", found: 129, most: 128 };
    expect(await problemsOf(big)).toEqual([size]);
    big.set(new TextEncoder().encode("<</Subtype /Image>>"));
    expect(await problemsOf(big)).toEqual([{ code: "picture" }, size]);
  });

  test("with more drawings than fit is too detailed", async () => {
    const code = `${"0 0 m 9 9 l S\n".repeat(19_000)}${WORDS}`;
    const packed = deflateSync(code).toString("latin1");
    const parts = { code: packed, codeKeys: "/Filter/FlateDecode" };
    const found = await problemsOf(paper(parts));
    expect(found).toEqual([{ code: "detailed" }]);
    expect(await problemsOf(await drawnPaper(3))).toEqual([]);
  });

  test("that is small but unpacks to very much is refused", async () => {
    const withFont = (size: number) => {
      const file = fontFile([WINDOWS], { prep: "\0".repeat(size) });
      const packed = deflateSync(Buffer.from(file, "latin1"));
      return paper({
        file: packed.toString("latin1"),
        fileKeys: "/Filter/FlateDecode",
      });
    };
    expect(await problemsOf(withFont(1_000_000))).toEqual([]);
    const found = await problemsOf(withFont(9_000_000));
    expect(found).toEqual([{ code: "unreadable" }]);
  });

  test("that is locked or no PDF says so", async () => {
    const text = Buffer.from(paper()).toString("latin1");
    const locked = text.replace("/Root 1 0 R", "/Root 1 0 R/Encrypt 7 0 R");
    expect(await problemsOf(Buffer.from(locked, "latin1"))).toEqual([
      { code: "password" },
    ]);
    expect(await problemsOf(Buffer.from("made up"))).toEqual([
      { code: "notPdf" },
    ]);
    expect(await problemsOf(Buffer.from("%PDF-1.4 made up"))).toEqual([
      { code: "unreadable" },
    ]);
  });
});

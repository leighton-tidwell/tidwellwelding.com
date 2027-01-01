import { deflateSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import {
  drawnPaper,
  testPaper,
  writePdf,
} from "../../../convex/testPaper.setup";
import { UPLOAD_LIMITS } from "./limits";
import { cleanUpload } from "./upload-rules";

// Every PDF here is made up.
const stream = (data: string, keys = "") =>
  `<<${keys}/Length ${data.length}>>\nstream\n${data}\nendstream`;
const WORDS = "BT /F 12 Tf 50 200 Td (Page) Tj ET";
type Parts = {
  /** More keys for the catalog, the first page, its lists and the font. */
  root?: string;
  page?: string;
  lists?: string;
  font?: string;
  code?: string;
  /** More keys for the code, such as how it is packed. */
  codeKeys?: string;
  fontFile?: string;
  /** Parts of its own, from number 10 on. */
  more?: string[];
};
/** Two pages of text in a font that is in the file. */
function paper(parts: Parts = {}) {
  const { root = "", page = "", lists = "", code = WORDS, more = [] } = parts;
  const { codeKeys = "", fontFile = "\0\x01\0\0made up" } = parts;
  const { font = "/Subtype/TrueType/FontDescriptor 8 0 R" } = parts;
  const pageWith = (contents: number, own: string, ownLists: string) =>
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${contents} 0 R/Resources<</Font<</F 7 0 R>>${ownLists}>>${own}>>`;
  return writePdf([
    `<</Type/Catalog/Pages 2 0 R${root}>>`,
    "<</Type/Pages/Count 2/Kids[3 0 R 4 0 R]>>",
    pageWith(5, "", ""),
    pageWith(6, page, lists),
    stream(WORDS),
    stream(code, codeKeys),
    `<</Type/Font/BaseFont/MadeUp${font}>>`,
    "<</Type/FontDescriptor/FontName/MadeUp/FontFile2 9 0 R>>",
    stream(fontFile),
    ...more,
  ]);
}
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

  const picture = stream(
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
    ["a font file that is none", "font", { fontFile: "nothing" }],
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
      const page = "font" in parts || "fontFile" in parts ? 1 : 2;
      expect(await problemsOf(paper(parts))).toEqual([{ code, page }]);
    },
  );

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
      const data = deflateSync(`true${"\0".repeat(size)}`).toString("latin1");
      return paper({
        font: "/Subtype/TrueType/FontDescriptor 10 0 R",
        more: [
          "<</Type/FontDescriptor/FontName/MadeUp/FontFile2 11 0 R>>",
          stream(data, "/Filter/FlateDecode"),
        ],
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

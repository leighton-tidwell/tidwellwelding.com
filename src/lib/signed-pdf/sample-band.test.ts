import { createHash } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import {
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFObject,
  type PDFPage,
  PDFRawStream,
  PDFRef,
  PDFStream,
  StandardFonts,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { cleanOriginal } from "./clean-original";
import { finishSignedPdf } from "./finish-signed-pdf";
import { LAYOUT_VERSION } from "./page-texts";
import { bandText, drawnCode, pageBlock, readPdf } from "./read-back";
import { addSampleBand, SAMPLE_TEXT } from "./sample-band";
import { facts } from "./sample-facts";

const boxOf = (box: { x: number; y: number; width: number; height: number }) =>
  [box.x, box.y, box.x + box.width, box.y + box.height] as const;

/** Two pages of 700 by 900 of which 612 by 612 is shown, both set by the page
 * tree. They share what they draw and what they draw it with. */
async function makePaper(rotate: number) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const code = context.stream("q BT /F1 20 Tf 100 300 Td (Invented) Tj ET Q");
  const contents = context.register(code);
  const resources = context.register(context.obj({ Font: { F1: font.ref } }));
  for (const shown of [contents, context.obj([contents])]) {
    const { node } = pdf.addPage([700, 900]);
    node.set(PDFName.of("Contents"), shown);
    node.set(PDFName.of("Resources"), resources);
    node.delete(PDFName.of("MediaBox"));
  }
  const tree = pdf.catalog.Pages();
  tree.set(PDFName.of("MediaBox"), context.obj([0, 0, 700, 900]));
  tree.set(PDFName.of("CropBox"), context.obj([20, 30, 632, 642]));
  tree.set(PDFName.of("Rotate"), context.obj(rotate));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

/** What a page of a sample has: its own lists, and the block with its drawing. */
function listsOf(page: PDFPage) {
  const own = page.node.get(PDFName.of("Resources"));
  const block = pageBlock(page);
  if (!(own instanceof PDFDict && block)) throw new Error("no block");
  const parts = own.lookup(PDFName.of("XObject"), PDFDict);
  const lists = block.dict.lookup(PDFName.of("Resources"), PDFDict);
  return { own, block: block.dict, lists, ref: parts.get(block.name) };
}

/** The names in a list inside these lists. */
const keysIn = (lists: PDFDict, name: string) =>
  lists.lookup(PDFName.of(name), PDFDict).keys().map(String);

/** A made-up paper after the whole chain, without and with the band: cleaned,
 * finished, and then the band. */
async function wholeChain(make: (pdf: PDFDocument, font: PDFRef) => void) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  make(pdf, (await pdf.embedFont(StandardFonts.Helvetica)).ref);
  const { bytes, sha256 } = await cleanOriginal(
    new Uint8Array(await pdf.save({ addDefaultPage: false })),
  );
  const all = { ...facts, sha256 };
  const copy = await finishSignedPdf(bytes, LAYOUT_VERSION, all);
  const sample = await addSampleBand(copy);
  // The same bytes every time.
  expect(await addSampleBand(copy)).toEqual(sample);
  const own = pdf.getPageCount();
  const pages = (await readPdf(sample)).getPages();
  for (const page of pages) expect(bandText(page)).toEqual([SAMPLE_TEXT]);
  return {
    before: (await readPdf(copy)).getPages().slice(0, own),
    after: pages.slice(0, own),
  };
}

async function pageOf(width: number, height: number) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.addPage([width, height]);
  const [page] = (
    await readPdf(await addSampleBand(await pdf.save()))
  ).getPages();
  if (!page) throw new Error("no page");
  const [, size, x] =
    /SampleBand\S* (\S+) Tf (\S+) /.exec(drawnCode(page).join("\n")) ?? [];
  return { page, size: Number(size), x: Number(x) };
}

describe("the band of a sample", () => {
  // The last says which way is right, which way is up, and where the band starts.
  it.each([
    [0, [20, 30, 632, 670.5], "1 0 0 1 20 642 cm"],
    [90, [-8.5, 30, 632, 642], "0 1 -1 0 20 30 cm"],
    [180, [20, 1.5, 632, 642], "-1 0 0 -1 632 30 cm"],
    [270, [20, 30, 660.5, 642], "0 -1 1 0 632 642 cm"],
    [-90, [20, 30, 660.5, 642], "0 -1 1 0 632 642 cm"],
  ])(
    "on a cropped page turned by %i, it is above what was shown, and what was cut off stays cut off",
    async (rotate, box, place) => {
      const paper = await makePaper(rotate);
      const pages = (await readPdf(await addSampleBand(paper))).getPages();
      expect(pages).toHaveLength(2);
      for (const page of pages) {
        expect(boxOf(page.getMediaBox())).toEqual(box);
        expect(boxOf(page.getCropBox())).toEqual(box);
        expect(page.getRotation().angle).toBe(rotate);
        expect(bandText(page)).toEqual([SAMPLE_TEXT]);
        const [band = "", ...rest] = drawnCode(page);
        expect(band.split("\n").slice(0, 2)).toEqual(["q", place]);
        // The band is closed, then comes one block that draws only in the old box.
        expect(band).toMatch(/\nQ\n\/SamplePage-\d+ Do\n$/);
        expect(rest).toEqual([
          "q BT /F1 20 Tf 100 300 Td (Invented) Tj ET Q\n",
        ]);
        const { block, lists } = listsOf(page);
        expect(String(block.get(PDFName.of("BBox")))).toBe("[ 20 30 632 642 ]");
        expect(keysIn(lists, "Font")).toEqual(["/F1"]);
      }
      // The two pages draw the same, so they share one block.
      const [one, two] = pages.map((page) => listsOf(page).ref);
      expect(one).toBe(two);
    },
  );

  it("is on every page of a signed copy, and the copy and the paper stay as they were", async () => {
    const paper = await makePaper(90);
    const sha256 = createHash("sha256").update(paper).digest("hex");
    const all = { ...facts, sha256 };
    const copy = await finishSignedPdf(paper, LAYOUT_VERSION, all);
    const before = copy.slice();
    const sample = await addSampleBand(copy);
    expect(copy).toEqual(before);
    const pages = (await readPdf(sample)).getPages();
    expect(pages.length).toBeGreaterThan(2);
    for (const page of pages) expect(bandText(page)).toEqual([SAMPLE_TEXT]);
    // The signature pages aren't turned.
    expect(pages.at(-1)?.getSize()).toEqual({ width: 612, height: 820.5 });
    // The same bytes again, and the real copy has no band.
    expect(await addSampleBand(copy)).toEqual(sample);
    for (const page of (await readPdf(copy)).getPages().slice(2)) {
      expect(bandText(page)).toEqual([]);
    }
  });

  const PLACES = ["page", "form", "pattern", "letter"] as const;

  type Context = PDFDocument["context"];
  type Pack = (code: string, context: Context, dict: object) => PDFObject;
  const asUsual: Pack = (code, context, dict) =>
    context.register(context.flateStream(code, { ...dict }));

  /** A page that draws this code, or a part of it that does. */
  async function drawing(
    text: string,
    place: (typeof PLACES)[number],
    pack = asUsual,
  ) {
    const code = place === "page" ? text : text.replaceAll("|", "\n");
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const { context } = pdf;
    const { node } = pdf.addPage([612, 792]);
    const add = (dict = {}) => pack(code, context, dict);
    const box = { BBox: [0, 0, 612, 792] };
    const lists = {
      page: () => ({}),
      form: () => ({ XObject: { F: add({ Subtype: "Form", ...box }) } }),
      pattern: () => ({ Pattern: { F: add({ PatternType: 1, ...box }) } }),
      letter: () => ({
        Font: { F: { Subtype: "Type3", CharProcs: { a: add() } } },
      }),
    };
    node.set(PDFName.of("Resources"), context.obj(lists[place]()));
    // Two parts, because a page can end a text or a drawing in the next one.
    const parts = (place === "page" ? code : "q Q").split("|");
    node.set(
      PDFName.of("Contents"),
      context.obj(
        parts.map((part) =>
          (place === "page" ? pack : asUsual)(part, context, {}),
        ),
      ),
    );
    return addSampleBand(await pdf.save());
  }

  it.each([
    "Q",
    "q Q Q 0 0 612 900 re f",
    "Q q",
    "q|Q|Q",
    "q (Q) Tj Q Q",
    "q (a\\)) Tj Q Q",
    "q % q\nQ Q",
    "q /q gs Q Q",
    "q <71> Tj Q[]Q",
    "BI /W 1 ID q EI Q",
    "(q never ends",
    "BI /W 1 ID q",
    "QQ",
    "fQ",
    "0Q",
    "< q > Tj Q",
    "ID Q EI",
    "BI q /W 1 ID x EI Q",
    "BI /W 1 0ID ( EI Q ) Tj",
    "q BI /W 1 Q",
    "[q] TJ Q",
    "<</A q>> Q",
    "[ >> q ] Q",
    "[ 1 0 0",
    "{ q } Q",
    "BI /W 1 ID x EI q ( EI ) Tj Q",
    "BI /W 1 ID xEI Q EI",
    "BI /W 1 ID x EI/Q gs EI",
    "BI /W 1 ID Q EIQ EI q Q",
    "BI /D [1 0] ID x EI BI /W 1 ID y EI [[1] <</A [2]>>] TJ",
    "BI /W 1 /H 1 /IM true /F /AHx ID 00> EIx Q EI 1 0 0 rg 0 792 612 40 re f",
    "BI /W 1 /H 1 /IM true /F /AHx ID 00 EI q BI /W 1 /H 1 /IM true /F /AHx ID 00> EI Q 1 0 0 rg 0 792 612 40 re f",
    "BI /W 4 /H 1 /BPC 8 /CS /G ID x EI q BI /W 1 /H 1 /BPC 8 /CS /G ID x EI Q",
    "q BI /W 1 /H 1 ID x EI Q",
    "<</A>>",
    "<</A 1 /B>>",
    "<</A % 1\n>>",
    "[<</A>>]",
    "<<1 /A>>",
    "<</A 1 2>>",
    "<</A 1 0 R>>",
    "(a)) Tj",
    "/A# gs",
    "/A#5 gs",
    "/A#5G gs",
    "<</A /B#>>",
    "/A\x80 gs",
    "/A\xff gs",
    "\x80",
    "/A#00 gs",
    "/A#00x Do",
    `/${"A".repeat(255)} gs`,
    `/${"#41".repeat(84)}AAA Do`,
    "q",
    "q Q q",
    "q|q Q",
    "q (Q) Tj",
    "q % Q",
    "q /Q gs",
    `${"[".repeat(33)}${"]".repeat(33)} TJ`,
    `[${"<</A [".repeat(16)}${"]>>".repeat(16)}] TJ`,
  ])(
    "a page that doesn't close exactly what it opened, or has an unclear piece, is refused: case %$",
    async (code) => {
      for (const place of PLACES) {
        await expect(drawing(code, place), place).rejects.toThrow(
          "A page doesn't close exactly what it opened",
        );
      }
    },
  );

  it.each([
    "q Q q q Q Q",
    "q|Q",
    "(Q) Tj [(Q) 20 (a(Q)Q)] TJ (\\)Q\\() Tj",
    "% Q\n/Q gs /Q1 Do",
    "<</Q /Q>> <51> Tj",
    "[[1] <</A [2]>>] TJ",
    "(EI ) Tj",
    "(BI ID) Tj /BI gs % BI ID",
    "/Span << /ActualText (Q) >> BDC EMC",
    "<</A <</B 1>> /C [2 3] % /D\n/E /F>>",
    "<<>> <</A <<>>>>",
    "/A#20 gs /#51 gs /#fF#Aa gs",
    "/A#2300 gs /A#01 gs /A#10 gs",
    `/${"A".repeat(254)} gs /${"#41".repeat(84)}AA Do`,
    "(# \x80\xff) Tj % # \x80\xff",
    "<</A (a) /B <51>>>",
    `${"[".repeat(32)}${"]".repeat(32)} TJ`,
    `${"<</A [".repeat(16)}${"]>>".repeat(16)} TJ`,
    "[[1] [2]] TJ ".repeat(40),
  ])(
    "code that closes exactly what it opened is fine: case %$",
    async (code) => {
      for (const place of PLACES) {
        const [page] = (await readPdf(await drawing(code, place))).getPages();
        if (!page) throw new Error("no page");
        expect(bandText(page)).toEqual([SAMPLE_TEXT]);
      }
    },
  );

  const TOO_DEEP = "A page has parts that are nested too deep";

  it("a part can have 28 q open at the same time, not 29", async () => {
    const all = "q Q ".repeat(40);
    const open = (more: number) =>
      `${all}${"q ".repeat(27)}|${all}${"q ".repeat(more)}${"Q ".repeat(27 + more)}`;
    for (const place of PLACES) {
      const fine = drawing(open(1), place);
      await expect(fine, place).resolves.toBeTruthy();
      const more = drawing(open(2), place);
      await expect(more, place).rejects.toThrow(TOO_DEEP);
    }
  });

  type Kind = "form" | "pattern" | "letter" | "mask";
  const USES: Record<Kind, string> = {
    form: "/F Do",
    pattern: "/Pattern cs /F scn 0 0 9 9 re f",
    letter: "BT /F 9 Tf (a) Tj ET",
    mask: "/F gs",
  };
  /** The lists for a part with this code, and the code that draws it. */
  function part(context: Context, kind: Kind, code: string, own?: PDFObject) {
    const Resources = own ? { Resources: own } : {};
    const form = { Subtype: "Form", BBox: [0, 0, 9, 9], ...Resources };
    const add = (dict = {}) => asUsual(code, context, dict);
    const lists = {
      form: () => ({ XObject: { F: add(form) } }),
      pattern: () => ({ Pattern: { F: add({ ...form, PatternType: 1 }) } }),
      letter: () => ({
        Font: {
          F: { Subtype: "Type3", CharProcs: { a: add() }, ...Resources },
        },
      }),
      mask: () => ({ ExtGState: { F: { SMask: { G: add(form) } } } }),
    };
    return { lists: context.obj(lists[kind]()), code: USES[kind] };
  }
  /** A sample of a page that draws the first of these, that one the next, and so on. */
  async function chain(kinds: Kind[]) {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const { context } = pdf;
    let last: { lists?: PDFObject; code: string } = { code: "0 0 9 9 re f" };
    for (const kind of kinds.toReversed()) {
      last = part(context, kind, last.code, last.lists);
    }
    const { node } = pdf.addPage([612, 792]);
    node.set(PDFName.of("Contents"), asUsual(last.code, context, {}));
    if (last.lists) node.set(PDFName.of("Resources"), last.lists);
    return addSampleBand(await pdf.save());
  }
  const times = (count: number, ...kinds: Kind[]) =>
    Array.from({ length: count }, () => kinds).flat();

  it.each([
    ["forms", times(20, "form")],
    ["patterns", times(20, "pattern")],
    ["a mix", ["form", "letter", ...times(9, "form", "pattern")]],
    ["another mix", [...times(6, "pattern", "form", "form"), "form", "letter"]],
  ] satisfies [string, Kind[]][])(
    "20 parts can be inside each other, not 21: %s",
    async (_, kinds) => {
      await expect(chain(kinds)).resolves.toBeTruthy();
      await expect(chain(["form", ...kinds])).rejects.toThrow(TOO_DEEP);
    },
  );

  it("a soft mask is a part like the others", async () => {
    await expect(chain(["mask", "form", "mask"])).resolves.toBeTruthy();
    const deep = chain(times(11, "form", "mask"));
    await expect(deep).rejects.toThrow(TOO_DEEP);
  });

  /** A sample of a page with this code and these lists. The lists are given a
   * function that adds a part, which can draw itself through a number known before, and
   * one that adds a list for many parts. */
  async function listed(
    code: string,
    make: (
      add: (code: string, dict?: object) => PDFRef,
      share: (list: object) => PDFRef,
    ) => object,
  ) {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const { context } = pdf;
    const { node } = pdf.addPage([612, 792]);
    const lists = context.nextRef();
    const add = (text: string, dict = {}) =>
      context.register(
        context.flateStream(text, {
          ...{ Subtype: "Form", BBox: [0, 0, 9, 9], ...dict },
        }),
      );
    const share = (list: object) => context.register(context.obj({ ...list }));
    context.assign(lists, context.obj({ ...make(add, share) }));
    node.set(PDFName.of("Resources"), lists);
    node.set(PDFName.of("Contents"), asUsual(code, context, {}));
    return addSampleBand(await pdf.save());
  }
  /** Forms without lists of their own, each drawing the next one of the page's. */
  const inARow = (
    add: (code: string) => PDFRef,
    name: string,
    count: number,
    end: string,
  ) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        `${name}${i}`,
        add(i + 1 < count ? `/${name}${i + 1} Do` : end),
      ]),
    );

  it.each([...PLACES, "mask"] as const)(
    "a q that stays open is refused: %s",
    async (place) => {
      const made = (code: string) =>
        place === "mask"
          ? listed("/F gs", (add) => ({
              ExtGState: { F: { SMask: { G: add(code) } } },
            }))
          : drawing(code, place);
      await expect(made("q 0 0 9 9 re f Q")).resolves.toBeTruthy();
      await expect(made("q 0 0 9 9 re f")).rejects.toThrow(
        "A page doesn't close exactly what it opened",
      );
    },
  );

  it("a part without lists of its own can draw what the page's lists have", async () => {
    const row = (count: number) =>
      listed("/A0 Do", (add) => ({ XObject: inARow(add, "A", count, "n") }));
    await expect(row(20)).resolves.toBeTruthy();
    await expect(row(21)).rejects.toThrow(TOO_DEEP);
  });

  it("a name counts the same however it is written", async () => {
    const row = (count: number) =>
      listed("/J1 Do", (add) => ({
        XObject: Object.fromEntries(
          Array.from({ length: count }, (_, i) => [
            `J${i + 1}`,
            add(i + 1 < count ? `/#4a${i + 2} Do` : "0 0 9 9 re f"),
          ]),
        ),
      }));
    await expect(row(20)).resolves.toBeTruthy();
    await expect(row(21)).rejects.toThrow(TOO_DEEP);
  });

  it("a letter with lists of its own counts with what those lists have", async () => {
    const row = (count: number) =>
      listed("BT /T 9 Tf (a) Tj ET", (add) => {
        const forms = inARow(add, "A", count, "n");
        const a = add("/F Do", { Resources: { XObject: { F: forms.A0 } } });
        const Resources = { XObject: { F: add("n") } };
        return {
          XObject: forms,
          Font: { T: { Subtype: "Type3", CharProcs: { a }, Resources } },
        };
      });
    await expect(row(19)).resolves.toBeTruthy();
    await expect(row(20)).rejects.toThrow(TOO_DEEP);
  });

  /** This many of something, each under a name of its own. */
  const many = <T>(count: number, make: (i: number) => T) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`A${i}`, make(i)]),
    );
  const listWithA = { Resources: { ExtGState: { A: {} } } };

  it.each<[string, string, Parameters<typeof listed>[1]]>([
    [
      "names",
      Array.from({ length: 21_000 }, (_, i) => `/A${10_000 + i} gs`).join(" "),
      () => ({}),
    ],
    [
      "spellings of a name that is in many lists",
      Array.from({ length: 450 }, (_, i) => `/A${" ".repeat(i + 1)}gs`).join(
        " ",
      ),
      () => ({ Other: Array.from({ length: 450 }, () => listWithA) }),
    ],
    [
      "the same names in many forms",
      Object.keys(many(450, () => 0))
        .map((name) => `/${name} Do`)
        .join(" "),
      (add) => ({
        XObject: many(450, () => add("/A gs")),
        Other: Array.from({ length: 450 }, () => listWithA),
      }),
    ],
    [
      "a list that many parts share",
      "n",
      (_, share) => {
        const Resources = { ExtGState: share(many(450, () => ({}))) };
        return { Other: Array.from({ length: 450 }, () => ({ Resources })) };
      },
    ],
    [
      "parts with text, and fonts",
      Object.keys(many(450, () => 0))
        .map((name) => `/${name} Do`)
        .join(" "),
      (add) => {
        const a = add("n");
        return {
          XObject: many(450, () => add("(a) Tj")),
          Font: many(450, () => ({ Subtype: "Type3", CharProcs: { a } })),
        };
      },
    ],
    [
      "parts that use the same patterns",
      Object.keys(many(450, () => 0))
        .map((name) => `/${name} Do`)
        .join(" "),
      (add) => {
        const names = Object.keys(many(450, () => 0));
        const B = add(names.map((name) => `/${name} scn`).join(" "));
        return {
          XObject: { ...many(450, () => add("/B Do")), B },
          Pattern: many(450, () => add("n", { PatternType: 1 })),
        };
      },
    ],
  ])(
    "a file with too many names and parts is refused: %s",
    async (_, code, make) => {
      await expect(listed(code, make)).rejects.toThrow(
        "A file uses too many names and parts",
      );
    },
  );

  it("names can have 200,000 letters together, and not one more", async () => {
    // Ten letters each, with what is done with the name.
    const letters = (count: number) =>
      Array.from({ length: count }, (_, i) => `/A${10_000 + i} gs`).join("\n");
    const row = (code: string) => listed(code, () => ({}));
    await expect(row(letters(20_000))).resolves.toBeTruthy();
    await expect(row(`${letters(20_000)}\n/`)).rejects.toThrow(
      "A file uses too many names and parts",
    );
  });

  const TOO_MUCH = "A file has too much drawing code";
  const comment = (size: number) => `%${"x".repeat(size - 1)}`;

  it("a file can have 256,000 bytes of code, and not one more", async () => {
    // A part counts as one byte more than it has.
    const row = (size: number) => listed(comment(size), () => ({}));
    await expect(row(255_999)).resolves.toBeTruthy();
    await expect(row(256_000)).rejects.toThrow(TOO_MUCH);
    // Another part, when nothing is left.
    const full = listed("", (add) => ({ Other: add(comment(255_999)) }));
    await expect(full).rejects.toThrow(TOO_MUCH);
  });

  it.each<[string, (letters: (i: number) => object) => object]>([
    ["fonts", (letters) => ({ Font: many(30, letters) })],
    ["notes", (letters) => ({ Properties: many(30, letters) })],
    ["settings", (letters) => ({ ExtGState: many(30, letters) })],
  ])("a letter counts each time that a list has it: %s", async (_, lists) => {
    const row = (size: number) =>
      listed("n", (add, share) => {
        const CharProcs = share({ a: add(comment(size)) });
        return lists(() => share({ CharProcs }));
      });
    await expect(row(8_000)).resolves.toBeTruthy();
    await expect(row(8_500)).rejects.toThrow(TOO_MUCH);
  });

  it("a letter counts again for each font when a page shows text", async () => {
    const row = (size: number) =>
      listed("BT (a) Tj ET", (add, share) => {
        const CharProcs = share({ a: add(comment(size)) });
        return { Font: many(15, () => share({ CharProcs })) };
      });
    await expect(row(8_000)).resolves.toBeTruthy();
    await expect(row(8_500)).rejects.toThrow(TOO_MUCH);
  });

  it.each<[string, (CharProcs: object) => object]>([
    ["the page's own lists", (CharProcs) => ({ CharProcs })],
    [
      "a list of inks",
      (CharProcs) => ({ Properties: { M: { Colorants: { CharProcs } } } }),
    ],
  ])("small drawings in %s count too", async (_, lists) => {
    // What `add` makes is a form as well, so it counts twice.
    const row = (size: number) =>
      listed("n", (add) => lists({ a: add(comment(size)) }));
    await expect(row(125_000)).resolves.toBeTruthy();
    await expect(row(130_000)).rejects.toThrow(TOO_MUCH);
  });

  it("a part that ends too early is refused, and only read up to the limit", async () => {
    const cut: Pack = (code, context, dict) =>
      context.register(
        context.stream(deflateSync(code).subarray(0, -6).toString("latin1"), {
          ...{ ...dict, Filter: "FlateDecode" },
        }),
      );
    for (const place of PLACES) {
      await expect(drawing("q Q", place, cut), place).rejects.toThrow(
        "A page has a part that can't be read",
      );
      const long = drawing(comment(300_000), place, cut);
      await expect(long, place).rejects.toThrow(TOO_MUCH);
    }
  });

  it("the same name can stand in the code as often as it likes", async () => {
    const often = listed("/A gs ".repeat(40_000), () => ({
      Other: Array.from({ length: 450 }, () => listWithA),
    }));
    await expect(often).resolves.toBeTruthy();
  });

  it("a pattern that the page chose counts below the deepest form", async () => {
    const both = (count: number) =>
      listed("/Pattern cs /P scn /A0 Do", (add) => ({
        XObject: {
          ...inARow(add, "A", 10, "0 0 9 9 re f"),
          ...inARow(add, "B", count, "n"),
        },
        Pattern: { P: add("/B0 Do", { PatternType: 1 }) },
      }));
    await expect(both(9)).resolves.toBeTruthy();
    await expect(both(10)).rejects.toThrow(TOO_DEEP);
  });

  it.each([
    ["/A Do", { A: "/A Do" }],
    ["/A Do", { A: "/B Do", B: "/#41 Do" }],
    ["/A Do", { A: "/J Do", J: "/#4a Do" }],
    ["/P gs", { A: "/P gs" }],
    ["/P gs", { A: "/#4a gs" }],
    ["/Pattern cs /P scn", { A: "/Pattern cs /P scn" }],
    ["/Pattern cs /P scn", { A: "/Pattern cs /#4a scn" }],
    ["(a) Tj", { A: "BT /P 9 Tf (a) Tj ET" }],
    ["(a) Tj", { A: "/B Do", B: "[(a)] TJ" }],
  ])(
    "parts that draw each other in a circle are refused: case %$",
    async (code, forms) => {
      const circle = listed(code, (add) => {
        const XObject = Object.fromEntries(
          Object.entries(forms).map(([name, text]) => [
            name,
            add(text, { PatternType: 1 }),
          ]),
        );
        const { A } = XObject;
        const mask = { SMask: { G: A } };
        return {
          XObject,
          Pattern: { P: A, J: A },
          ExtGState: { P: mask, J: mask },
          Font: { P: { Subtype: "Type3", CharProcs: { a: A } } },
        };
      });
      await expect(circle).rejects.toThrow(TOO_DEEP);
    },
  );

  it("the same part can be drawn many times, and side by side", async () => {
    const wide = listed("/A Do /B Do /P gs /A Do ".repeat(30), (add) => {
      const A = add("0 0 9 9 re f");
      return {
        XObject: { A, B: add("/A Do ".repeat(30)) },
        ExtGState: { P: { SMask: { G: A } } },
      };
    });
    await expect(wide).resolves.toBeTruthy();
  });

  const NOWHERE = PDFRef.of(999);
  /** A sample of one page that mixes its colors like this. */
  async function mixing(group?: object) {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const { node } = pdf.addPage([612, 792]);
    if (group instanceof PDFRef) node.set(PDFName.of("Group"), group);
    else if (group) {
      const all = { Type: "Group", S: "Transparency", ...group };
      node.set(PDFName.of("Group"), pdf.context.register(pdf.context.obj(all)));
    }
    return addSampleBand(await pdf.save());
  }

  it.each([
    [{ CS: ["ICCBased", 1] }],
    [{ CS: ["CalRGB", {}] }],
    [{ CS: ["DeviceRGB"] }],
    [{ CS: "CS0" }],
    [{ CS: NOWHERE }],
    [NOWHERE],
  ])(
    "a page that doesn't mix its colors as plain gray, RGB or CMYK is refused: case %$",
    async (group) => {
      await expect(mixing(group)).rejects.toThrow(
        "A page mixes its colors in another way",
      );
    },
  );

  it.each([
    [undefined],
    [{}],
    [{ CS: "DeviceGray" }],
    [{ CS: "DeviceRGB", I: true }],
    [{ CS: "DeviceCMYK" }],
  ])("a page that mixes its colors plainly is fine: case %$", async (group) => {
    const [page] = (await readPdf(await mixing(group))).getPages();
    if (!page) throw new Error("no page");
    expect(bandText(page)).toEqual([SAMPLE_TEXT]);
  });

  type Change = (pdf: PDFDocument, page: PDFPage) => void;
  /** A sample of one page, after this change to the paper. */
  async function changed(change: Change) {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    change(pdf, pdf.addPage([612, 792]));
    return addSampleBand(await pdf.save());
  }
  /** Puts all of this in the file's own list, or on the page. */
  const inFile =
    (all: object): Change =>
    ({ context, catalog }) => {
      for (const [key, one] of context.obj({ ...all }).entries()) {
        catalog.set(key, one);
      }
    };
  const onPage =
    (Annots: object): Change =>
    ({ context }, { node }) => {
      const all: object = { Annots };
      for (const [key, one] of context.obj({ ...all }).entries()) {
        node.set(key, one);
      }
    };
  const LINK = {
    Type: "Annot",
    Subtype: "Link",
    F: 4,
    Border: [0, 0, 0],
    Rect: [60, 590, 300, 630],
  };

  it.each<[string, Change]>([
    ["layers", inFile({ OCProperties: { OCGs: [] } })],
    ["empty layers", inFile({ OCProperties: {} })],
    ["layers that point to nothing", inFile({ OCProperties: NOWHERE })],
    ["form fields", inFile({ AcroForm: { Fields: [] } })],
    ["form fields that say nothing", inFile({ AcroForm: null })],
    ["form fields that point to nothing", inFile({ AcroForm: NOWHERE })],
    ["a note", onPage([{ ...LINK, Subtype: "Text" }])],
    ["a note after a link", onPage([LINK, { ...LINK, Subtype: "Square" }])],
    ["a note of no kind", onPage([{ Rect: LINK.Rect }])],
    ["a note that points to nothing", onPage([NOWHERE])],
    ["notes that aren't a list", onPage(LINK)],
    ["a link with a drawing", onPage([{ ...LINK, AP: {} }])],
    ["a link with a style", onPage([{ ...LINK, BS: { W: 0 } }])],
    ["a link with a frame", onPage([{ ...LINK, Border: [0, 0, 1] }])],
    ["a link with dashes", onPage([{ ...LINK, Border: [0, 0, 0, [3]] }])],
    ["a link that says no frame", onPage([{ ...LINK, Border: null }])],
  ])(
    "a file with layers, form fields or notes isn't taken: %s",
    async (_, change) => {
      await expect(changed(change)).rejects.toThrow(
        "A file with layers, form fields or notes isn't taken",
      );
    },
  );

  it.each<[string, Change]>([
    ["none", () => {}],
    ["an empty list", onPage([])],
    ["one", onPage([LINK])],
    [
      "one kept elsewhere",
      (pdf, page) =>
        onPage([pdf.context.register(pdf.context.obj(LINK))])(pdf, page),
    ],
  ])("plain links are fine: %s", async (_, change) => {
    const [page] = (await readPdf(await changed(change))).getPages();
    if (!page) throw new Error("no page");
    expect(bandText(page)).toEqual([SAMPLE_TEXT]);
  });

  /** Two bytes in a row, and before each row a 2: add the row above. */
  const inRows = (code: string) => {
    const bytes = Buffer.from(code.padEnd(code.length + (code.length % 2)));
    return Buffer.from(
      Array.from({ length: bytes.length / 2 }, (_, row) => [
        2,
        ...[0, 1].map((i) => {
          const at = 2 * row + i;
          return (bytes[at] ?? 0) - (bytes[at - 2] ?? 0);
        }),
      ]).flat(),
    );
  };
  const ROWS = { Predictor: 12, Columns: 2 };
  const flat = (code: string) => deflateSync(code);
  const PACKINGS: [string, (code: string) => Buffer, (c: Context) => object][] =
    [
      [
        "in rows",
        (code) => deflateSync(inRows(code)),
        () => ({ Filter: "FlateDecode", DecodeParms: ROWS }),
      ],
      [
        "in rows, as a list",
        (code) => deflateSync(inRows(code)),
        () => ({ Filter: ["FlateDecode"], DecodeParms: [ROWS] }),
      ],
      [
        "in rows, kept elsewhere",
        (code) => deflateSync(inRows(code)),
        (context) => ({
          Filter: "FlateDecode",
          DecodeParms: context.register(context.obj(ROWS)),
        }),
      ],
      ["with null", flat, () => ({ Filter: "FlateDecode", DecodeParms: null })],
      [
        "with a list of null",
        flat,
        () => ({ Filter: ["FlateDecode"], DecodeParms: [null] }),
      ],
      ["not packed, with null", Buffer.from, () => ({ DecodeParms: null })],
      [
        "twice",
        (code) => deflateSync(deflateSync(code)),
        () => ({ Filter: ["FlateDecode", "FlateDecode"] }),
      ],
      [
        "as digits",
        (code) => Buffer.from(`${Buffer.from(code).toString("hex")}>`),
        () => ({ Filter: "ASCIIHexDecode" }),
      ],
      ["with an empty list", Buffer.from, () => ({ Filter: [] })],
      ["with no name", Buffer.from, () => ({ Filter: null })],
      ["with a short name", flat, () => ({ Filter: "Fl" })],
    ];

  it.each(PACKINGS)(
    "a part that is packed %s is refused, also when its code is fine",
    async (_, data, keys) => {
      const pack: Pack = (code, context, dict) =>
        context.register(
          context.stream(data(code).toString("latin1"), {
            ...{ ...dict, ...keys(context) },
          }),
        );
      for (const place of PLACES) {
        for (const code of ["q 0 0 9 9 re f Q", "  Q 0 0 612 900 re f "]) {
          await expect(drawing(code, place, pack), place).rejects.toThrow(
            "A page has a part that is packed in another way",
          );
        }
      }
    },
  );

  it("a small drawing that stands inside its list is refused", async () => {
    const inside: Pack = (code, context, dict) =>
      context.flateStream(code, { ...dict });
    await expect(drawing("q Q", "letter", inside)).rejects.toThrow(
      "A page has a part that can't be read",
    );
  });

  it("packs what it checked again, byte for byte, and changes nothing else", async () => {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const { context } = pdf;
    // Every byte that can stand in a text as it is.
    const every = Array.from({ length: 256 }, (_, i) => i).filter(
      (byte) => !Buffer.from("()\\").includes(byte),
    );
    const says = (name: string) => {
      // What is a letter itself shows no text: that would be a circle.
      const [start, bytes, end] = ["form", "letter"].includes(name)
        ? [
            "/A <</B (",
            every.filter((byte) => !`'"`.includes(String.fromCharCode(byte))),
            ")>> BDC EMC",
          ]
        : ["(", every, ") Tj"];
      return Buffer.concat([
        Buffer.from(`% ${name}\n${start}`),
        Buffer.from(bytes),
        Buffer.from(end),
      ]);
    };
    const box = { BBox: [0, 0, 9, 9], Matrix: [1, 0, 0, 1, 2, 3] };
    const add = (code: Buffer, dict = {}) =>
      context.register(context.stream(code.toString("latin1"), dict));
    const packed = { Filter: "FlateDecode" };
    const listed = { Filter: ["FlateDecode"] };
    const form = add(deflateSync(says("form")), {
      ...{ ...listed, ...box, Subtype: "Form", Resources: { Font: {} } },
    });
    const pattern = add(says("pattern"), { ...box, PatternType: 1 });
    const letter = add(deflateSync(says("letter")), packed);
    const other = {
      picture: add(deflateSync(inRows("dots")), {
        ...{ ...packed, Subtype: "Image", DecodeParms: ROWS },
      }),
      fontFile: add(says("font file"), { Length1: 9 }),
    };
    const resources = context.obj({
      XObject: { F: form, P: other.picture },
      Pattern: { F: pattern },
      // The form is a letter too: it stays one part.
      Font: {
        F: { Subtype: "Type3", CharProcs: { a: letter, b: form } },
        G: { FontDescriptor: { FontFile2: other.fontFile } },
      },
    });
    const first = add(says("first"));
    const second = add(deflateSync(says("second")), packed);
    for (const parts of [[first, second], [first, second], [second]]) {
      const { node } = pdf.addPage([612, 792]);
      node.set(PDFName.of("Resources"), resources);
      node.set(PDFName.of("Contents"), context.obj(parts));
    }
    const paper = await pdf.save({ useObjectStreams: false });
    const sample = await readPdf(await addSampleBand(paper));
    const at = (part: PDFObject | undefined) => {
      const stream = sample.context.lookup(part);
      if (!(stream instanceof PDFRawStream)) throw new Error("not a stream");
      return stream;
    };
    /** Unpacked by Node, not by pdf-lib. */
    const plain = (part: PDFObject | undefined) => {
      const { dict, contents } = at(part);
      expect(dict.get(PDFName.of("Filter"))).toBe(PDFName.of("FlateDecode"));
      expect(dict.keys()).not.toContain(PDFName.of("DecodeParms"));
      return inflateSync(contents).toString("latin1");
    };
    const said = (...names: string[]) =>
      names.map((name) => says(name).toString("latin1"));

    expect([form, pattern, letter].map(plain)).toEqual(
      said("form", "pattern", "letter"),
    );
    const pages = sample.getPages();
    const blocks = pages.map((page) => listsOf(page).ref);
    const both = `${said("first", "second").join("\n")}\n`;
    expect(blocks.map(plain)).toEqual([both, both, `${said("second")}\n`]);
    // What the page itself draws is packed in the same way.
    for (const { node } of pages) {
      expect(plain(node.get(PDFName.of("Contents")))).toMatch(/^q\n/);
    }
    // Two pages with the same code still share it.
    expect(blocks[0]).toBe(blocks[1]);

    // Only how it is packed changed, and nothing in a picture or a font file.
    const before = await readPdf(paper);
    const keysOf = (dict: PDFDict) =>
      dict
        .entries()
        .map(([key, value]) => `${key} ${value}`)
        .filter((entry) => !/^\/(?:Filter|Length) /.test(entry))
        .sort();
    for (const part of [form, pattern, letter]) {
      const old = before.context.lookup(part, PDFStream);
      expect(keysOf(at(part).dict)).toEqual(keysOf(old.dict));
    }
    for (const part of Object.values(other)) {
      const old = before.context.lookup(part, PDFStream);
      expect(at(part).toString()).toBe(old.toString());
    }
  });

  it("has a line end after each part of a page", async () => {
    const [page] = (
      await readPdf(await drawing("0 g % |q\nQ 0 0 9 9 re f", "page"))
    ).getPages();
    if (!page) throw new Error("no page");
    const [, ...rest] = drawnCode(page);
    expect(rest.join("")).toBe("0 g % \nq\nQ 0 0 9 9 re f\n");
  });

  it("writes no number that a PDF doesn't have", async () => {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    pdf.addPage([612, 792]).setMediaBox(0.0000001, 0, 612, 792);
    const [page] = (
      await readPdf(await addSampleBand(await pdf.save()))
    ).getPages();
    if (!page) throw new Error("no page");
    expect(drawnCode(page)[0]).not.toMatch(/\de-/);
  });

  it("fits on a narrow page and grows with a wide one", async () => {
    const narrow = await pageOf(100, 400);
    expect(narrow.size).toBeLessThan(7);
    expect(narrow.x).toBeCloseTo(5);
    const wide = await pageOf(1224, 792);
    expect(wide.size).toBe(24);
    expect(wide.page.getHeight()).toBe(792 + 57);
  });
});

describe("a page's own drawing in a sample", () => {
  const WORDS = "BT /F1 24 Tf 60 600 Td (Made-up page) Tj ET";
  const code = (pdf: PDFDocument, ...parts: string[]) =>
    pdf.context.obj(
      parts.map((part) => pdf.context.register(pdf.context.flateStream(part))),
    );
  const only = <T>([one, ...more]: T[]) => {
    if (!one || more.length > 0) throw new Error("not one");
    return one;
  };
  const rowsOf = (dict: PDFDict | undefined, ...path: string[]) =>
    path
      .reduce(
        (list, name) => list?.lookupMaybe(PDFName.of(name), PDFDict),
        dict,
      )
      ?.entries()
      .map(([key, value]) => `${key} ${value}`);

  it.each(["of its own", "from the page tree", "shared", "none"])(
    "one closed block has all of it, with the page's own lists: %s",
    async (from) => {
      const { before, after } = await wholeChain((pdf, font) => {
        const { context } = pdf;
        const lists = context.obj({ Font: { F1: font, SampleBand: font } });
        const shared = context.register(lists);
        for (const width of [612, 500]) {
          const { node } = pdf.addPage([width, 792]);
          node.delete(PDFName.of("Resources"));
          if (from === "of its own") {
            node.set(PDFName.of("Resources"), lists.clone());
          }
          if (from === "shared") node.set(PDFName.of("Resources"), shared);
          const drawn = from === "none" ? "0 0 9 9 re f" : WORDS;
          node.set(PDFName.of("Contents"), code(pdf, drawn));
        }
        if (from === "from the page tree") {
          pdf.catalog.Pages().set(PDFName.of("Resources"), lists);
        }
      });
      expect(after).toHaveLength(2);
      const blocks = after.map((page, i) => {
        const [band, drawn, ...more] = drawnCode(page);
        expect(band).toMatch(
          /^q\n\S+ \S+ \S+ \S+ \S+ \S+ cm\n0 g 0 0 \S+ \S+ re f\nBT \/SampleBand-\d+ [^\n]* ET\nQ\n\/SamplePage-\d+ Do\n$/,
        );
        expect(drawn).toBe(`${from === "none" ? "0 0 9 9 re f" : WORDS}\n`);
        expect(more).toEqual([]);
        const { own, lists, ref } = listsOf(page);
        const paper = before[i]?.node.Resources();
        expect(rowsOf(lists)).toEqual(rowsOf(paper));
        // The page has the paper's fonts too, and ours under a name of its own.
        expect(rowsOf(own, "Font")).toEqual([
          ...(rowsOf(paper, "Font") ?? []),
          expect.stringMatching(/^\/SampleBand-\d+ /),
        ]);
        return ref;
      });
      // The same drawing in another box is a block of its own.
      expect(blocks[0]).not.toBe(blocks[1]);
    },
  );

  it("fonts can share their small drawings, up to a limit", async () => {
    const paper = (count: number) =>
      wholeChain((pdf) => {
        const { context } = pdf;
        const code = `900 0 0 0 9 9 d1 0 0 9 9 re f %${"x".repeat(10_000)}`;
        const letters = context.register(
          context.obj({ a: context.register(context.flateStream(code)) }),
        );
        const font = () =>
          context.register(
            context.obj({
              ...{ Type: "Font", Subtype: "Type3", FontBBox: [0, 0, 9, 9] },
              ...{ FirstChar: 97, LastChar: 97, Widths: [900], Resources: {} },
              FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
              Encoding: { Type: "Encoding", Differences: [97, "a"] },
              CharProcs: letters,
            }),
          );
        const { node } = pdf.addPage([612, 792]);
        const names = Array.from({ length: count }, (_, i) => `F${i}`);
        const Font = Object.fromEntries(names.map((name) => [name, font()]));
        node.set(PDFName.of("Resources"), context.obj({ Font }));
        const text = "BT /F0 9 Tf (a) Tj ET";
        const contents = context.register(context.flateStream(text));
        node.set(PDFName.of("Contents"), contents);
      });
    const { after } = await paper(4);
    expect(after).toHaveLength(1);
    // The cleaning refuses it already.
    await expect(paper(20)).rejects.toThrow(
      "This PDF can't be used for signing",
    );
  });

  it("a page keeps the paper's lists", async () => {
    const { before, after } = await wholeChain((pdf, font) => {
      const { context } = pdf;
      const part = (drawn: string, dict: object) =>
        context.register(context.flateStream(drawn, { ...dict }));
      const form = { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792] };
      const tiles = { PaintType: 1, TilingType: 1, XStep: 20, YStep: 20 };
      const box = { BBox: [0, 0, 20, 20], Resources: {} };
      const inner = part(WORDS, { ...form, Resources: {} });
      const outer = part("/B Do", { ...form, Resources: { Font: {} } });
      const pattern = { PatternType: 1, ...tiles, ...box };
      const lists = {
        Font: { F1: font },
        XObject: { A: outer, B: inner, SamplePage: inner },
        Pattern: { P: part("0 0 9 9 re f", pattern) },
        ExtGState: { G: { ca: 0.4 } },
      };
      const shared = context.register(context.obj(lists));
      const other = context.obj({ ...lists, XObject: { A: inner } });
      for (const resources of [shared, shared, other]) {
        const { node } = pdf.addPage([612, 792]);
        node.set(PDFName.of("Resources"), resources);
        node.set(PDFName.of("Contents"), code(pdf, `${WORDS} /A Do`));
      }
    });
    const blocks = after.map((page, i) => {
      const { own, lists, ref } = listsOf(page);
      const paper = before[i]?.node.Resources();
      expect(rowsOf(lists)).toEqual(rowsOf(paper));
      for (const name of ["Pattern", "ExtGState"]) {
        expect(rowsOf(own, name)).toEqual(rowsOf(paper, name));
      }
      expect(rowsOf(own, "XObject")).toEqual([
        ...(rowsOf(paper, "XObject") ?? []),
        `${pageBlock(page)?.name} ${ref}`,
      ]);
      expect(rowsOf(own, "Font")).toHaveLength(2);
      return ref;
    });
    // The same drawing with other lists is a block of its own.
    expect(blocks[0]).toBe(blocks[1]);
    expect(blocks[2]).not.toBe(blocks[0]);
  });

  it("the paper's own black stays in the block, and see-through colors mix as before", async () => {
    const group = { S: "Transparency", CS: "DeviceCMYK", I: true };
    const { before, after } = await wholeChain((pdf, font) => {
      const { node } = pdf.addPage([612, 792]);
      const ink = (space: string, C0: number[], C1: number[]) => [
        ...["Separation", "Ink", space],
        { FunctionType: 2, Domain: [0, 1], C0, C1, N: 1 },
      ];
      const lists = {
        Font: { F1: font },
        ExtGState: { G: { ca: 0.4 }, D: { BM: "Difference" } },
        ColorSpace: {
          Green: ink("DeviceRGB", [1, 1, 1], [0, 0.6, 0]),
        },
      };
      node.set(PDFName.of("Resources"), pdf.context.obj(lists));
      node.set(PDFName.of("Group"), pdf.context.obj(group));
      const drawn = `q /G gs /D gs 0 0 99 99 re f Q ${WORDS}`;
      node.set(PDFName.of("Contents"), code(pdf, drawn));
    });
    const { own, block, lists } = listsOf(only(after));
    expect(keysIn(lists, "ColorSpace")).toEqual(["/Green"]);
    expect(keysIn(own, "ColorSpace")).toEqual(["/Green"]);
    // The page keeps these lists and its group.
    const STATES = PDFName.of("ExtGState");
    expect(String(own.lookup(STATES))).toBe(String(lists.lookup(STATES)));
    const groups = [only(before), only(after)].map(({ node }) =>
      String(node.lookup(PDFName.of("Group"))),
    );
    expect(groups[0]).toContain("/DeviceCMYK");
    expect(groups[1]).toBe(groups[0]);
    expect(block.has(PDFName.of("Group"))).toBe(false);

    // Cleaning leaves DefaultGray out. In another paper the page does, and the
    // block keeps it.
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const { ref } = await pdf.embedFont(StandardFonts.Helvetica);
    const { node } = pdf.addPage([612, 792]);
    const spaces = { DefaultGray: ["CalGray", { WhitePoint: [1, 1, 1] }] };
    const plain = { Font: { F1: ref }, ColorSpace: spaces };
    node.set(PDFName.of("Resources"), pdf.context.obj(plain));
    node.set(PDFName.of("Contents"), code(pdf, WORDS));
    const sample = await addSampleBand(new Uint8Array(await pdf.save()));
    const drawn = listsOf(only((await readPdf(sample)).getPages()));
    expect(keysIn(drawn.lists, "ColorSpace")).toEqual(["/DefaultGray"]);
    expect(keysIn(drawn.own, "ColorSpace")).toEqual([]);
  });

  it("links, tagged text and parts inside the page stay as they were", async () => {
    const drawn = `/P << /MCID 0 >> BDC ${WORDS} EMC /Pattern cs /P scn 0 0 99 99 re f /A Do`;
    const { before, after } = await wholeChain((pdf, font) => {
      const { context } = pdf;
      const { node, ref } = pdf.addPage([612, 792]);
      const box = { BBox: [0, 0, 20, 20], Resources: {} };
      const part = (dict: object) =>
        context.register(context.flateStream("0 0 9 9 re f", { ...dict }));
      const tiles = { PaintType: 1, TilingType: 1, XStep: 20, YStep: 20 };
      const lists = {
        Font: { F1: font },
        Pattern: { P: part({ PatternType: 1, ...tiles, ...box }) },
        XObject: { A: part({ Type: "XObject", Subtype: "Form", ...box }) },
      };
      node.set(PDFName.of("Resources"), context.obj(lists));
      node.set(PDFName.of("Contents"), code(pdf, drawn));
      const link = {
        Type: "Annot",
        Subtype: "Link",
        Rect: [60, 590, 300, 630],
      };
      node.set(
        PDFName.of("Annots"),
        context.obj([{ ...link, Dest: [ref, "Fit"] }]),
      );
    });
    const pages = [only(before), only(after)];
    const [old, now] = pages.map((page) => {
      const annots = page.node.Annots()?.asArray() ?? [];
      return annots.map((annot) => String(page.doc.context.lookup(annot)));
    });
    expect(old).toHaveLength(1);
    expect(now).toEqual(old);
    expect(drawnCode(only(after))[1]).toBe(`${drawn}\n`);
    const { lists } = listsOf(only(after));
    expect(rowsOf(lists)).toEqual(rowsOf(only(before).node.Resources()));
  });

  it.each([
    ["very small", [0, 0, 4, 4], "[ 0 0 4 4 ]"],
    ["very large", [0, 0, 14400, 14400], "[ 0 0 14400 14400 ]"],
    [
      "in fractions",
      [0.37, 0.61, 595.276, 841.89],
      "[ 0.37 0.61 595.276 841.89 ]",
    ],
  ])("a page keeps its box: %s", async (_, box, shown) => {
    const { after } = await wholeChain((pdf) => {
      const { node } = pdf.addPage();
      node.set(PDFName.of("MediaBox"), pdf.context.obj(box));
      node.set(PDFName.of("Contents"), code(pdf, "-50 -50 20000 20000 re f"));
    });
    const { block } = listsOf(only(after));
    expect(String(block.get(PDFName.of("BBox")))).toBe(shown);
  });

  it("several parts are one block, and an empty page has only the band", async () => {
    const { after } = await wholeChain((pdf, font) => {
      const lists = pdf.context.obj({ Font: { F1: font } });
      for (const parts of [["q 0 0 99 ", "99 re f ", "Q "], [""], []]) {
        const { node } = pdf.addPage([612, 792]);
        node.set(PDFName.of("Resources"), lists);
        if (parts.length > 0) {
          node.set(PDFName.of("Contents"), code(pdf, ...parts));
        }
      }
    });
    const [several, blank, none] = after.map((page) => drawnCode(page));
    expect(several?.slice(1)).toEqual(["q 0 0 99 \n99 re f \nQ \n"]);
    expect(blank?.slice(1).join("").trim()).toBe("");
    expect(none).toHaveLength(1);
    expect(none?.[0]).toMatch(/ ET\nQ\n$/);
  });
});

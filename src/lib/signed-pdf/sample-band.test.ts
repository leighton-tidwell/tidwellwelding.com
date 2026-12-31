import { createHash } from "node:crypto";
import { PDFDict, PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { finishSignedPdf } from "./finish-signed-pdf";
import { LAYOUT_VERSION } from "./page-texts";
import { bandText, drawnCode, readPdf } from "./read-back";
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
  const code = context.stream("BT /F1 20 Tf 100 300 Td (Invented) Tj ET q");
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
        // The band is closed, then only the old box can be drawn in.
        expect(band).toMatch(/\nQ\nq 20 30 612 612 re W n\n$/);
        expect(rest).toEqual([
          "BT /F1 20 Tf 100 300 Td (Invented) Tj ET q",
          "\n",
          "Q\n",
        ]);
        const fonts = page.node
          .Resources()
          ?.lookup(PDFName.of("Font"), PDFDict);
        expect(fonts?.keys()).toHaveLength(2);
      }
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

  /** A page that draws this code, or a part of it that does. */
  async function drawing(text: string, place: (typeof PLACES)[number]) {
    const code = place === "page" ? text : text.replaceAll("|", "\n");
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const { context } = pdf;
    const { node } = pdf.addPage([612, 792]);
    const add = (dict = {}) =>
      context.register(context.flateStream(code, dict));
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
      context.obj(parts.map((part) => context.register(context.stream(part)))),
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
  ])(
    "a page that closes more than it opened, or can't be followed, is refused: %s",
    async (code) => {
      for (const place of PLACES) {
        await expect(drawing(code, place), place).rejects.toThrow(
          "A page closes more than it opened",
        );
      }
    },
  );

  it.each([
    "q Q q q Q",
    "q|Q",
    "(Q) Tj [(Q) 20 (a(Q)Q)] TJ (\\)Q\\() Tj",
    "% Q\n/Q gs /Q1 Do",
    "<</Q /Q>> <51> Tj",
    "[[1] <</A [2]>>] TJ",
    "(EI ) Tj",
    "(BI ID) Tj /BI gs % BI ID",
  ])("a Q that closes nothing else is fine: %s", async (code) => {
    for (const place of PLACES) {
      const [page] = (await readPdf(await drawing(code, place))).getPages();
      if (!page) throw new Error("no page");
      expect(bandText(page)).toEqual([SAMPLE_TEXT]);
    }
  });

  it("has a line end after each part of a page", async () => {
    const [page] = (
      await readPdf(await drawing("0 g % |q\nQ 0 0 9 9 re f", "page"))
    ).getPages();
    if (!page) throw new Error("no page");
    const [, ...rest] = drawnCode(page);
    expect(rest.join("")).toBe("0 g % \nq\nQ 0 0 9 9 re f\nQ\n");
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

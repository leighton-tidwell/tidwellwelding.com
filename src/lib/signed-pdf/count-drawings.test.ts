import { createHash } from "node:crypto";
import { type PDFContext, PDFDocument, PDFName, type PDFObject } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { cleanOriginal } from "./clean-original";
import { finishSignedPdf } from "./finish-signed-pdf";
import { LAYOUT_VERSION, type SignatureFacts } from "./page-texts";
import { facts } from "./sample-facts";

type Keys = NonNullable<Parameters<PDFContext["stream"]>[1]>;
type Lists = Record<string, Keys>;
type Add = (keys?: Keys) => PDFObject;

/** A made-up paper with this many pages that all have the same lists. `parts` gives
 * the lists, and what the pages draw if that isn't one part they share. */
async function paper(
  parts: (add: Add) => { lists?: Lists; contents?: PDFObject[] },
  pages = 1,
) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context } = pdf;
  const add: Add = (keys = {}) => context.register(context.stream("n ", keys));
  const { lists = {}, contents = [add()] } = parts(add);
  const resources = context.register(context.obj(lists));
  const all = context.register(context.obj(contents));
  for (let i = 0; i < pages; i++) {
    const { node } = pdf.addPage([300, 400]);
    node.set(PDFName.of("Resources"), resources);
    node.set(PDFName.of("Contents"), all);
  }
  return pdf.save({ addDefaultPage: false });
}
const copy = (bytes: Uint8Array, more: Partial<SignatureFacts> = {}) =>
  finishSignedPdf(bytes, LAYOUT_VERSION, {
    ...{ ...facts, ...more },
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });

const FORM = { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9] };
const TILE = {
  ...{ Type: "Pattern", PatternType: 1, PaintType: 1, TilingType: 1 },
  ...{ BBox: [0, 0, 9, 9], XStep: 9, YStep: 9, Resources: {} },
};
const many = <T>(count: number, make: (i: number) => T) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`A${i}`, make(i)]),
  );
/** A font whose letters are small drawings. */
const font = (count: number, letter: () => PDFObject) => ({
  ...{ Type: "Font", Subtype: "Type3", FontBBox: [0, 0, 9, 9] },
  ...{ FontMatrix: [1, 0, 0, 1, 0, 0], CharProcs: many(count, letter) },
  ...{ Encoding: { Differences: [97, "A0"] }, Widths: [9] },
  ...{ FirstChar: 97, LastChar: 97, Resources: {} },
});
const TOO_MANY = "A file has too many separate drawings";
const REFUSED = "This PDF can't be used for signing";

describe("the separate drawings of a paper", () => {
  // Each has one part that the page itself draws, or only those.
  it.each<[string, (count: number) => Parameters<typeof paper>[0]]>([
    [
      "parts of a page",
      (count) => (add) => ({
        contents: Array.from({ length: count }, () => add()),
      }),
    ],
    [
      "forms",
      (count) => (add) => ({
        lists: { XObject: many(count - 1, () => add(FORM)) },
      }),
    ],
    [
      "patterns",
      (count) => (add) => ({
        lists: { Pattern: many(count - 1, () => add(TILE)) },
      }),
    ],
    [
      "letters",
      (count) => (add) => ({
        lists: { Font: { F: font(count - 1, () => add()) } },
      }),
    ],
    [
      "all of these together",
      (count) => (add) => ({
        contents: [add(), add()],
        lists: {
          XObject: many(10, () => add(FORM)),
          Pattern: many(10, () => add(TILE)),
          Font: { F: font(count - 22, () => add()) },
        },
      }),
    ],
  ])("can be 32, and not one more: %s", async (_, parts) => {
    const most = await paper(parts(32));
    const { bytes } = await cleanOriginal(most);
    for (const file of [most, bytes]) {
      await expect(copy(file)).resolves.toBeTruthy();
    }
    for (const count of [33, 1_028]) {
      const more = await paper(parts(count));
      await expect(cleanOriginal(more), `${count}`).rejects.toThrow(REFUSED);
      await expect(copy(more), `${count}`).rejects.toThrow(TOO_MANY);
    }
  });

  it("count once however often they are used, and also when nothing uses them", async () => {
    /** 32 parts, each of them used often, and more that nothing uses. */
    const often = (unused: number) =>
      paper((add) => {
        const [own, form, tile, letter] = [add(), add(FORM), add(TILE), add()];
        for (let i = 0; i < 28 + unused; i++) add(FORM);
        return {
          contents: Array.from({ length: 40 }, () => own),
          lists: {
            XObject: many(40, () => form),
            Pattern: many(40, () => tile),
            Font: many(40, () => font(40, () => letter)),
          },
        };
      }, 40);
    await expect(copy(await often(0))).resolves.toBeTruthy();
    const more = await often(1);
    await expect(copy(more)).rejects.toThrow(TOO_MANY);
    // What nothing uses isn't in the cleaned file.
    const { bytes } = await cleanOriginal(more);
    await expect(copy(bytes)).resolves.toBeTruthy();
  });

  it("are counted before anything is drawn", async () => {
    const more = await paper((add) => ({
      lists: { XObject: many(32, () => add(FORM)) },
    }));
    // A title that can't be printed would stop the signature pages.
    const bad = copy(more, { title: "\u{1f600}" });
    await expect(bad).rejects.toThrow(TOO_MANY);
  });
});

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFPage,
  PDFStream,
  StandardFonts,
} from "pdf-lib";
import { SignedPdfError } from "./signature-page";

/** What the band says. */
export const SAMPLE_TEXT = "SAMPLE. Nobody signed this.";

/** On a page as wide as Letter. A wider page gets a bigger band. */
const LETTER_WIDTH = 612;
const TEXT_SIZE = 12;
/** All as a part of the text's size. */
const BAND = 2.375;
const BASELINE = 0.83;
const LINE = 0.0625;

type Point = [x: number, y: number];
type Sides = [left: number, low: number, right: number, top: number];

/** What a reader shows of the page, before it is turned. */
function shownBox(page: PDFPage): Sides {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  return [
    Math.max(media.x, crop.x),
    Math.max(media.y, crop.y),
    Math.min(media.x + media.width, crop.x + crop.width),
    Math.min(media.y + media.height, crop.y + crop.height),
  ];
}

/** Where a reader sees the page's top: its left end, the way to the right, the
 * way up and how long it is. */
function topOf([left, low, right, top]: Sides, angle: number) {
  const wide = right - left;
  const high = top - low;
  const turns: Record<
    number,
    { start: Point; along: Point; up: Point; width: number }
  > = {
    0: { start: [left, top], along: [1, 0], up: [0, 1], width: wide },
    90: { start: [left, low], along: [0, 1], up: [-1, 0], width: high },
    180: { start: [right, low], along: [-1, 0], up: [0, -1], width: wide },
    270: { start: [right, top], along: [0, -1], up: [1, 0], width: high },
  };
  const found = turns[((angle % 360) + 360) % 360];
  if (!found) throw new SignedPdfError("A page is turned in an unknown way");
  return found;
}

/**
 * The same PDF with a band above every page that says it is a sample. Each page
 * gets taller at the top that a reader sees, so the band covers nothing, and what
 * was cut off stays cut off. The same input always gives the same bytes. Only for
 * the sample: a signed copy never goes through here.
 */
export async function addSampleBand(
  bytes: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.load(bytes, {
    throwOnInvalidObject: true,
    updateMetadata: false,
  });
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const letters = font.encodeText(SAMPLE_TEXT).toString();
  const widthOfOne = font.widthOfTextAtSize(SAMPLE_TEXT, 1);

  for (const page of pdf.getPages()) {
    const box = shownBox(page);
    const [left, low, right, top] = box;
    const { start, along, up, width } = topOf(box, page.getRotation().angle);
    const size = Math.min(
      TEXT_SIZE * Math.max(1, width / LETTER_WIDTH),
      (0.9 * width) / widthOfOne, // It has to fit on a narrow page too.
    );
    const height = BAND * size;

    // Other pages can share these lists, so this page gets its own.
    const { node } = page;
    const resources = node.Resources()?.clone() ?? context.obj({});
    const fonts =
      resources.lookupMaybe(PDFName.of("Font"), PDFDict)?.clone() ??
      context.obj({});
    const name = fonts.uniqueKey("SampleBand");
    fonts.set(name, font.ref);
    resources.set(PDFName.of("Font"), fonts);
    node.set(PDFName.of("Resources"), resources);

    // The band comes first, and what the page draws stays inside its old box.
    const before = [
      "q",
      `${[...along, ...up, ...start].join(" ")} cm`,
      `0 g 0 0 ${width} ${LINE * size} re f`,
      `BT ${name} ${size} Tf ${(width - widthOfOne * size) / 2} ${BASELINE * size} Td ${letters} Tj ET`,
      "Q",
      `q ${left} ${low} ${right - left} ${top - low} re W n`,
      "",
    ].join("\n");
    const add = (code: string) => context.register(context.flateStream(code));
    const contents = node.Contents();
    const own = node.get(PDFName.of("Contents"));
    const parts = contents instanceof PDFArray ? contents.asArray() : [];
    if (contents instanceof PDFStream && own) parts.push(own);
    node.set(
      PDFName.of("Contents"),
      context.obj([add(before), ...parts, add("\nQ\n")]),
    );

    const [upX, upY] = up;
    const x = left + Math.min(0, upX * height);
    const y = low + Math.min(0, upY * height);
    const wide = right - left + Math.abs(upX * height);
    const high = top - low + Math.abs(upY * height);
    page.setMediaBox(x, y, wide, high);
    page.setCropBox(x, y, wide, high);
  }
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

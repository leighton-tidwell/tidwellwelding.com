import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFPage,
  PDFRawStream,
} from "pdf-lib";

/** For the tests: what a finished file really says, read from its bytes. */
export const readPdf = (bytes: Uint8Array) =>
  PDFDocument.load(bytes, { updateMetadata: false });

const decode = (stream: unknown) => {
  if (!(stream instanceof PDFRawStream)) throw new Error("not a stream");
  return Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
};

/** Each drawn piece of text, its letters found as a PDF reader finds them. Only
 * text in the page's two dark colors counts: white text is as good as missing. */
export function drawnText(page: PDFPage) {
  const fonts = page.node.Resources()?.lookup(PDFName.of("Font"), PDFDict);
  const [, font] = fonts?.entries()[0] ?? [];
  const letters = new Map<string, string>();
  const { context } = page.doc;
  const toUnicode = context
    .lookup(font, PDFDict)
    .lookup(PDFName.of("ToUnicode"));
  for (const [, glyph = "", hex = ""] of decode(toUnicode).matchAll(
    /^<(\w{4})> <(\w+)>$/gm,
  )) {
    letters.set(glyph, Buffer.from(hex, "hex").swap16().toString("utf16le"));
  }
  return Array.from(
    drawnCode(page)
      .join("\n")
      .matchAll(
        /\n(?:0 0 0|0\.35 0\.35 0\.35) rg\n\S+ (\S+) Tf\s[^<]*?1 0 0 1 (\S+) (\S+) Tm\s+<(\w+)> Tj/g,
      ),
    ([, size, x, y, hex = ""]) => ({
      size: Number(size),
      x: Number(x),
      y: Number(y),
      text: hex.replace(/.{4}/g, (glyph) => letters.get(glyph) ?? "\0"),
    }),
  );
}

/** What the page draws, piece by piece, as code. */
export function drawnCode(page: PDFPage) {
  const contents = page.node.Contents();
  if (!(contents instanceof PDFArray)) throw new Error("no contents");
  return contents
    .asArray()
    .map((part) => decode(page.doc.context.lookup(part)));
}

/** The text of each sample band on the page. */
export const bandText = (page: PDFPage) =>
  Array.from(
    drawnCode(page)
      .join("\n")
      .matchAll(/\/SampleBand\S* \S+ Tf \S+ \S+ Td <(\w+)> Tj/g),
    ([, hex = ""]) => Buffer.from(hex, "hex").toString("latin1"),
  );

/** The signature pages as rows: a label, then each line of its text. Without
 * the title and the small type under it. A row that runs on to the next page has
 * its label there again, "(continued)", and is one row here. */
export async function readRows(bytes: Uint8Array, originalPages = 0) {
  const rows: string[][] = [];
  for (const page of (await readPdf(bytes)).getPages().slice(originalPages)) {
    let last = 0;
    for (const { size, x, y, text } of drawnText(page)) {
      if (size !== 9.5) continue;
      const row = rows.at(-1);
      if (row && x > 50) row.push(text);
      else if (row && last - y === 14) row[0] += text;
      else rows.push([text]);
      last = y;
    }
  }
  return rows.reduce<string[][]>((whole, [label = "", ...text]) => {
    const above = whole.at(-1);
    if (above && label === `${above[0]} (continued)`) above.push(...text);
    else whole.push([label, ...text]);
    return whole;
  }, []);
}

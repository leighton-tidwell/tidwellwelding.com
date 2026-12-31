import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFPage,
  PDFRawStream,
  PDFStream,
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
  const block = pageBlock(page)?.dict;
  const lists = block?.lookup(PDFName.of("Resources"), PDFDict);
  const resources = lists ?? page.node.Resources();
  const fonts = resources?.lookup(PDFName.of("Font"), PDFDict);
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

/** In a sample: the page's own drawing, which is one closed block there. */
export function pageBlock(page: PDFPage) {
  const parts = page.node
    .Resources()
    ?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  const names = parts?.keys().filter((key) => /^\/SamplePage-/.test(`${key}`));
  const name = names?.at(-1);
  const block = name && parts?.lookupMaybe(name, PDFStream);
  return block ? { name, dict: block.dict, code: decode(block) } : undefined;
}

/** What the page draws, piece by piece, as code. In a sample the band is the first
 * piece and the page's own drawing the second. */
export function drawnCode(page: PDFPage) {
  const contents = page.node.Contents();
  const parts = contents instanceof PDFArray ? contents.asArray() : [contents];
  const block = pageBlock(page);
  return [
    ...parts.map((part) => decode(page.doc.context.lookup(part))),
    ...(block ? [block.code] : []),
  ];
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

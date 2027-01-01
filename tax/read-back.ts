import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFName,
  type PDFObject,
  type PDFPage,
  PDFRawStream,
} from "pdf-lib";

/** For the tests: the content of a stream. */
export const text = (object: PDFObject | undefined) => {
  if (!(object instanceof PDFRawStream)) throw new Error("not a stream");
  return Buffer.from(decodePDFRawStream(object).decode()).toString("latin1");
};
/** The page's code, part by part. */
export function contents(page: PDFPage) {
  const parts = page.node.Contents();
  const list = parts instanceof PDFArray ? parts.asArray() : [parts];
  return list.map((part) => text(page.doc.context.lookup(part)));
}

/** The letters that a font of the page can print, as a PDF reader finds them. */
export function lettersOf(page: PDFPage, font: string) {
  const fonts = page.node.Resources()?.lookup(PDFName.of("Font"), PDFDict);
  const map = fonts?.lookup(PDFName.of(font), PDFDict);
  const pairs = text(map?.lookup(PDFName.of("ToUnicode"))).matchAll(
    /^<(\w{4})> <(\w+)>$/gm,
  );
  return new Map(
    Array.from(pairs, ([, glyph = "", hex = ""]) => [
      glyph,
      Buffer.from(hex, "hex").swap16().toString("utf16le"),
    ]),
  );
}

/** Each text we drew on the page, and the page's code with those texts in plain
 * letters and without the names that pdf-lib makes up. */
export function drawn(page: PDFPage) {
  const texts: { text: string; x: number; y: number; size: number }[] = [];
  const code = contents(page)
    .join("\n")
    .replace(/\/GS-\d+ gs/g, "/GS gs")
    .replace(
      /\/(\S+) (\S+) Tf\n(\S+ TL\n\S+ \S+ \S+ \S+ (\S+) (\S+) Tm)\n<(\w+)> Tj/g,
      (_, font, size, place, x, y, glyphs: string) => {
        const letters = lettersOf(page, font);
        const said = glyphs.replace(/.{4}/g, (g) => letters.get(g) ?? "\0");
        texts.push({ text: said, x: +x, y: +y, size: +size });
        return `${size} Tf\n${place}\n(${said}) Tj`;
      },
    );
  return { texts, code };
}

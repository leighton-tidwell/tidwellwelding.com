import { PDFDocument, PDFName } from "pdf-lib";

/** A PDF with these parts, numbered from 1. The first is the catalog. Every letter
 * is one byte. */
export function writePdf(objects: string[], intro = "") {
  let text = `%PDF-1.4\n${intro}`;
  const offsets = objects.map((body, i) => {
    const at = text.length;
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return `${String(at).padStart(10, "0")} 00000 n \n`;
  });
  const size = objects.length + 1;
  const table = text.length;
  text += `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join("")}`;
  text += `trailer\n<</Size ${size}/Root 1 0 R>>\nstartxref\n${table}\n%%EOF\n`;
  return Uint8Array.from(text, (letter) => letter.charCodeAt(0));
}

/** A made-up PDF with this many empty pages, each with these entries. The same
 * bytes every time, so its SHA-256 can be on the list of test papers. Convex does
 * not deploy this file: its name has two dots. */
export function testPaper(name: string, pages: number, entries = "") {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`);
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Count ${pages}/Kids[${kids.join(" ")}]>>`,
    ...kids.map(
      () => `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]${entries}>>`,
    ),
  ];
  return writePdf(objects, `% Test paper: ${name}\n`);
}

/** The name that makes a test paper with one page exactly 4 MiB. */
export const BIGGEST = "x".repeat(4_193_975);

/** A made-up paper with this many pages that each have a drawing of their own. */
export async function drawnPaper(pages: number) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  for (let i = 0; i < pages; i++) {
    const drawing = pdf.context.register(pdf.context.stream("0 0 m n "));
    pdf.addPage().node.set(PDFName.of("Contents"), drawing);
  }
  return new Uint8Array(await pdf.save());
}

/** The made-up words of a test paper. Their SHA-256 is on the same list. */
export const testWords = (name: string) => ({
  title: `Test paper ${name.slice(0, 10)}`,
  editionLabel: "1.0",
  editionDate: "2027-01-02",
  act: "received" as const,
  statement: "I received this test paper.\nIt isn't a real one.",
  audience: "contractor" as const,
});

import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { drawnText, readPdf, readRows } from "./read-back";
import {
  addSignaturePages,
  type SignatureLine,
  timeLine,
  whyNotPrintable,
} from "./signature-page";

// Every name here is made up.
async function printWithId(recordId: string, ...lines: SignatureLine[]) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  await addSignaturePages(pdf, recordId, lines);
  return pdf.save();
}
const print = (...lines: SignatureLine[]) => printWithId("sample-1", ...lines);

describe("addSignaturePages", () => {
  it("prints the lines it is given and leaves no other mark", async () => {
    const bytes = await print({ label: "Reference", text: "sample-7" });
    expect(await readRows(bytes)).toEqual([["Reference", "sample-7"]]);
    const { ID, Info } = (await readPdf(bytes)).context.trailerInfo;
    expect([ID, Info]).toEqual([undefined, undefined]);
  });

  it.each([
    "Święcisława Żółć-Gęślą",
    "Nguyễn Thị Ánh Tuyết Đặng",
    "Αλέξανδρος Ώρίων Ϊάσων",
    "Щербак Ёжиков Їжакевич Ґалаґан",
  ])("prints %s, its accents typed whole or apart", async (name) => {
    for (const form of ["NFC", "NFD"]) {
      const bytes = await print({ label: "Name", text: name.normalize(form) });
      expect(await readRows(bytes)).toEqual([["Name", name]]);
      expect(whyNotPrintable(name.normalize(form))).toBeUndefined();
    }
  });

  const NO_LETTER = "has a character that can't be printed";
  it.each([
    ["a letter the font lacks", "Robin 漢", NO_LETTER],
    ["an accent the font has no letter for", "Robin q\u0301", NO_LETTER],
    ["an invisible character", "Robin\u202E", NO_LETTER],
    ["a code that is no character", "Robin\uFFFF", NO_LETTER],
    // These two are long. The answer still comes at once.
    ["a long run of accents", `a${"\u0301\u0316".repeat(49_999)}`, NO_LETTER],
    ["text without end", "\u{16D67}".repeat(500_000), "too long"],
    ["an empty field", " \n", "empty"],
  ])("refuses %s, naming the field and not the text", async (_, text, why) => {
    const start = performance.now();
    expect(whyNotPrintable(text)).toBe(why);
    expect(performance.now() - start).toBeLessThan(1000);
    const error = await print({ label: "Name", text }).catch((e) => e);
    expect(error.message).toBe(`Name: ${why}`);
  });

  it.each([
    ["can't be printed", "Name 漢"],
    ["is too long", "label words ".repeat(200)],
  ])("refuses a label that %s", async (why, label) => {
    await expect(print({ label, text: "Robin" })).rejects.toThrow(
      `A label ${why}`,
    );
  });

  it("never starts a page with a label that has no text beside it", async () => {
    const label = "Prénom, a label for two lines".normalize("NFD");
    for (let count = 42; count <= 50; count++) {
      const bytes = await print(
        { label: "Statement", text: Array(count).fill("line").join("\n") },
        { label, text: "Robin" },
      );
      const rows = await readRows(bytes);
      expect(rows[1]).toEqual([label.normalize("NFC"), "Robin"]);
      for (const page of (await readPdf(bytes)).getPages()) {
        const lines = drawnText(page).filter(({ size }) => size === 9.5);
        expect(lines.slice(0, 2).map(({ x }) => x)).toEqual([50, 185]);
      }
    }
  });

  it("runs long text on to more pages without losing any", async () => {
    const words = Array.from({ length: 1500 }, (_, i) => `word${i}`).join(" ");
    const name = "Samplestonebridger".repeat(40);
    const long = "Prénom, a label too long for one line of its column";
    const bytes = await print(
      { label: long.normalize("NFD"), text: `${words}\r\nend` },
      { label: "Name", text: name },
    );

    const rows = await readRows(bytes);
    expect(rows.map(([label, ...text]) => [label, text.join("")])).toEqual([
      [long, `${words}end`],
      ["Name", name],
    ]);
    const pdf = await readPdf(bytes);
    expect(pdf.getPageCount()).toBeGreaterThan(2);
    // About as wide as Noto Sans: enough to catch a line that runs off.
    const ruler = await pdf.embedFont(StandardFonts.Helvetica);
    for (const page of pdf.getPages()) {
      const lines = drawnText(page).filter(({ size }) => size === 9.5);
      expect(lines[0]?.x).toBe(50); // Every page starts with a label.
      for (const { x, y, text } of lines) {
        expect([50, 185]).toContain(x); // The two columns.
        expect(y).toBeGreaterThanOrEqual(50);
        const end = x + ruler.widthOfTextAtSize(text, 9.5);
        expect(end).toBeLessThan(x === 50 ? 185 : 580);
      }
    }
  });

  it.each([
    ["one page", "sample-7", 1],
    ["several pages", "sample-7", 60],
    ["a long ID", "sample-7-".repeat(60), 60],
  ])("shows the record ID in small type: %s", async (_, id, count) => {
    const lines = Array(count).fill({ label: "Line", text: "sample" });
    const bytes = await printWithId(id, ...lines);
    expect(await readRows(bytes)).toHaveLength(count);
    const pdf = await readPdf(bytes);
    const ruler = await pdf.embedFont(StandardFonts.Helvetica);
    expect(pdf.getPageCount() > 1).toBe(count > 1);
    for (const [i, page] of pdf.getPages().entries()) {
      const [title, ...rest] = drawnText(page);
      const total = pdf.getPageCount();
      expect(title?.text).toBe(`Signature page ${i + 1} of ${total}`);
      const small = rest.filter(({ size }) => size === 7);
      expect(small.map(({ text }) => text).join("")).toBe(`Record ID: ${id}`);
      // Each line has its own height, above the first of the larger lines.
      const heights = [title, ...small, rest[small.length]].map((t) => t?.y);
      heights.slice(1).forEach((y = 0, i) => {
        expect((heights[i] ?? 0) - y).toBeGreaterThanOrEqual(10);
      });
      for (const { x, text } of small) {
        expect(x + ruler.widthOfTextAtSize(text, 7)).toBeLessThan(580);
      }
    }
  });

  it.each([
    ["too long", "sample-".repeat(999)],
    ["empty", ""],
  ])("refuses a record ID that is %s", async (why, id) => {
    const line = { label: "Name", text: "Robin" };
    await expect(printWithId(id, line)).rejects.toThrow(`Record ID: ${why}`);
  });

  it.each([
    ["2026-01-15T18:00:00Z", "6:00:00 PM", "January 15, 2026, 12:00:00 PM CST"],
    ["2026-07-15T04:30:00Z", "4:30:00 AM", "July 14, 2026, 11:30:00 PM CDT"],
    ["2026-03-08T07:59:59Z", "7:59:59 AM", "March 8, 2026, 1:59:59 AM CST"],
    ["2026-03-08T08:00:00Z", "8:00:00 AM", "March 8, 2026, 3:00:00 AM CDT"],
    ["2026-11-01T06:30:00Z", "6:30:00 AM", "November 1, 2026, 1:30:00 AM CDT"],
    ["2026-11-01T07:30:00Z", "7:30:00 AM", "November 1, 2026, 1:30:00 AM CST"],
  ])("prints %s as %s UTC and %s", async (instant, utc, central) => {
    const [row] = await readRows(
      await print(timeLine("Signed", Date.parse(instant))),
    );
    const day = Number(instant.slice(8, 10)); // Not always the shop's day.
    expect(row?.[1]).toContain(` ${day}, 2026, ${utc} UTC`);
    expect(row?.[2]).toBe(`${central} (Central)`);
  });

  it("refuses a time that is none", () => {
    expect(() => timeLine("Signed", Number.NaN)).toThrow(
      /^Signed: not a valid time$/,
    );
  });
});

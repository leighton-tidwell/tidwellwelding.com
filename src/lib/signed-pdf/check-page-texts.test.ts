import { createHash } from "node:crypto";
import fontkit from "@pdf-lib/fontkit";
import {
  decodePDFRawStream,
  PDFArray,
  PDFDocument,
  PDFName,
  type PDFPage,
  PDFRawStream,
} from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { PAGES_MAX, whyNotOnPages } from "./check-page-texts";
import { NOTO_SANS_BASE64 } from "./noto-sans";
import {
  type FieldName,
  fingerprint,
  isRecordId,
  type PageTexts,
  pageRows,
  pageTexts,
  RECORD_ID_STAND_IN,
  SIGNED_AT_STAND_IN,
  type SignatureFacts,
  timeText,
} from "./page-texts";
import { drawnText, readPdf, readRows } from "./read-back";
import { facts } from "./sample-facts";
import { addSignaturePages, countSignaturePages } from "./signature-page";

const textsWith = (change: Partial<SignatureFacts>) =>
  pageTexts({ ...facts, ...change });

/** Also for the texts that `pageTexts` makes itself. */
function withText(name: FieldName, text: string): PageTexts {
  const texts = pageTexts(facts);
  const fields = texts.fields.map((f) =>
    f.name === name ? { ...f, text } : f,
  );
  return { ...texts, fields };
}

async function draw(texts: PageTexts, rotate = 0) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  // Every page without a rotation of its own gets this one.
  pdf.catalog.Pages().set(PDFName.of("Rotate"), pdf.context.obj(rotate));
  const { recordId, lines } = pageRows(texts);
  await addSignaturePages(pdf, recordId, lines);
  return pdf.save();
}

/** The color of each drawn text, in the order they are drawn. */
function colorsOf(page: PDFPage): string[] {
  const { context } = page.doc;
  const parts = page.node.lookup(PDFName.of("Contents"), PDFArray).asArray();
  const code = parts.map((part) => {
    const stream = context.lookup(part);
    if (!(stream instanceof PDFRawStream)) throw new Error("not a stream");
    return Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
  });
  return Array.from(
    code.join("\n").matchAll(/^(\S+ \S+ \S+) rg$/gm),
    ([, color = ""]) => color,
  );
}

const ONE_LINE = [
  "recordId",
  "title",
  "editionLabel",
  "editionDate",
  "sha256",
  "act",
  "consentVersion",
  "typedName",
  "accountName",
  "accountEmail",
  "replacedRecordId",
] as const;

describe("whyNotOnPages", () => {
  it.each<[string, Partial<SignatureFacts>]>([
    ["the sample", {}],
    ["a record that corrects no other", { replaces: undefined }],
    ["an account without a name", { accountName: undefined }],
    [
      "the stand-ins",
      { recordId: RECORD_ID_STAND_IN, signedAt: SIGNED_AT_STAND_IN },
    ],
    [
      "more lines and spaces in the statement",
      { statement: "Two  spaces,\na line\n\nand a\u00a0fixed space.\n" },
    ],
    [
      "more lines and spaces in the consent wording",
      { consentWording: "Two  spaces,\r\na line\r\n\r\nand more.\r\n" },
    ],
    [
      "a name with its accents typed on their own",
      { typedName: "Nguye\u0302\u0303n Thi\u0323 A\u0301nh" },
    ],
  ])("accepts %s", async (_, change) => {
    expect(await whyNotOnPages(textsWith(change))).toBeUndefined();
  });

  it.each(ONE_LINE)("refuses more than one line in %s", async (field) => {
    const refused = { problem: "field", field, why: "not one line" };
    // The Han letter can't be printed either, but that is asked later.
    for (const gap of ["\n", "\r", "\u2028", "\u0085", "\t", "\u00a0"]) {
      expect(await whyNotOnPages(withText(field, `a${gap}漢`))).toEqual(
        refused,
      );
    }
    for (const gap of ["\u2003", "\u202f", "\u3000", "  "]) {
      expect(await whyNotOnPages(withText(field, `a${gap}b`))).toEqual(refused);
    }
    expect(await whyNotOnPages(withText(field, "a b"))).toBeUndefined();
  });

  it.each([
    ["title", 120],
    ["editionLabel", 50],
    ["statement", 2_000],
    ["consentWording", 10_000],
    ["consentVersion", 50],
    ["typedName", 400],
    ["accountName", 100_000],
    ["accountEmail", 100_000],
  ] as const)(
    "takes a %s of %i characters, and no more",
    async (field, max) => {
      expect(await whyNotOnPages(withText(field, "a".repeat(max)))).toBe(
        undefined,
      );
      // Fails every check. The length is asked first.
      const long = `${"漢".repeat(max - 1)}\n\n`;
      const refused = { problem: "field", field, why: "too long" };
      expect(await whyNotOnPages(withText(field, long))).toEqual(refused);
    },
  );

  it.each([...ONE_LINE, "statement", "consentWording", "signedAt"] as const)(
    "names %s when it can't be printed",
    async (field) => {
      expect(await whyNotOnPages(withText(field, "Robin 漢"))).toEqual({
        problem: "field",
        field,
        why: "has a character that can't be printed",
      });
      expect(await whyNotOnPages(withText(field, ""))).toEqual({
        problem: "field",
        field,
        why: "empty",
      });
    },
  );

  it("accepts 100 pages and refuses 101, as they are drawn", async () => {
    const wording = (lines: number) => "a\n".repeat(lines - 1).concat("a");
    const most = 4673; // The next line starts page 101.
    for (const [lines, pages, answer] of [
      [most, PAGES_MAX, undefined],
      [most + 1, PAGES_MAX + 1, { problem: "too many pages" }],
    ] as const) {
      const consentWording = wording(lines);
      const standIns = textsWith({
        consentWording,
        recordId: RECORD_ID_STAND_IN,
        signedAt: SIGNED_AT_STAND_IN,
      });
      for (const texts of [
        standIns,
        textsWith({ consentWording }),
        textsWith({ consentWording, recordId: "m".repeat(64) }),
      ]) {
        const drawn = await readPdf(await draw(texts));
        expect(drawn.getPageCount()).toBe(pages);
        expect(await whyNotOnPages(texts)).toEqual(answer);
      }
    }
  });
});

describe("the stand-ins", () => {
  let width: (text: string, size: number) => number;
  beforeAll(async () => {
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const font = await pdf.embedFont(NOTO_SANS_BASE64);
    width = (text, size) => font.widthOfTextAtSize(text, size);
  });

  it("leave room for the widest record ID on one line", async () => {
    const allowed = Array.from({ length: 0xffff }, (_, i) =>
      String.fromCharCode(i),
    ).filter(isRecordId);
    expect(allowed).toHaveLength(64);
    const widest = Math.max(...allowed.map((char) => width(char, 7))) * 64;
    const standIn = width(RECORD_ID_STAND_IN, 7);
    expect(widest).toBeLessThanOrEqual(standIn);

    const recordId = "m".repeat(64);
    expect(width(recordId, 7)).toBeCloseTo(widest);
    for (const id of [recordId, RECORD_ID_STAND_IN]) {
      const pdf = await readPdf(await draw(textsWith({ recordId: id })));
      for (const page of pdf.getPages()) {
        const small = drawnText(page).filter(({ size }) => size === 7);
        expect(small.map(({ text }) => text)).toEqual([`Record ID: ${id}`]);
      }
    }
  });

  it("leave room for the widest time on its two lines", async () => {
    const standIn = SIGNED_AT_STAND_IN.split("\n").map((l) => width(l, 9.5));
    // Every digit is as wide as any other, so one year has every width.
    const digits = [..."0123456789"].map((digit) => width(digit, 9.5));
    expect(new Set(digits).size).toBe(1);
    const widest = { CST: { ms: 0, width: 0 }, CDT: { ms: 0, width: 0 } };
    for (let hour = 0; hour < 366 * 24; hour++) {
      const ms = Date.UTC(2028, 0, 1, 12 + hour);
      const lines = timeText(ms).split("\n");
      const [utc = 0, central = 0] = lines.map((line) => width(line, 9.5));
      expect(utc).toBeLessThanOrEqual(standIn[0] ?? 0);
      expect(central).toBeLessThanOrEqual(standIn[1] ?? 0);
      const zone = lines[1]?.includes("CDT") ? "CDT" : "CST";
      if (central > widest[zone].width) widest[zone] = { ms, width: central };
    }
    for (const signedAt of [
      widest.CST.ms,
      widest.CDT.ms,
      SIGNED_AT_STAND_IN,
    ] as const) {
      const rows = await readRows(await draw(textsWith({ signedAt })));
      const text =
        signedAt === SIGNED_AT_STAND_IN ? signedAt : timeText(signedAt);
      expect(rows).toContainEqual(["Signed", ...text.split("\n")]);
    }
  });
});

describe("countSignaturePages", () => {
  it("refuses what addSignaturePages refuses", async () => {
    const line = { label: "Name", text: "Robin 漢" };
    await expect(countSignaturePages("sample-1", [line])).rejects.toThrow(
      /^Name: has a character that can't be printed$/,
    );
  });
});

describe("layout version 1", () => {
  // Does this test fail? Then raise LAYOUT_VERSION, and keep the old layout in
  // the code when a saved record uses it.
  it("has these texts, this font, these positions and these colors", async () => {
    const texts = pageTexts(facts);
    expect(texts.layoutVersion).toBe(1);
    expect(await fingerprint(texts)).toBe(
      "7d311490ba7662941e124c468c3bdc2ade2054f986c5017f5489d0bc9357d3b2",
    );
    const font = createHash("sha256").update(NOTO_SANS_BASE64, "base64");
    expect(font.digest("hex")).toBe(
      "3c12534c5762e58c73bdcbad3095b9e724924825f4c2d04693721413385552c5",
    );
    const pdf = await readPdf(await draw(texts));
    const [page] = pdf.getPages();
    if (!page) throw new Error("no page");
    // The title and the texts are black, the rest is grey.
    expect(colorsOf(page)).toEqual(
      drawnText(page).map(({ size, x }) =>
        size === 16 || x === 185 ? "0 0 0" : "0.35 0.35 0.35",
      ),
    );
    const drawn = pdf
      .getPages()
      .map((page) =>
        drawnText(page).map((t) => `${t.size} ${t.x} ${t.y} ${t.text}`),
      );
    expect(drawn).toEqual([
      [
        "16 50 732 Signature page 1 of 1",
        "7 50 718 Record ID: k57sample0000000000000000000000a",
        "9.5 50 702 Document",
        "9.5 185 702 Sample paper",
        "9.5 50 681 Edition",
        "9.5 185 681 1.0",
        "9.5 50 660 Date on the document",
        "9.5 185 660 January 2, 2026",
        "9.5 50 639 SHA-256 of the document's ",
        "9.5 185 639 abababababababababababababababababababababababababababababababab",
        "9.5 50 625 file",
        "9.5 50 604 Received or agreed",
        "9.5 185 604 Agreed",
        "9.5 50 583 Statement",
        "9.5 185 583 I have read the sample.",
        "9.5 50 562 Consent to sign ",
        "9.5 185 562 Sample wording.",
        "9.5 50 548 electronically",
        "9.5 50 527 Version of the consent",
        "9.5 185 527 sample-1",
        "9.5 50 506 Signed electronically by",
        "9.5 185 506 Robin Sample",
        "9.5 50 485 Name on the account",
        "9.5 185 485 Robin A. Sample",
        "9.5 50 464 Email of the account",
        "9.5 185 464 robin@example.com",
        "9.5 50 443 The file was released to ",
        "9.5 185 443 January 15, 2026, 6:00:00 PM UTC",
        "9.5 50 429 this session",
        "9.5 185 429 January 15, 2026, 12:00:00 PM CST (Central)",
        "9.5 50 408 The password was checked",
        "9.5 185 408 January 15, 2026, 6:01:00 PM UTC",
        "9.5 185 394 January 15, 2026, 12:01:00 PM CST (Central)",
        "9.5 50 373 Signed",
        "9.5 185 373 January 15, 2026, 6:02:00 PM UTC",
        "9.5 185 359 January 15, 2026, 12:02:00 PM CST (Central)",
        "9.5 50 338 Replaces the older record",
        "9.5 185 338 k57sample0000000000000000000000b",
        "9.5 50 317 The older record was ",
        "9.5 185 317 July 4, 2025, 12:00:00 PM UTC",
        "9.5 50 303 signed",
        "9.5 185 303 July 4, 2025, 7:00:00 AM CDT (Central)",
      ],
    ]);

    // Two pages, with lines that wrap, a blank line and a word wider than one.
    const long = await draw(
      textsWith({
        statement: `${"I have read all of this sample. ".repeat(9)}\n\n${"n".repeat(120)} is one word.`,
        consentWording: Array.from(
          { length: 60 },
          (_, i) => `Sample sentence ${i + 1} says nothing at all.`,
        ).join(" "),
      }),
      90,
    );
    const pages = (await readPdf(long)).getPages().map((page) => {
      const { angle } = page.getRotation();
      const all = [page.getSize(), page.getCropBox(), angle, drawnText(page)];
      return createHash("sha256").update(JSON.stringify(all)).digest("hex");
    });
    expect(pages).toEqual([
      "80c836d0d7de1da5c4e52d0a948a94d704ec62be9a82e48042fb2a6bdc7da72e",
      "fa70a667d8c1d16b6debcdd49c4199c87b997c058e0f1046423dc259e23f5111",
    ]);
  });
});

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import fontkit from "@pdf-lib/fontkit";
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  type PDFObject,
  type PDFPage,
  PDFRawStream,
  type PDFRef,
  PDFString,
} from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { NOTO_SANS_BASE64 } from "../src/lib/signed-pdf/noto-sans";
import { readPdf } from "../src/lib/signed-pdf/read-back";
import { whyNotPrintable } from "../src/lib/signed-pdf/signature-page";
import {
  drawTaxNumber,
  fillW9,
  MAX_W9_BYTES,
  saveW9,
  W9_REVISION,
  W9_SHA256,
  type W9Answers,
  W9Error,
} from "./w9-form";

vi.mock("../src/lib/signed-pdf/signature-page", { spy: true });
vi.setConfig({ testTimeout: 30_000 });

const blank = new Uint8Array(readFileSync("tax/fw9.pdf"));
const official = await readPdf(blank);
const ruler = await PDFDocument.create();
ruler.registerFontkit(fontkit);
const noto = await ruler.embedFont(NOTO_SANS_BASE64);

// Every person, business and number here is made up.
const SSN = "987-65-4321";
const EIN = "00-1234567";
const person: W9Answers = {
  name: "Robin Sample",
  business: { kind: "individual" },
  foreignPartners: false,
  address: "Example Street",
  cityStateZip: "Sampletown",
  numberKind: "ssn",
  crossOutItem2: false,
};
/** Without its cross on line 3a. */
const PERSON_BOXES = {
  f1_01: "Robin Sample",
  f1_07: "Example Street",
  f1_08: "Sampletown",
};

async function print(change: object = {}, number?: string) {
  const pdf = await fillW9(blank, { ...person, ...change });
  if (number !== undefined) await drawTaxNumber(pdf, number);
  return saveW9(pdf);
}
const refusal = (change: object, number?: string) =>
  print(change, number).then(
    () => "no error",
    (error) => String(error),
  );

const text = (object: PDFObject | undefined) => {
  if (!(object instanceof PDFRawStream)) throw new Error("not a stream");
  return Buffer.from(decodePDFRawStream(object).decode()).toString("latin1");
};
/** The page's code, part by part. */
function contents(page: PDFPage) {
  const parts = page.node.Contents();
  const list = parts instanceof PDFArray ? parts.asArray() : [parts];
  return list.map((part) => text(page.doc.context.lookup(part)));
}

/** The official form's own fields say where each box is. */
const boxes = (official.getPage(0).node.Annots()?.asArray() ?? []).map(
  (ref) => {
    const field = official.context.lookup(ref, PDFDict);
    const name = field.lookup(PDFName.of("T"), PDFString, PDFHexString);
    const { x, y, width, height } = field
      .lookup(PDFName.of("Rect"), PDFArray)
      .asRectangle();
    // The boxes to check share their names: c1_1[0] to c1_1[6], then c1_2[0].
    const short = name.decodeText().replace(/^(f.*)\[0\]$/, "$1");
    return {
      name: short,
      left: x,
      bottom: y,
      right: x + width,
      top: y + height,
    };
  },
);
type Mark = { left: number; bottom: number; right: number; top: number };
const boxOf = (mark: Mark) =>
  boxes.find(
    (box) =>
      mark.left >= box.left &&
      mark.right <= box.right &&
      mark.bottom >= box.bottom &&
      mark.top <= box.top,
  )?.name ?? "outside the boxes";

/** The letters that a font of the page can print, as a PDF reader finds them. */
function lettersOf(page: PDFPage, font: string) {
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

/** All that page 1 has more than the official one: the text in each box, "X"
 * for a cross in one, the flat lines, and the letters of the added fonts. */
async function readBack(bytes: Uint8Array) {
  const page = (await readPdf(bytes)).getPage(0);
  const written: Record<string, string> = {};
  const add = (mark: Mark, what: string) => {
    const box = boxOf(mark);
    written[box] = (written[box] ?? "") + what;
  };
  const lines: Mark[] = [];
  const digits: Mark[] = [];
  let letters = "";
  const rest = contents(page)
    .slice(contents(official.getPage(0)).length + 2)
    .join("\n")
    .replace(
      /q\nBT\n0 0 0 rg\n\/(\S+) (9|12) Tf\n24 TL\n1 0 0 1 (\S+) (\S+) Tm\n<(\w+)> Tj\nT\*\nET\nQ/g,
      (_, font, size, x, y, glyphs: string) => {
        const map = lettersOf(page, font);
        const said = glyphs.replace(/.{4}/g, (glyph) => map.get(glyph) ?? "\0");
        const width = noto.widthOfTextAtSize(said, Number(size));
        const mark = {
          left: Number(x),
          bottom: Number(y),
          right: Number(x) + width,
          top: Number(y) + 0.72 * size,
        };
        add(mark, said);
        letters += [...map.values()].join("");
        if (size === "12") digits.push(mark);
        return "";
      },
    )
    .replace(
      /q\n0 0 0 RG\n1 w\n\[\] 0 d\n(\S+) (\S+) m\n\S+ \S+ m\n(\S+) (\S+) l\nS\nQ/g,
      (_, ...ends) => {
        const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = ends.slice(0, 4).map(Number);
        const [bottom, top] = [Math.min(y1, y2), Math.max(y1, y2)];
        const mark = { left: x1, bottom, right: x2, top };
        if (y1 === y2) lines.push(mark);
        else add(mark, y1 < y2 ? "/" : "\\");
        return "";
      },
    );
  expect(rest.trim()).toBe("");
  for (const [box, what] of Object.entries(written)) {
    if (what === "/\\") written[box] = "X";
  }
  return { written, lines, digits, letters };
}
const written = async (change: object = {}, number?: string) =>
  (await readBack(await print(change, number))).written;

/** A page or a part of it, with everything it points to but its parent. */
function described(object: PDFObject | undefined, from: PDFDocument): unknown {
  const found = from.context.lookup(object as PDFRef);
  if (found instanceof PDFRawStream) {
    return [described(found.dict, from), text(found)];
  }
  if (found instanceof PDFArray) {
    return found.asArray().map((part) => described(part, from));
  }
  if (!(found instanceof PDFDict)) return String(found);
  return Object.fromEntries(
    found
      .entries()
      .filter(([key]) => key !== PDFName.of("Parent"))
      .map(([key, value]) => [String(key), described(value, from)]),
  );
}

describe("the answers", () => {
  const LLC = { kind: "llc", code: "S" };
  it.each([
    [{ kind: "individual" }, { "c1_1[0]": "X" }],
    [{ kind: "cCorporation" }, { "c1_1[1]": "X" }],
    [{ kind: "sCorporation" }, { "c1_1[2]": "X" }],
    [{ kind: "partnership" }, { "c1_1[3]": "X" }],
    [{ kind: "trustOrEstate" }, { "c1_1[4]": "X" }],
    [LLC, { "c1_1[5]": "X", f1_03: "S" }],
    [
      { kind: "other", text: "Club" },
      { "c1_1[6]": "X", f1_04: "Club" },
    ],
  ])(
    "go in their boxes, with both kinds of number: %j",
    async (business, marks) => {
      const boxed = { ...PERSON_BOXES, ...marks };
      expect(await written({ business }, SSN)).toEqual({
        ...boxed,
        f1_11: "987",
        f1_12: "65",
        f1_13: "4321",
      });
      expect(await written({ business, numberKind: "ein" }, EIN)).toEqual({
        ...boxed,
        f1_14: "00",
        f1_15: "1234567",
      });
    },
  );

  it("go in lines 2, 3b and 4 too", async () => {
    const more = {
      businessName: "Sample & Co.",
      foreignPartners: true,
      exemptPayeeCode: "13",
      fatcaCode: "M",
    };
    for (const [business, marks] of [
      [{ kind: "partnership" }, { "c1_1[3]": "X" }],
      [{ kind: "trustOrEstate" }, { "c1_1[4]": "X" }],
      [
        { kind: "llc", code: "P" },
        { "c1_1[5]": "X", f1_03: "P" },
      ],
    ] as const) {
      expect(await written({ ...more, business })).toEqual({
        ...PERSON_BOXES,
        ...marks,
        f1_02: "Sample & Co.",
        "c1_2[0]": "X",
        f1_05: "13",
        f1_06: "M",
      });
    }
  });

  it.each(["Nguyễn Thị Ánh Tuyết Đặng", "Święcisława Żółć-Gęślą"])(
    "keep the accents of %s, typed whole or apart",
    async (name) => {
      for (const form of ["NFC", "NFD"]) {
        const { f1_01 } = await written({ name: name.normalize(form) });
        expect(f1_01).toBe(name);
      }
    },
  );

  it.each([
    ["Line 1", "f1_01", (name: string) => ({ name })],
    ["Line 2", "f1_02", (businessName: string) => ({ businessName })],
    [
      "Line 3a",
      "f1_04",
      (other: string) => ({ business: { kind: "other", text: other } }),
    ],
    [
      "Line 4, exempt payee code",
      "f1_05",
      (exemptPayeeCode: string) => ({ exemptPayeeCode }),
    ],
    ["Line 4, FATCA code", "f1_06", (fatcaCode: string) => ({ fatcaCode })],
    ["Line 5", "f1_07", (address: string) => ({ address })],
    ["Line 6", "f1_08", (cityStateZip: string) => ({ cityStateZip })],
  ])("print whole on %s or are refused by its name", async (line, box, on) => {
    const { left = 0, right = 0 } =
      boxes.find(({ name }) => name === box) ?? {};
    const count = Math.floor(
      (right - left - 4) / noto.widthOfTextAtSize("m", 9),
    );
    expect((await written(on("m".repeat(count))))[box]).toBe("m".repeat(count));

    const refused = {
      "too long": "m".repeat(count + 1),
      empty: " ",
      "has a character that can't be printed": "Robin 漢",
    };
    for (const [why, answer] of Object.entries(refused)) {
      expect(await refusal(on(answer))).toBe(`W9Error: ${line}: ${why}`);
    }

    // The print check never sees these.
    vi.mocked(whyNotPrintable).mockClear();
    const unseen = {
      "too long": ["Zed ".repeat(200), "\u{16D67}".repeat(500_000)],
      "has a line break": ["Zed\nZed", "Zed\r\n", "Zed\u2028Zed", "Zed\u0085"],
      "has two spaces in a row": ["Zed  Zed", "Zed\u00a0\u2003Zed", "Zed \t"],
    };
    for (const [why, answers] of Object.entries(unseen)) {
      for (const answer of answers) {
        expect(await refusal(on(answer))).toBe(`W9Error: ${line}: ${why}`);
      }
    }
    const seen = vi.mocked(whyNotPrintable).mock.calls.flat().join();
    expect(seen).not.toMatch(/Zed|\u{16D67}/u);
  });

  const NOT_VALID = "not a valid answer";
  it.each([
    ["no kind of business", { business: undefined }, "Line 3a", NOT_VALID],
    [
      "two kinds",
      { business: { kind: ["individual", "partnership"] } },
      "Line 3a",
      NOT_VALID,
    ],
    [
      "a kind with the code of another",
      { business: { kind: "individual", code: "C" } },
      "Line 3a",
      NOT_VALID,
    ],
    [
      "an LLC without its code",
      { business: { kind: "llc" } },
      "Line 3a",
      NOT_VALID,
    ],
    [
      "an LLC with another code",
      { business: { kind: "llc", code: "Zed" } },
      "Line 3a",
      NOT_VALID,
    ],
    [
      "other without its text",
      { business: { kind: "other" } },
      "Line 3a",
      NOT_VALID,
    ],
    [
      "3b for an individual",
      { foreignPartners: true },
      "Line 3b",
      "not for this line 3a",
    ],
    [
      "3b for an LLC that is no partnership",
      { foreignPartners: true, business: LLC },
      "Line 3b",
      "not for this line 3a",
    ],
    ["no address", { address: undefined }, "Line 5", NOT_VALID],
    [
      "an answer for the requester's box",
      { Zed: "Zed" },
      "The answers",
      NOT_VALID,
    ],
  ])("are refused with %s", async (_, change, box, why) => {
    expect(await refusal(change)).toBe(`W9Error: ${box}: ${why}`);
  });
});

describe("the tax number", () => {
  it("has each digit in the middle of its own cell", async () => {
    for (const [numberKind, number, starts] of [
      [
        "ssn",
        SSN,
        [417.6, 432, 446.4, 475.2, 489.6, 518.4, 532.8, 547.2, 561.6],
      ],
      ["ein", EIN, [417.6, 432, 460.8, 475.2, 489.6, 504, 518.4, 532.8, 547.2]],
    ] as const) {
      const { digits } = await readBack(await print({ numberKind }, number));
      expect(digits).toHaveLength(9);
      for (const [i, { left, right }] of digits.entries()) {
        expect((left + right) / 2).toBeCloseTo((starts[i] ?? 0) + 7.2, 1);
      }
    }
  });

  it("is nowhere in a form without that step", async () => {
    const without = await readBack(await print());
    expect(without.written).toEqual({ ...PERSON_BOXES, "c1_1[0]": "X" });
    expect(without.letters).not.toMatch(/\d/);
    expect((await readBack(await print({}, SSN))).letters).toMatch(/\d/);
  });

  it.each([
    ["ssn", "000-12-3456"],
    ["ssn", "666-12-3456"],
    ["ssn", "123-00-4567"],
    ["ssn", "123-45-0000"],
    ["ssn", "987-65-432"],
    ["ssn", "987-65-43210"],
    ["ssn", "987-65-432a"],
    ["ssn", "987-65-4321\n"],
    ["ssn", "٩٨٧-٦٥-٤٣٢١"],
    ["ssn", EIN],
    ["ein", "00-123456"],
    ["ein", "00-12345678"],
    ["ein", SSN],
  ])(
    "is refused without a word on what is wrong: %s %j",
    async (numberKind, number) => {
      expect(await refusal({ numberKind }, number)).toBe(
        "W9Error: Part I: not a valid number",
      );
    },
  );

  it("goes on a form once, with or without its hyphens", async () => {
    const pdf = await fillW9(blank, person);
    await drawTaxNumber(pdf, SSN.replaceAll("-", ""));
    // Before any save, because a save refuses a number too.
    await expect(drawTaxNumber(pdf, SSN)).rejects.toThrow(
      "Part I: this form can't take a number",
    );
    expect(await saveW9(pdf)).toEqual(await print({}, SSN));
  });

  it("goes on a form once when two are drawn at the same time", async () => {
    const pdf = await fillW9(blank, person);
    const [first, second] = await Promise.allSettled([
      drawTaxNumber(pdf, SSN),
      drawTaxNumber(pdf, SSN),
    ]);
    expect(first.status).toBe("fulfilled");
    expect(second).toMatchObject({
      status: "rejected",
      reason: new W9Error("Part I: this form can't take a number"),
    });
    expect(await saveW9(pdf)).toEqual(await print({}, SSN));
  });

  it("is on the form before the form can be saved", async () => {
    const pdf = await fillW9(blank, person);
    const [drawn, saved] = await Promise.allSettled([
      drawTaxNumber(pdf, SSN),
      saveW9(pdf),
    ]);
    expect(drawn.status).toBe("fulfilled");
    expect(saved).toMatchObject({
      status: "rejected",
      reason: new W9Error("Part I: the number isn't on the form yet"),
    });
    expect(await saveW9(pdf)).toEqual(await print({}, SSN));
  });

  it("keeps a form from being saved when it is only half drawn", async () => {
    const pdf = await fillW9(blank, person);
    const drawText = vi.spyOn(pdf.getPage(0), "drawText");
    drawText.mockImplementationOnce(() => {});
    drawText.mockImplementationOnce(() => {
      throw new Error("drawing failed");
    });
    await expect(drawTaxNumber(pdf, SSN)).rejects.toThrow("drawing failed");
    await expect(saveW9(pdf)).rejects.toThrow(
      "Part I: the number isn't on the form yet",
    );
  });

  it("is refused on a form that was saved, where it would not show", async () => {
    const pdf = await fillW9(blank, person);
    await saveW9(pdf);
    await expect(drawTaxNumber(pdf, SSN)).rejects.toThrow(
      "Part I: this form can't take a number",
    );
  });
});

describe("the form", () => {
  it("is the official one, not changed", () => {
    const sha256 = createHash("sha256").update(blank).digest("hex");
    expect([sha256, W9_REVISION]).toEqual([W9_SHA256, "2024-03"]);
    expect(contents(official.getPage(0)).join("")).toContain("Rev. March 2024");
  });

  it("is refused when one byte of it is changed", async () => {
    for (const at of [0, 70_000, blank.length - 1]) {
      const other = blank.slice();
      other[at] = (other[at] ?? 0) ^ 1;
      await expect(fillW9(other, person)).rejects.toThrow(
        /^This is not the official form\.$/,
      );
    }
  });

  it("keeps all that is printed on its 6 pages", async () => {
    const bytes = await print({ crossOutItem2: true }, SSN);
    const [before, after] = [await readPdf(blank), await readPdf(bytes)];
    expect(after.getPageCount()).toBe(6);
    const parts = contents(before.getPage(0));
    expect(contents(after.getPage(0)).slice(0, parts.length + 2)).toEqual([
      "q\n",
      ...parts,
      "Q\n",
    ]);
    for (const pdf of [before, after]) {
      const { node } = pdf.getPage(0);
      // Drawing on a page gives it empty lists, so both get them here.
      node.normalize();
      node.delete(PDFName.of("Annots"));
      node.delete(PDFName.of("Contents"));
      const fonts = node.Resources()?.lookup(PDFName.of("Font"), PDFDict);
      for (const name of fonts?.keys() ?? []) {
        if (/NotoSans/.test(String(name))) fonts?.delete(name);
      }
    }
    for (const [i, page] of before.getPages().entries()) {
      expect(described(after.getPage(i).node, after)).toEqual(
        described(page.node, before),
      );
    }
  });

  it("has item 2 crossed out when asked, and nothing else ever", async () => {
    // Where the three printed lines of item 2 are, down from the top.
    const item2 = [
      { left: 36, right: 560.6, top: 480.9, bottom: 490.2 },
      { left: 45, right: 572.3, top: 490.5, bottom: 499.8 },
      { left: 45, right: 206.5, top: 500.1, bottom: 509.4 },
    ];
    const { lines } = await readBack(await print({ crossOutItem2: true }));
    expect(lines).toHaveLength(3);
    for (const [i, printed] of item2.entries()) {
      const { left = 0, right = 0, top = 0 } = lines[i] ?? {};
      expect(left).toBeCloseTo(printed.left, 0);
      expect(right).toBeCloseTo(printed.right, 0);
      const down = official.getPage(0).getHeight() - top;
      expect(down).toBeGreaterThan(printed.top + 4);
      expect(down).toBeLessThan(printed.bottom - 2);
    }
    expect((await readBack(await print())).lines).toEqual([]);
  });

  it("has no field, script or seal left, and no second layer", async () => {
    const pdf = await readPdf(await print({}, SSN));
    expect(pdf.catalog.keys().map(String).sort()).toEqual([
      "/Lang",
      "/Pages",
      "/Type",
    ]);
    const keys = pdf.context
      .enumerateIndirectObjects()
      .flatMap(([, object]) => {
        const dict = object instanceof PDFRawStream ? object.dict : object;
        return dict instanceof PDFDict ? dict.keys().map(String) : [];
      });
    expect(keys).toContain("/MediaBox");
    const LEFT_BEHIND =
      /^\/(AcroForm|XFA|FT|JS|JavaScript|AA|OpenAction|Perms|Sig.*|Names)$/;
    expect(keys.filter((key) => LEFT_BEHIND.test(key))).toEqual([]);
    for (const page of pdf.getPages()) {
      expect(page.node.Annots()?.size() ?? 0).toBe(0);
    }
  });

  it("is the same to the byte for the same answers", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    const first = await print({ crossOutItem2: true }, SSN);
    vi.setSystemTime(new Date("2040-01-01"));
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect(await print({ crossOutItem2: true }, SSN)).toEqual(first);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("can be as large as the limit and no larger", async () => {
    const pdf = await fillW9(blank, person);
    const save = vi.spyOn(pdf, "save");
    save.mockResolvedValue(new Uint8Array(1_048_572));
    expect(await saveW9(pdf)).toHaveLength(MAX_W9_BYTES);
    save.mockResolvedValue(new Uint8Array(1_048_573));
    await expect(saveW9(pdf)).rejects.toThrow(
      /^The finished form is too large\.$/,
    );
  });
});

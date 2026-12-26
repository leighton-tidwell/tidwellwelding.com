import { createHash } from "node:crypto";
import { PDFDocument, PDFName, PDFPageTree, StandardFonts } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { finishSignedPdf, type SignatureFacts } from "./finish-signed-pdf";
import { drawnText, readPdf, readRows } from "./read-back";

// Every name and document here is made up.
const FACTS: SignatureFacts = {
  document: "Sample Safety and Health Program",
  revision: "Edition 1, January 2026",
  act: "received",
  statement: "I received this program.\nI know who to ask about it.",
  blanks: [{ label: "Trade", answer: "Pipe welder" }],
  consent: "I agree to sign this electronically.",
  consentVersion: "sample-v1",
  typedName: "Robin Sample",
  accountName: "Robin B. Sample",
  account: "robin@example.com",
  releasedAt: Date.UTC(2026, 0, 5, 18, 0, 1),
  passwordCheckedAt: Date.UTC(2026, 0, 5, 18, 3, 2),
  signedAt: Date.UTC(2026, 0, 5, 18, 4, 3),
  recordId: "record-2",
};
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** Two pages, cropped and turned by the page tree, as some scanners do. */
async function makeOriginal(useObjectStreams = true) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const n of [1, 2]) {
    pdf.addPage([300, 400]).drawText(`Invented page ${n}`, { font });
  }
  const tree = pdf.catalog.Pages();
  tree.set(PDFName.of("Rotate"), pdf.context.obj(90));
  tree.set(PDFName.of("CropBox"), pdf.context.obj([10, 10, 60, 60]));
  return pdf.save({ useObjectStreams });
}

async function finish(
  facts: Partial<SignatureFacts> = {},
  original?: Uint8Array,
) {
  const bytes = original ?? (await makeOriginal());
  return finishSignedPdf(bytes, sha256(bytes), { ...FACTS, ...facts });
}
const row = async (bytes: Uint8Array, label: string) =>
  (await readRows(bytes, 2)).find(([l]) => l === label)?.slice(1);

afterEach(() => vi.useRealTimers());

describe("finishSignedPdf", () => {
  it("keeps every original page as it was and adds an upright one", async () => {
    const original = await makeOriginal();
    const before = await readPdf(original);
    const after = await readPdf(await finish({}, original));

    expect(after.getPageCount()).toBe(3);
    expect(
      after
        .getPages()
        .slice(0, 2)
        .map((p) => p.ref),
    ).toEqual(before.getPages().map((p) => p.ref));
    for (const [ref, object] of before.context.enumerateIndirectObjects()) {
      if (object instanceof PDFPageTree) continue;
      expect(String(after.context.lookup(ref))).toBe(String(object));
    }
    const added = after.getPage(2);
    expect(added.getRotation().angle).toBe(0);
    expect(added.getCropBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
  });

  it("stops when the file is not the expected one", async () => {
    await expect(
      finishSignedPdf(await makeOriginal(), "0".repeat(64), FACTS),
    ).rejects.toThrow("The original PDF is not the expected file");
  });

  it("prints every fact, and never a reason for a correction", async () => {
    const original = await makeOriginal();
    const facts = { replacesRecordId: "record-1", reason: "Invented reason" };
    expect(await readRows(await finish(facts, original), 2)).toEqual([
      ["Document", "Sample Safety and Health Program"],
      ["Revision", "Edition 1, January 2026"],
      ["SHA-256 of the original", sha256(original)],
      ["Received or agreed", "Received"],
      ["Statement", "I received this program.", "I know who to ask about it."],
      ["Blank 1", "Trade"],
      ["Answer 1", "Pipe welder"],
      [
        "Consent to sign electronically",
        "I agree to sign this electronically.",
      ],
      ["Consent version", "sample-v1"],
      ["Signed electronically by (typed name)", "Robin Sample"],
      ["Account name", "Robin B. Sample"],
      ["Account", "robin@example.com"],
      [
        "File released to this session",
        "January 5, 2026, 6:00:01 PM UTC",
        "January 5, 2026, 12:00:01 PM CST (Central)",
      ],
      [
        "Password checked",
        "January 5, 2026, 6:03:02 PM UTC",
        "January 5, 2026, 12:03:02 PM CST (Central)",
      ],
      [
        "Signed (server time)",
        "January 5, 2026, 6:04:03 PM UTC",
        "January 5, 2026, 12:04:03 PM CST (Central)",
      ],
      ["Record ID", "record-2"],
      ["Replaces record", "record-1"],
    ]);
  });

  it("says agreed, and names no older record when there is none", async () => {
    const bytes = await finish({ act: "agreed" });
    expect(await row(bytes, "Received or agreed")).toEqual(["Agreed"]);
    expect(await row(bytes, "Replaces record")).toBeUndefined();
  });

  it.each(["", "  "])("prints an account name of %j as no name", async (n) => {
    const bytes = await finish({ accountName: n });
    expect(await row(bytes, "Account name")).toEqual(["no name"]);
  });

  it.each<[string, Partial<SignatureFacts>]>([
    ["Consent version", { consentVersion: "" }],
    ["Account", { account: "" }],
    ["Answer 1", { blanks: [{ label: "Trade", answer: " " }] }],
  ])("refuses an empty %s", async (label, facts) => {
    await expect(finish(facts)).rejects.toThrow(`${label}: empty`);
  });

  it("shows the record ID in small type on the page", async () => {
    const page = (await readPdf(await finish())).getPage(2);
    const small = drawnText(page).filter(({ size }) => size === 7);
    expect(small.map(({ text }) => text)).toEqual(["Record ID: record-2"]);
  });

  it("names the field when a name can't be printed", async () => {
    await expect(finish({ typedName: "Robin 漢" })).rejects.toThrow(
      /^Signed electronically by \(typed name\): has a character/,
    );
  });

  it("gives the same bytes again on another day", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 1, 1) });
    const original = await makeOriginal();
    const first = await finish({}, original);
    vi.setSystemTime(Date.UTC(2031, 5, 6));
    const second = await finish({}, original);

    expect(Buffer.from(second).equals(first)).toBe(true);
    const pdf = await readPdf(second);
    expect(pdf.getModificationDate()?.getTime()).toBe(FACTS.signedAt);
  });

  it.each<[string, (whole: string) => string, RegExp]>([
    [
      "encrypted",
      (s) =>
        s.replace(
          "trailer\n<<",
          "trailer\n<< /Encrypt << /Filter /Standard >>",
        ),
      /encrypted/,
    ],
    ["not a PDF", () => "Invented text", /damaged/],
    ["cut short", (s) => s.slice(0, s.lastIndexOf("startxref")), /damaged/],
    ["missing a page", (s) => s.replace("/Count 2", "/Count 3"), /damaged/],
    [
      "without pages",
      (s) => s.replace(/\/Kids \[.*?\]\n\/Count 2/, "/Kids [] /Count 0"),
      /damaged/,
    ],
    [
      "missing what a page shows",
      (s) => s.replace(/\/Contents \[ (\d+)/, "/Contents [ 9$1"),
      /damaged/,
    ],
    [
      "holding an object that can't be read",
      (s) => s.replace("/Type /Font\n", "/Type (Font\n"),
      /damaged/,
    ],
  ])("refuses an original that is %s", async (_, damage, message) => {
    const whole = Buffer.from(await makeOriginal(false)).toString("latin1");
    const damaged = damage(whole);
    expect(damaged).not.toBe(whole);
    await expect(
      finish({}, new Uint8Array(Buffer.from(damaged, "latin1"))),
    ).rejects.toThrow(message);
  });
});

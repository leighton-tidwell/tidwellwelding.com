import { describe, expect, it } from "vitest";
import { clipNote, PACKING_SLIP_NOTES, wrapNote } from "./noteLines";
import {
  type PackingSlipPdfInput,
  renderPackingSlipPdf,
} from "./packingSlipPdf";
import {
  countPages,
  documentInfo,
  extractText,
  extractTextRuns,
} from "./pdfText";

const SLIP: PackingSlipPdfInput = {
  number: "PS-101326",
  shippedAt: Date.UTC(2026, 9, 13, 17),
  customer: {
    name: "Ashmoor Inc",
    contact: "Wade Ferris",
    phone: "8175550142",
  },
  shipToName: "Gridmoor",
  shipToAddress: "1200 Example Highway, Granbury TX 76048",
  customerPo: "4500001234",
  jobProject: "Ashmoor",
  shippedVia: "Truck",
  packages: "9",
  lineItems: [
    { partNumber: "2040-1001", description: "", qty: 36, unit: "ea" },
    { partNumber: "2040-1002", description: "", qty: 12, unit: "ea" },
    { partNumber: "2040-1003", description: "", qty: 24, unit: "ea" },
    { partNumber: "2040-1004", description: "", qty: 18, unit: "ea" },
  ],
  notes: "Corners ground flush, all pieces",
};

describe("the packing slip PDF", () => {
  it("has a name and a language for a screen reader", async () => {
    const bytes = await renderPackingSlipPdf(SLIP);
    expect(await documentInfo(bytes)).toEqual({
      title: "PACKING SLIP PS-101326",
      language: "en-US",
    });
  });

  it("prints a full notes box one line to a rule", async () => {
    const notes = clipNote(
      "Corners ground flush, all pieces; stack flat, AVOID strapping over Type 304. ".repeat(
        12,
      ),
      PACKING_SLIP_NOTES,
    );
    const lines = wrapNote(notes, PACKING_SLIP_NOTES.width);
    expect(lines).toHaveLength(PACKING_SLIP_NOTES.lines);

    const bytes = await renderPackingSlipPdf({ ...SLIP, notes });

    // A line the renderer wrapped again would come back as two runs.
    const runs = await extractTextRuns(bytes);
    for (const line of lines) expect(runs).toContain(line);
    expect(await countPages(bytes)).toBe(1);
  });

  it("prints Eric's sample slip on one page with every field", async () => {
    const bytes = await renderPackingSlipPdf(SLIP);
    expect(await countPages(bytes)).toBe(1);
    const text = await extractText(bytes);
    for (const expected of [
      "PACKING SLIP",
      "PS-101326",
      "Oct 13, 2026",
      "Ashmoor Inc",
      "Gridmoor",
      "1200 Example Highway, Granbury TX 76048",
      "4500001234",
      "Truck",
      "TOTAL PACKAGES",
      "2040-1001",
      "2040-1004",
      "Corners ground flush, all pieces",
      "RECEIVED BY",
      "(817) 555-0142",
    ]) {
      expect(text, `missing: ${expected}`).toContain(expected);
    }
  });

  it("prints all of a phone with words typed after it, and the whole name", async () => {
    const phone = "817-555-0100 ask for Sam in the front office after 4:30";
    const bytes = await renderPackingSlipPdf({
      ...SLIP,
      customer: { ...SLIP.customer, contact: "Željko Œuvré", phone },
    });
    expect((await extractText(bytes)).replace(/\s+/g, " ")).toContain(
      // The PDF's own codes for "Ž" and "Œ".
      `\u008eeljko \u008cuvré · ${phone}`,
    );
    expect(await countPages(bytes)).toBe(1);
  });

  it("has no PO box for a person who gave none", async () => {
    const { customerPo, ...rest } = SLIP;
    const customer = { name: "Wade Ferris", individual: true };
    const text = async (slip: PackingSlipPdfInput) =>
      extractText(await renderPackingSlipPdf(slip));
    expect(await text({ ...rest, customer })).not.toContain("CUSTOMER PO #");
    expect(await text({ ...rest, customer, customerPo: "PO-77" })).toContain(
      "PO-77",
    );
  });

  it("carries no money", async () => {
    const text = await extractText(await renderPackingSlipPdf(SLIP));
    expect(text).not.toMatch(/\$|BALANCE|TOTAL DUE/);
  });

  it("fits at least eleven single-line rows on one page", async () => {
    const lineItems = Array.from({ length: 11 }, (_, i) => ({
      partNumber: `P-${i}`,
      description: "Frame",
      qty: 1,
      unit: "ea",
    }));
    const bytes = await renderPackingSlipPdf({ ...SLIP, lineItems });
    expect(await countPages(bytes)).toBe(1);
  });

  it("paginates forty lines without losing one", async () => {
    const lineItems = Array.from({ length: 40 }, (_, i) => ({
      partNumber: `PART-${i + 1}`,
      description: "Frame",
      qty: 1,
      unit: "ea",
    }));
    const bytes = await renderPackingSlipPdf({ ...SLIP, lineItems });
    expect(await countPages(bytes)).toBeGreaterThan(1);
    const text = await extractText(bytes);
    for (let i = 1; i <= 40; i += 1) expect(text).toContain(`PART-${i}`);
  });
});

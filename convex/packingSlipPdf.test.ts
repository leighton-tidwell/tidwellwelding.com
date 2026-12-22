import { describe, expect, it } from "vitest";
import { clipNote, PACKING_SLIP_NOTES, wrapNote } from "./noteLines";
import {
  type PackingSlipPdfInput,
  renderPackingSlipPdf,
} from "./packingSlipPdf";
import { countPages, extractText, extractTextRuns } from "./pdfText";

const SLIP: PackingSlipPdfInput = {
  number: "PS-110926",
  shippedAt: Date.UTC(2026, 10, 9, 17),
  customer: {
    name: "Ashmoor Inc",
    contact: "Dale Ferris",
    phone: "8175550142",
  },
  shipToName: "Gridmoor",
  shipToAddress: "1200 Example Highway, Granbury TX 76048",
  customerPo: "4500001234",
  jobProject: "Ashmoor",
  shippedVia: "Truck",
  packages: "15",
  lineItems: [
    { partNumber: "2040-1001", description: "", qty: 84, unit: "ea" },
    { partNumber: "2040-1002", description: "", qty: 19, unit: "ea" },
    { partNumber: "2040-1003", description: "", qty: 40, unit: "ea" },
    { partNumber: "2040-1004", description: "", qty: 20, unit: "ea" },
  ],
  notes: "Welded corners each item",
};

describe("the packing slip PDF", () => {
  it("prints a full notes box one line to a rule", async () => {
    const notes = clipNote(
      "Welded corners each item; stack flat, AVOID strapping over Type 304. ".repeat(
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
      "PS-110926",
      "Nov 9, 2026",
      "Ashmoor Inc",
      "Gridmoor",
      "1200 Example Highway, Granbury TX 76048",
      "4500001234",
      "Truck",
      "TOTAL PACKAGES",
      "2040-1001",
      "2040-1004",
      "Welded corners each item",
      "RECEIVED BY",
      "(817) 555-0142",
    ]) {
      expect(text, `missing: ${expected}`).toContain(expected);
    }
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

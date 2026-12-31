import { cloneElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoicePdfInput } from "./invoicePdf";
import type { PackingSlipPdfInput } from "./packingSlipPdf";

/**
 * How many times resolving the filler rows renders the document.
 *
 * Every other test in this suite reads the finished PDF back, which is the
 * right way to assert what the document says. It cannot assert what the
 * document costs: the filler search used to re-render the whole invoice once
 * per candidate count, and the invoices that fill a page -- the slow ones --
 * never hit the loop's early exit, so each one paid all thirteen renders.
 * Nothing about the output changed when that was fixed, so the only honest
 * test of the fix counts the renders.
 *
 * Wall-clock time is deliberately not asserted: it swings with CI hardware.
 */

type Part = { box: { top: number }; children: Part[] };
type Rendered = { _INTERNAL__LAYOUT__DATA_?: Part };

const renders: { count: number; tamper?: (rendered: Rendered) => void } = {
  count: 0,
};

vi.mock("@react-pdf/renderer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@react-pdf/renderer")>();
  return {
    ...actual,
    renderToBuffer: (doc: ReactElement<{ onLayout?: (r: object) => void }>) => {
      renders.count += 1;
      const { tamper } = renders;
      const { onLayout } = doc.props;
      const drawn =
        tamper && onLayout
          ? cloneElement(doc, {
              onLayout: (rendered: Rendered) => {
                tamper(rendered);
                onLayout(rendered);
              },
            })
          : doc;
      return actual.renderToBuffer(
        drawn as Parameters<typeof actual.renderToBuffer>[0],
      );
    },
  };
});

const { renderInvoicePdf } = await import("./invoicePdf");
const { renderPackingSlipPdf } = await import("./packingSlipPdf");

function invoiceOf(lines: number): InvoicePdfInput {
  return {
    kind: "invoice",
    number: "TSWS-000001",
    issuedAt: Date.UTC(2026, 8, 14, 17),
    customer: {
      name: "Ferris Fabrication",
      address: "2200 Example Road, Cleburne TX 76033",
    },
    lineItems: Array.from({ length: lines }, (_, i) => ({
      qty: i + 1,
      unit: "ea",
      description: `Line item number ${i + 1} with a reasonable description`,
      rateCents: 1000 + i * 37,
      taxable: true,
    })),
    discountCents: 0,
    taxRateBasisPoints: 825,
    paymentsCents: 0,
  };
}

/** Descriptions of 200 characters, so a row is several lines high. */
const long = (i: number) => `Made-up line ${i} `.repeat(20).slice(0, 200);

function longInvoiceOf(lines: number): InvoicePdfInput {
  const input = invoiceOf(lines);
  return {
    ...input,
    lineItems: input.lineItems.map((line, i) => ({
      ...line,
      description: long(i),
    })),
  };
}

function longProposalOf(lines: number): InvoicePdfInput {
  return {
    ...longInvoiceOf(lines),
    kind: "proposal",
    proposal: {
      splitBy: "percent",
      milestones: Array.from({ length: 20 }, (_, i) => ({
        id: `m${i}`,
        name: `Made-up step ${i}`,
        share: 500,
        due: "On a made-up day",
        daysToPay: 7,
      })),
    },
  };
}

function longSlipOf(lines: number): PackingSlipPdfInput {
  return {
    number: "PS-000001",
    shippedAt: Date.UTC(2026, 8, 14, 17),
    customer: { name: "Ferris Fabrication" },
    shipToName: "Ferris Fabrication",
    lineItems: Array.from({ length: lines }, (_, i) => ({
      partNumber: `P-${i}`,
      description: long(i),
      qty: 1,
      unit: "ea",
    })),
  };
}

async function rendersToResolve(input: InvoicePdfInput): Promise<number> {
  renders.count = 0;
  await renderInvoicePdf(input);
  return renders.count;
}

/** A PDF without the moment it was made and the file ID that comes from it. */
const undated = (bytes: Uint8Array) =>
  Buffer.from(bytes)
    .toString("latin1")
    .replace(/\(D:\d{14}Z?\)/g, "")
    .replace(/\/ID \[[^\]]*\]/g, "");

const pagesOf = (pdf: string) =>
  Math.max(...[...pdf.matchAll(/\/Count\s+(\d+)/g)].map(([, n]) => Number(n)));

/** The answer by brute force: every count drawn, the most that adds no page. */
async function mostFiller(draw: (fillerRows: number) => Promise<Uint8Array>) {
  const bare = undated(await draw(0));
  let most = bare;
  for (let rows = 1; rows <= 12; rows++) {
    const pdf = undated(await draw(rows));
    if (pagesOf(pdf) <= pagesOf(bare)) most = pdf;
  }
  return most;
}

beforeEach(() => {
  renders.count = 0;
  renders.tamper = undefined;
});

describe("the cost of resolving filler rows", () => {
  // Bounds are the exact costs, not comfortable ceilings: slack is room for
  // the linear scan to creep back without any test noticing.
  it("settles a three-page invoice in two renders", async () => {
    // Its line items already fill the page, so the largest filler count fits
    // and probing that count first answers the question outright: one render
    // to measure the document bare, one to confirm the maximum.
    expect(await rendersToResolve(invoiceOf(40))).toBe(2);
  });

  it("settles a five-page invoice in two renders", async () => {
    // The cost does not grow with the document: more line items only make it
    // more certain that every filler count fits.
    expect(await rendersToResolve(invoiceOf(100))).toBe(2);
  });

  it("reads the room for blank rows from the first render", async () => {
    // Only some of the filler fits here. The first render says how much, so
    // nothing has to be searched for.
    expect(await rendersToResolve(invoiceOf(1))).toBe(2);
  });

  // These ends of the last page used to take five or six renders.
  it("settles a packing slip of 100 long lines in two renders", async () => {
    await renderPackingSlipPdf(longSlipOf(100));
    expect(renders.count).toBe(2);
  });

  it("settles an invoice of 99 long lines in one or two renders", async () => {
    expect(await rendersToResolve(longInvoiceOf(99))).toBeLessThanOrEqual(2);
  });

  it("settles a proposal of 97 long lines in two renders", async () => {
    expect(await rendersToResolve(longProposalOf(97))).toBe(2);
  });
});

describe("the filler rows that one render settles", () => {
  // A page count shows one row too many, never one too few. Trying every count
  // shows both.
  it("are as many as trying every count finds, on an invoice", async () => {
    for (let lines = 1; lines <= 9; lines++) {
      const input = longInvoiceOf(lines);
      renders.count = 0;
      const pdf = undated(await renderInvoicePdf(input));
      expect(renders.count).toBeLessThanOrEqual(2);
      const most = await mostFiller((fillerRows) =>
        renderInvoicePdf({ ...input, fillerRows }),
      );
      expect(pdf === most, `${lines} lines`).toBe(true);
    }
  });

  it("are as many as trying every count finds, on a packing slip", async () => {
    for (let lines = 1; lines <= 9; lines++) {
      const input = longSlipOf(lines);
      renders.count = 0;
      const pdf = undated(await renderPackingSlipPdf(input));
      expect(renders.count).toBeLessThanOrEqual(2);
      const most = await mostFiller((fillerRows) =>
        renderPackingSlipPdf({ ...input, fillerRows }),
      );
      expect(pdf === most, `${lines} lines`).toBe(true);
    }
  });

  it("are searched for when the layout cannot be read", async () => {
    const input = invoiceOf(1);
    const pdf = undated(await renderInvoicePdf(input));
    const read = renders.count;
    renders.tamper = (rendered) => {
      delete rendered._INTERNAL__LAYOUT__DATA_;
    };
    expect(await rendersToResolve(input)).toBeGreaterThan(read);
    expect(undated(await renderInvoicePdf(input)) === pdf).toBe(true);
  });

  it("are searched for when the layout has no place for the footer", async () => {
    const input = invoiceOf(1);
    const pdf = undated(await renderInvoicePdf(input));
    const read = renders.count;
    renders.tamper = (rendered) => {
      const footer =
        rendered._INTERNAL__LAYOUT__DATA_?.children[0]?.children.at(-1);
      if (footer) footer.box.top = Number.NaN;
    };
    expect(await rendersToResolve(input)).toBeGreaterThan(read);
    expect(undated(await renderInvoicePdf(input)) === pdf).toBe(true);
  });

  it("are searched for when the layout promises too much room", async () => {
    const input = invoiceOf(1);
    const searched = async (tamper: typeof renders.tamper) => {
      renders.tamper = tamper;
      renders.count = 0;
      const pdf = undated(await renderInvoicePdf(input));
      return { pdf, count: renders.count };
    };
    const unread = await searched((rendered) => {
      delete rendered._INTERNAL__LAYOUT__DATA_;
    });
    const wrong = await searched((rendered) => {
      const footer =
        rendered._INTERNAL__LAYOUT__DATA_?.children[0]?.children.at(-1);
      if (footer) footer.box.top += 26;
    });
    // One render more: the count that added a page and was thrown away.
    expect(wrong.count).toBe(unread.count + 1);
    expect(wrong.pdf === unread.pdf).toBe(true);
  });
});

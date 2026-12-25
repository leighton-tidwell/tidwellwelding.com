import { describe, expect, it } from "vitest";
import { type InvoicePdfInput, renderInvoicePdf } from "./invoicePdf";
import { clipNote, INVOICE_NOTES, wrapNote } from "./noteLines";
import {
  countPages,
  documentInfo,
  extractText,
  extractTextRuns,
} from "./pdfText";

/**
 * These tests read the text back out of the rendered PDF rather than inspecting
 * the layout module's own draw calls. A test that asserts on draw-ops only
 * proves the module agrees with itself; this fails when the document is wrong.
 */

const CUSTOMER = {
  name: "Ferris Fabrication LLC",
  contact: "Wade Ferris",
  phone: "(972) 555-0142",
  email: "wade@ferrisfab.test",
  address: "2200 Example Road, Cleburne TX 76033",
};

/** The reference invoice: seven lines, balance $9,932.48. */
const REFERENCE: InvoicePdfInput = {
  kind: "invoice",
  number: "TSWS-091426",
  issuedAt: Date.UTC(2026, 8, 14, 17),
  dueAt: Date.UTC(2026, 9, 14, 17),
  job: { number: "TSWS-J-091426", title: "Cantilever Gate" },
  customer: CUSTOMER,
  lineItems: [
    {
      qty: 1,
      unit: "ea",
      description:
        "Cantilever gate opener, single-arm unit with solar panel and battery box",
      rateCents: 264500,
      taxable: true,
    },
    {
      qty: 32,
      unit: "hr",
      description: "Shop fabrication, on-site fitting and delivery labor",
      rateCents: 16500,
      taxable: true,
    },
    {
      qty: 1,
      unit: "lot",
      description: "Fuel - delivery surcharge",
      rateCents: 3815,
      taxable: true,
    },
    {
      qty: 1,
      unit: "ea",
      description: "Steel channel, plate and welding consumables",
      rateCents: 98735,
      taxable: true,
    },
    {
      qty: 1,
      unit: "ea",
      description: "Primer and finish paint",
      rateCents: 12500,
      taxable: true,
    },
    {
      qty: 1,
      unit: "ea",
      description: "Grout",
      rateCents: 6000,
      taxable: true,
    },
    {
      qty: 1,
      unit: "ea",
      description: "Grinding and cutting discs",
      rateCents: 4000,
      taxable: true,
    },
  ],
  discountCents: 0,
  taxRateBasisPoints: 825,
  paymentsCents: 0,
  notes:
    "Gate set and tested; customer checked the travel and signed off at the end.",
};

function manyLines(count: number, prefix = "Line item number") {
  return Array.from({ length: count }, (_, i) => ({
    qty: 1,
    unit: "ea" as const,
    description: `${prefix} ${i + 1}`,
    rateCents: 5000,
    taxable: true,
  }));
}

describe("the reference invoice", () => {
  it("is a real single-page PDF", async () => {
    const bytes = await renderInvoicePdf(REFERENCE);

    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(bytes.byteLength).toBeGreaterThan(1000);
    expect(await countPages(bytes)).toBe(1);
  });

  it("shows the arithmetic the owner's paper invoice shows", async () => {
    const text = await extractText(await renderInvoicePdf(REFERENCE));

    expect(text).toContain("$9,175.50"); // subtotal
    expect(text).toContain("8.25%"); // tax rate
    expect(text).toContain("$756.98"); // sales tax
    expect(text).toContain("$9,932.48"); // balance due
  });

  it("carries every line item's description and amount", async () => {
    const text = await extractText(await renderInvoicePdf(REFERENCE));

    for (const line of REFERENCE.lineItems) {
      // Wrapping inserts line breaks, so compare on a distinctive fragment.
      const fragment = line.description.split(",")[0]!.split(" - ")[0];
      expect(text, `missing: ${line.description}`).toContain(fragment);
    }
    expect(text).toContain("$2,645.00");
    expect(text).toContain("$5,280.00");
    expect(text).toContain("$987.35");
  });

  it("prints the hourly unit only on hourly lines", async () => {
    const text = await extractText(await renderInvoicePdf(REFERENCE));

    // Hourly lines carry their unit; a flat per-item price does not. The
    // layout engine breaks a run after the slash, so the rate arrives as
    // "$165.00/" followed by "hr" — collapse the gap before asserting.
    const joined = text.replace(/\/ /g, "/");
    expect(joined).toContain("$165.00/hr");
    expect(joined).not.toContain("/ea");
  });

  it("has a name and a language for a screen reader", async () => {
    const named = async (over: Partial<InvoicePdfInput>) =>
      documentInfo(await renderInvoicePdf({ ...REFERENCE, ...over }));
    expect(await named({ kind: "proposal" })).toEqual({
      title: "PROPOSAL TSWS-091426",
      language: "en-US",
    });
    expect((await named({ voided: true })).title).toBe(
      "VOID INVOICE TSWS-091426",
    );
  });

  it("prints as a quote when asked, heading and number label both", async () => {
    const text = await extractText(
      await renderInvoicePdf({
        ...REFERENCE,
        kind: "quote",
        validUntil: Date.UTC(2026, 9, 9, 17),
      }),
    );

    expect(text).toContain("QUOTE");
    expect(text).toContain("QUOTE #");
    expect(text).toContain("TSWS-091426");
    // The date is how long the price holds, picked at download. The invoice's
    // own due date (Oct 14) is not printed on a quote at all.
    expect(text).toContain("VALID UNTIL");
    expect(text).toContain("Oct 9, 2026");
    expect(text).not.toContain("Oct 14, 2026");
    expect(text).not.toContain("DUE DATE");
    // Nothing is owed yet, so no billing words either.
    expect(text).toContain("QUOTE FOR");
    expect(text).toContain("QUOTE TOTAL");
    for (const billing of ["BILL TO", "PAYMENTS", "BALANCE DUE", "Make checks"])
      expect(text).not.toContain(billing);
    // The word must be gone everywhere, not just from the heading.
    expect(text).not.toContain("INVOICE");
    expect(
      await countPages(await renderInvoicePdf({ ...REFERENCE, kind: "quote" })),
    ).toBe(1);
  });

  it("says N/A on a quote with no last day, and nothing on an invoice with no due date", async () => {
    const undated = { ...REFERENCE, dueAt: undefined };
    const quote = await extractText(
      await renderInvoicePdf({ ...undated, kind: "quote" }),
    );
    expect(quote).toMatch(/VALID UNTIL\s+N\/A/);
    const invoice = await extractText(await renderInvoicePdf(undated));
    expect(invoice).toContain("DUE DATE");
    expect(invoice).not.toContain("N/A");
  });

  it("labels every field of the header grid", async () => {
    const text = await extractText(await renderInvoicePdf(REFERENCE));

    for (const label of [
      "INVOICE",
      "BILL TO",
      "ATTN",
      "PHONE",
      "EMAIL",
      "ADDRESS",
      "INVOICE #",
      "DATE",
      "CUSTOMER PO #",
      "JOB",
      "DUE DATE",
    ]) {
      expect(text, `missing label: ${label}`).toContain(label);
    }

    expect(text).toContain("Ferris Fabrication LLC");
    expect(text).toContain("(972) 555-0142");
    expect(text).toContain("wade@ferrisfab.test");
    expect(text).toContain("2200 Example Road, Cleburne TX 76033");
    expect(text).toContain("TSWS-091426");
    expect(text).toContain("Cantilever Gate");
  });

  it("leaves out the boxes a person paying for their own job has no use for", async () => {
    const { customerPo, ...rest } = REFERENCE;
    const customer = { ...REFERENCE.customer, individual: true };
    const text = await extractText(
      await renderInvoicePdf({ ...rest, customer }),
    );
    expect(text).not.toContain("ATTN");
    expect(text).not.toContain("CUSTOMER PO #");
    for (const kept of ["BILL TO", "PHONE", "EMAIL", "DATE", "DUE DATE"]) {
      expect(text).toContain(kept);
    }
    // One they did give is printed.
    const withPo = await renderInvoicePdf({
      ...rest,
      customer,
      customerPo: "PO-77",
    });
    expect(await extractText(withPo)).toContain("PO-77");
  });

  it("carries the business details from src/lib/business.ts", async () => {
    const text = await extractText(await renderInvoicePdf(REFERENCE));

    expect(text).toContain("Tidwell Specialty Welding Services");
    expect(text).toContain("4889 Glen Rose Highway, Ste 400");
    expect(text).toContain("Granbury, TX 76048");
    expect(text).toContain("(817) 894-6357");
    expect(text).toContain("eric@tidwellwelding.com");
  });

  it("shows the totals block, notes box and footer", async () => {
    const text = await extractText(await renderInvoicePdf(REFERENCE));

    for (const label of [
      "SUBTOTAL",
      "DISCOUNT",
      "TAX RATE",
      "SALES TAX",
      "PAYMENTS",
      "BALANCE DUE",
      "NOTES / WORK PERFORMED",
      "Thank you for your business.",
    ]) {
      expect(text, `missing: ${label}`).toContain(label);
    }
    expect(text).toContain("Gate set and tested");
  });

  it("prints the due date in the header grid", async () => {
    const text = await extractText(await renderInvoicePdf(REFERENCE));

    expect(text).toContain("DUE DATE");
    expect(text).toContain("Oct 14, 2026");
  });

  it("does not print the payment terms", async () => {
    // The due date says when to pay; a TERMS line beside it only contradicted
    // it ("Due upon receipt" next to a date a month out).
    const text = await extractText(await renderInvoicePdf(REFERENCE));

    expect(text).not.toContain("TERMS");
    expect(text).not.toContain("Due upon receipt");
  });
});

describe("long and awkward text", () => {
  it("keeps an unbroken 100-character part number inside its column", async () => {
    // This is the case that broke the hand-rolled renderer: no spaces to wrap
    // on, so the text ran straight through the RATE and AMOUNT columns.
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      lineItems: [
        {
          qty: 1,
          unit: "ea",
          description:
            "Part ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789012345678901234567890123456789",
          rateCents: 264500,
          taxable: true,
        },
      ],
    });

    const runs = await extractTextRuns(bytes);

    // The part number must arrive as several short runs, not one long one.
    // (The footer's small print is legitimately long and full-width, so this
    // looks only at runs carrying the part number itself.)
    const partRuns = runs.filter((r) => /ABCDEF|^\d{7,}/.test(r));
    expect(partRuns.length).toBeGreaterThan(1);
    for (const run of partRuns) {
      expect(run.length, `run too wide for the column: ${run}`).toBeLessThan(
        30,
      );
    }

    // The price is still present and legible as its own run.
    expect(runs.some((r) => r.includes("$2,645.00"))).toBe(true);
  });

  it("breaks a long URL rather than overprinting the price", async () => {
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      lineItems: [
        {
          qty: 1,
          unit: "ea",
          description:
            "See https://www.example.com/some/really/deep/path/that/never/ends/index.html",
          rateCents: 5000,
          taxable: true,
        },
      ],
    });

    const runs = await extractTextRuns(bytes);

    // The URL is broken into column-width pieces rather than one long run.
    const urlRuns = runs.filter(
      (r) => r.includes("example.com") || r.includes("//"),
    );
    expect(urlRuns.length).toBeGreaterThan(0);
    for (const run of urlRuns) {
      expect(run.length, `run too wide for the column: ${run}`).toBeLessThan(
        40,
      );
    }
    expect(runs.some((r) => r.includes("$50.00"))).toBe(true);
  });

  it("renders accented characters without dropping them", async () => {
    const text = await extractText(
      await renderInvoicePdf({
        ...REFERENCE,
        lineItems: [
          {
            qty: 1,
            unit: "ea",
            description: "Fabricacion e instalacion de puerta",
            rateCents: 5000,
            taxable: true,
          },
        ],
        customer: { ...CUSTOMER, name: "Fabricación Zürich" },
      }),
    );

    expect(text).toContain("Fabricación Zürich");
  });

  it("keeps a very long customer name from displacing the grid", async () => {
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      customer: {
        ...CUSTOMER,
        name: "Ferris Fabrication and Structural Steel Erection Services of North Central Texas LLC",
      },
    });

    // Still one page, and the right-hand column's labels survive.
    expect(await countPages(bytes)).toBe(1);
    const text = await await extractText(bytes);
    expect(text).toContain("INVOICE #");
    expect(text).toContain("DUE DATE");
  });

  it("formats the phone and prints the whole email in the contact row", async () => {
    // Modelled on a past bug: the phone printed as typed and the email was cut to "…".
    const email = "Accounting@plaincrete.test";
    const runs = await extractTextRuns(
      await renderInvoicePdf({
        ...REFERENCE,
        customer: {
          name: "Plaincrete LLC",
          contact: "Controller",
          phone: "4695550186",
          email,
        },
      }),
    );

    expect(runs).toContain("(469) 555-0186");
    expect(runs).toContain(email);
  });

  it("prints all of a phone with more typed after it", async () => {
    for (const phone of [
      "817-555-0100/817-555-0142/817-555-0177 ask for Sam in the front office, not before 9 or after 4:30",
      // The longest phone allowed, with nowhere to break it, then all breaks.
      `817-555-0100${"W".repeat(88)}`,
      `817-555-0100${"\nx".repeat(44)}`,
    ]) {
      const bytes = await renderInvoicePdf({
        ...REFERENCE,
        customer: { ...CUSTOMER, phone },
      });
      expect((await extractText(bytes)).replace(/\s/g, "")).toContain(
        phone.replace(/\s/g, ""),
      );
      expect(await countPages(bytes)).toBe(1);
    }
  });

  it("fills the email line and breaks only an address too wide for it", async () => {
    const runsFor = async (email: string) =>
      extractTextRuns(
        await renderInvoicePdf({
          ...REFERENCE,
          customer: { name: "Flintridge Refrigeration", email },
        }),
      );

    // Modelled on a past bug: an address that fits the cell printed split after
    // its first letters. This one is 139.5 points wide in a 140 point cell, so
    // it is the printed width that matters here, not the number of characters.
    const fits = "g.maddox@flintridgerefrigeration.test";
    expect(await runsFor(fits)).toContain(fits);

    const wide = await runsFor("accounts.payable@flintridgerefrigeration.test");
    expect(wide).toContain("accounts.payable@");
    expect(wide).toContain("flintridgerefrigeration.test");
  });

  it("handles a large amount without truncating the digits", async () => {
    const text = await extractText(
      await renderInvoicePdf({
        ...REFERENCE,
        lineItems: [
          {
            qty: 1,
            unit: "ea",
            description: "Structural package",
            rateCents: 12345678,
            taxable: true,
          },
        ],
      }),
    );

    expect(text).toContain("$123,456.78");
  });
});

describe("filling the page", () => {
  it("never adds filler rows that push the totals onto another page", async () => {
    // Eleven lines, several of which wrap: the old character-count estimate
    // computed a partial last row, then padded it out with blank rows until
    // the totals were forced onto a second, near-empty page.
    const lineItems = [
      ...REFERENCE.lineItems,
      {
        qty: 1,
        unit: "hr" as const,
        description: "",
        rateCents: 17500,
        taxable: true,
      },
      {
        qty: 1,
        unit: "hr" as const,
        description: "",
        rateCents: 17500,
        taxable: true,
      },
      {
        qty: 1,
        unit: "hr" as const,
        description: "",
        rateCents: 17500,
        taxable: true,
      },
      {
        qty: 1,
        unit: "hr" as const,
        description: "",
        rateCents: 17500,
        taxable: true,
      },
    ];

    // This content genuinely needs more than one page, so the guarantee is not
    // "one page" but "filler costs nothing": the same length either way.
    const withFiller = await renderInvoicePdf({ ...REFERENCE, lineItems });
    const bare = await renderInvoicePdf({
      ...REFERENCE,
      lineItems,
      suppressFillerRows: true,
    });

    expect(await countPages(withFiller)).toBe(await countPages(bare));
  }, 60_000);

  it("does not spill for the sake of filler at any line count", async () => {
    // Whatever the count, adding blank rows must never cost an extra page:
    // the page count has to match what the same invoice needs with no filler
    // at all.
    for (const count of [1, 5, 8, 9, 10, 11, 12]) {
      const lineItems = Array.from({ length: count }, (_, i) => ({
        qty: 1,
        unit: "ea" as const,
        description: `Fabrication and installation work, item number ${i + 1}`,
        rateCents: 5000,
        taxable: true,
      }));

      const withFiller = await renderInvoicePdf({ ...REFERENCE, lineItems });
      const bare = await renderInvoicePdf({
        ...REFERENCE,
        lineItems,
        suppressFillerRows: true,
      });

      expect(
        await countPages(withFiller),
        `${count} lines gained a page from filler`,
      ).toBe(await countPages(bare));
    }
  }, 120_000);

  it("keeps a full page of rows on one page with the job printed", async () => {
    // Eleven rows, two of them wrapping: the longest invoice Eric has sent.
    // The job line above the table must not push its totals to a second page.
    const wraps =
      "Miles for delivery, packaging, loading, unloading, fuel and shipping";
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      job: { number: "TSWS-J-040826", title: "Stair rail" },
      notes: undefined,
      lineItems: manyLines(11).map((line, i) =>
        i === 4 || i === 8 ? { ...line, description: wraps } : line,
      ),
    });
    expect(await extractText(bytes)).toContain("TSWS-J-040826");
    expect(await countPages(bytes)).toBe(1);
  });

  it("fits at least eleven single-line rows on one page", async () => {
    // A form that breaks after seven short lines wastes most of a sheet.
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      lineItems: manyLines(11),
    });
    expect(await countPages(bytes)).toBe(1);
  });

  it("keeps the totals, notes and footer on the page with the last row", async () => {
    const text = await extractText(
      await renderInvoicePdf({ ...REFERENCE, lineItems: manyLines(11) }),
    );

    expect(text).toContain("Line item number 11");
    expect(text).toContain("BALANCE DUE");
    expect(text).toContain("NOTES / WORK PERFORMED");
    expect(text).toContain("Thank you for your business.");
  });

  it("draws empty filler rows so a short invoice still reads as a form", async () => {
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      lineItems: manyLines(2),
    });
    expect(await countPages(bytes)).toBe(1);
    // The table should still reach down toward the totals rather than stopping
    // right under the second row; that is a visual property, so the check here
    // is that the document stays one page and keeps its furniture.
    const text = await await extractText(bytes);
    expect(text).toContain("BALANCE DUE");
    expect(text).toContain("NOTES / WORK PERFORMED");
  });
});

describe("multiple pages", () => {
  it("paginates forty line items without losing one", async () => {
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      lineItems: manyLines(40),
    });

    expect(await countPages(bytes)).toBeGreaterThan(1);

    const text = await await extractText(bytes);
    for (let i = 1; i <= 40; i += 1) {
      expect(text, `line ${i} missing`).toContain(`Line item number ${i}`);
    }
  });

  it("repeats the column headings on every page", async () => {
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      lineItems: manyLines(40),
    });
    const runs = await extractTextRuns(bytes);

    const headingCount = runs.filter((r) => r.includes("QTY / HRS")).length;
    expect(headingCount).toBeGreaterThanOrEqual(2);
  });

  it("prints the totals once, on the final page", async () => {
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      lineItems: manyLines(40),
    });
    const runs = await extractTextRuns(bytes);

    expect(runs.filter((r) => r.includes("BALANCE DUE")).length).toBe(1);
    expect(
      runs.filter((r) => r.includes("$9,932.48")).length,
    ).toBeLessThanOrEqual(1);
  });

  it("survives a hundred line items", async () => {
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      lineItems: manyLines(100),
    });

    expect(await countPages(bytes)).toBeGreaterThanOrEqual(3);
    const text = await await extractText(bytes);
    expect(text).toContain("Line item number 1 ");
    expect(text).toContain("Line item number 100");
    expect(text).toContain("BALANCE DUE");
  });
});

describe("edge cases", () => {
  it("calls money paid over the total a credit, without a minus sign", async () => {
    const bytes = await renderInvoicePdf({
      ...REFERENCE,
      lineItems: manyLines(1),
      taxRateBasisPoints: 0,
      paymentsCents: 7500,
    });
    const text = await extractText(bytes);
    expect(text).toMatch(/CREDIT\s*\$25\.00/);
    expect(text).not.toContain("BALANCE DUE");
  });

  it("heads a void invoice VOID and does not ask for payment", async () => {
    const text = await extractText(
      await renderInvoicePdf({ ...REFERENCE, voided: true }),
    );
    expect(text).toContain("VOID INVOICE");
    expect(text).toContain("NOTHING DUE");
    expect(text).not.toContain("BALANCE DUE");
    expect(text).not.toContain("Make checks payable");
  });

  it("renders an invoice with no line items at all", async () => {
    const bytes = await renderInvoicePdf({ ...REFERENCE, lineItems: [] });

    expect(await countPages(bytes)).toBe(1);
    const text = await await extractText(bytes);
    expect(text).toContain("BALANCE DUE");
    expect(text).toContain("$0.00");
  });

  it("renders with no notes, keeping the notes box as blank ruled lines", async () => {
    const bytes = await renderInvoicePdf({ ...REFERENCE, notes: undefined });

    expect(await countPages(bytes)).toBe(1);
    expect(await extractText(bytes)).toContain("NOTES / WORK PERFORMED");
  });

  it("prints a full notes box one line to a rule", async () => {
    // Capitals and kerned pairs (AV, To, Wa) are where the renderer's measure
    // of a line is most likely to differ from the wrap's.
    const notes = clipNote(
      "AVAILABLE TODAY: Wall-mounted WAVE gate, Type 304 stainless. ".repeat(
        12,
      ),
      INVOICE_NOTES,
    );
    const lines = wrapNote(notes, INVOICE_NOTES.width);
    expect(lines).toHaveLength(INVOICE_NOTES.lines);

    const bytes = await renderInvoicePdf({ ...REFERENCE, notes });

    // A line the renderer wrapped again would come back as two runs, and
    // would have spilled off its rule to do it.
    const runs = await extractTextRuns(bytes);
    for (const line of lines) expect(runs).toContain(line);
    expect(await countPages(bytes)).toBe(1);
  });

  it("prints every line of an older note longer than the box", async () => {
    const notes = "one\ntwo\nthree\nfour\nfive\nsix\nseven";
    const bytes = await renderInvoicePdf({ ...REFERENCE, notes });

    const runs = await extractTextRuns(bytes);
    for (const line of notes.split("\n")) expect(runs).toContain(line);
    expect(await countPages(bytes)).toBe(1);
  });

  it("shows a discount and payments when they carry a value", async () => {
    const text = await extractText(
      await renderInvoicePdf({
        ...REFERENCE,
        discountCents: 5000,
        paymentsCents: 250000,
      }),
    );

    expect(text).toContain("-$50.00");
    expect(text).toContain("-$2,500.00");
  });

  it("prints a paid invoice as paid in full", async () => {
    const lineItems = [
      {
        qty: 1,
        unit: "ea" as const,
        description: "Gate",
        rateCents: 43210,
        taxable: false,
      },
    ];
    const runs = await extractTextRuns(
      await renderInvoicePdf({ ...REFERENCE, lineItems, paid: true }),
    );
    expect(runs).toContain("-$432.10");
  });

  it("never prints a negative zero", async () => {
    const text = await extractText(
      await renderInvoicePdf({
        ...REFERENCE,
        discountCents: 0,
        paymentsCents: 0,
      }),
    );

    expect(text).not.toContain("-$0.00");
    expect(text).toContain("$0.00");
  });

  it("marks a non-taxable line as No and excludes it from the tax", async () => {
    const text = await extractText(
      await renderInvoicePdf({
        ...REFERENCE,
        lineItems: [
          {
            qty: 1,
            unit: "hr",
            description: "Exempt labor",
            rateCents: 100000,
            taxable: false,
          },
          {
            qty: 1,
            unit: "ea",
            description: "Taxable materials",
            rateCents: 100000,
            taxable: true,
          },
        ],
      }),
    );

    expect(text).toContain("No");
    // Tax on $1,000 only, not $2,000.
    expect(text).toContain("$82.50");
  });

  it("embeds the shop logo", async () => {
    const { LOGO_BYTES } = await import("./invoiceLogo");
    const withLogo = await renderInvoicePdf({
      ...REFERENCE,
      logoPngBytes: LOGO_BYTES,
    });
    const without = await renderInvoicePdf(REFERENCE);

    expect(withLogo.byteLength).toBeGreaterThan(without.byteLength + 1000);
  });

  it("renders US Letter pages", async () => {
    const bytes = await renderInvoicePdf(REFERENCE);
    const pdf = Buffer.from(bytes).toString("latin1");
    // 612 x 792 points.
    expect(pdf).toMatch(/MediaBox\s*\[\s*0\s+0\s+612\s+792\s*\]/);
  });
});

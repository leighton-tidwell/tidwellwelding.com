import { describe, expect, test } from "vitest";
import { type InvoicePdfInput, renderInvoicePdf } from "./invoicePdf";
import { BUILT_IN_DEFAULTS } from "./lib/proposalTerms";
import { countPages, extractText } from "./pdfText";

const terms = BUILT_IN_DEFAULTS.terms;
const milestone = (id: string, share: number) => ({
  id,
  name: `Part ${id}`,
  share,
  due: `When ${id} is up`,
  daysToPay: 14,
});
/** $10,825.00 with tax, in two parts. */
const PROPOSAL = {
  kind: "proposal",
  number: "TSWS-P-091426",
  issuedAt: Date.UTC(2026, 8, 14, 17),
  job: { number: "TSWS-J-091426", title: "Mezzanine" },
  customer: { name: "Ferris Fabrication LLC", contact: "Wade Ferris" },
  lineItems: [
    {
      qty: 1,
      unit: "lot",
      description: "Mezzanine frame",
      rateCents: 1_000_000,
      taxable: true,
    },
  ],
  discountCents: 0,
  taxRateBasisPoints: 825,
  paymentsCents: 0,
  proposal: {
    splitBy: "percent",
    milestones: [milestone("a", 4000), milestone("b", 6000)],
    terms,
  },
} satisfies InvoicePdfInput;

const withProposal = (
  change: Partial<NonNullable<InvoicePdfInput["proposal"]>>,
): InvoicePdfInput => ({
  ...PROPOSAL,
  proposal: { ...PROPOSAL.proposal, ...change },
});
const textOf = async (input: InvoicePdfInput) =>
  extractText(await renderInvoicePdf(input));

describe("a proposal's PDF", () => {
  test("has the price, then the payment schedule and terms", async () => {
    const bytes = await renderInvoicePdf(PROPOSAL);
    expect(await countPages(bytes)).toBe(2);
    const text = await extractText(bytes);
    for (const printed of [
      "PROPOSAL FOR",
      "PROPOSAL #",
      "VALID UNTIL N/A",
      "PROPOSAL TOTAL $10,825.00",
      "Payment schedule and terms are on the next page.",
      "Page 2 of 2",
      "Part a 40% When a is up 14 $4,330.00",
      "Part b 60% When b is up 14 $6,495.00",
      "TOTAL 100% $10,825.00",
      `Late payment ${terms.suspend}`,
    ]) {
      expect(text).toContain(printed);
    }
    // Boxes left empty, what only an invoice has, and what is finished.
    expect(text).not.toMatch(
      /Not included|Other terms|QUOTE|INVOICE|PAYMENTS|DRAFT/,
    );
  });

  test("leaves the share out when it is split in dollars", async () => {
    const text = await textOf(
      withProposal({
        splitBy: "amount",
        milestones: [milestone("a", 82_500), milestone("b", 1_000_000)],
      }),
    );
    expect(text).toContain("Part a When a is up 14 $825.00");
    expect(text).toContain("TOTAL $10,825.00");
    expect(text).not.toContain("SHARE");
  });

  test("prints the shop's own terms in place of the boxes, under the same table", async () => {
    const text = await textOf(
      withProposal({ terms: { ...terms, own: "First.\n\nSecond." } }),
    );
    expect(text).toContain("Part a 40% When a is up 14 $4,330.00");
    expect(text).toContain("TERMS First. Second.");
    expect(text).not.toContain("Late payment");
  });

  test("does not promise terms when every box is empty", async () => {
    const text = await textOf(
      withProposal({
        terms: {
          progress: "",
          suspend: "",
          changes: "",
          acceptance: "",
          exclusions: "",
          other: "",
        },
      }),
    );
    expect(text).toContain("The payment schedule is on the next page.");
  });

  test("prints the built-in wording on one from before terms were added", async () => {
    expect(await textOf(withProposal({ terms: undefined }))).toContain(
      terms.acceptance,
    );
  });

  test("says when the schedule is not finished", async () => {
    const text = await textOf(
      withProposal({ milestones: [milestone("a", 4000)] }),
    );
    expect(text).toContain("DRAFT: the payment schedule is not finished.");
    expect(text).toContain("TOTAL 40% $4,330.00");
    expect(await textOf(withProposal({ milestones: [] }))).toContain("DRAFT:");
  });

  test("runs long terms onto more pages, with all of them on it", async () => {
    // Close to the 6,000 characters allowed.
    const own = Array.from(
      { length: 110 },
      (_, i) => `Clause ${i + 1}: the frame stays under cover here.`,
    ).join("\n");
    const bytes = await renderInvoicePdf(
      withProposal({ terms: { ...terms, own } }),
    );
    expect(await countPages(bytes)).toBe(4);
    const text = await extractText(bytes);
    expect(text).toContain("Page 4 of 4");
    expect(text.match(/Clause \d+: the frame/g)).toHaveLength(110);
    // Page 1 keeps its layout: only its own lines decide how full it is.
    expect(text.indexOf("PROPOSAL TOTAL")).toBeLessThan(
      text.indexOf("Page 2 of 4"),
    );
  });
});

"use node";

import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { Infer } from "convex/values";
import { LEGAL_NAME } from "../src/lib/business";
import {
  computeInvoiceTotals,
  formatMoney,
  formatRate,
  type InvoiceLine,
  lineAmountCents,
} from "./invoiceMath";
import type { proposalValidator } from "./lib/proposals";
import { termsOf } from "./lib/proposalTerms";
import { INVOICE_NOTES } from "./noteLines";
import {
  base,
  cell,
  emailLinesFor,
  formatDate,
  GREY,
  Letterhead,
  MetaLine,
  type MetaValue,
  NoteLines,
  type OnLayout,
  phoneLinesFor,
  RED,
  renderWithFiller,
  SHADE,
} from "./pdfLayout";
import { ProposalPages, printedTerms } from "./proposalPages";

/**
 * Invoice PDF rendering.
 *
 * Laid out with @react-pdf/renderer rather than hand-computed coordinates: the
 * flexbox engine wraps long text inside its column, sizes rows to their
 * content, and paginates on its own. The previous coordinate-based renderer
 * could not break an unbroken token (a part number or a URL), so such a
 * description printed straight across the RATE and AMOUNT columns.
 */

export type { InvoiceLine };

export type InvoicePdfInput = {
  /** Heading, number label and the name of the date under them. */
  kind: "quote" | "proposal" | "invoice";
  /** Set on a proposal: its payment schedule and terms, on pages of their own. */
  proposal?: Infer<typeof proposalValidator>;
  number: string;
  issuedAt: number;
  dueAt?: number;
  /** Printed on a quote or proposal, in place of the due date. N/A without one. */
  validUntil?: number;
  customerPo?: string;
  job?: { number: string; title: string };
  customer: {
    name: string;
    /** One person paying for their own job: no one to print beside ATTN. */
    individual?: boolean;
    contact?: string;
    email?: string;
    phone?: string;
    address?: string;
  };
  lineItems: InvoiceLine[];
  discountCents: number;
  taxRateBasisPoints: number;
  /** Set on an invoice for a milestone (invoiceMath.ts). */
  fixedTaxCents?: number;
  paymentsCents: number;
  paid?: boolean;
  /** Heads the page VOID, so it is never sent out as money owed. */
  voided?: boolean;
  notes?: string;
  /** PNG or JPEG bytes. Named for history; either format works. */
  logoPngBytes?: Uint8Array;
  /**
   * Blank rows drawn under the last entry. Resolved by measurement in
   * renderInvoicePdf rather than set by callers.
   */
  fillerRows?: number;
  /** Skip filler entirely. Used to measure the document's natural length. */
  suppressFillerRows?: boolean;
};

const styles = StyleSheet.create({
  cQty: cell(72),
  cDesc: cell(),
  cRate: cell(96),
  cTax: cell(76),
  cAmount: cell(96, true),

  nextPage: { fontSize: 8.5, marginBottom: 6 },

  // Foot: notes beside totals ----------------------------------------------
  foot: { flexDirection: "row", marginTop: 12, gap: 12 },
  notes: { flex: 1 },

  totals: { width: 246 },
  totalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 3.5,
    paddingHorizontal: 10,
  },
  totalRowShaded: { backgroundColor: SHADE },
  totalLabel: { fontSize: 7.5, fontFamily: "Helvetica-Bold", color: GREY },
  totalValue: { fontSize: 9 },
  balanceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: RED,
    paddingVertical: 8,
    paddingHorizontal: 10,
    marginTop: 4,
  },
  balanceLabel: {
    fontSize: 9.5,
    fontFamily: "Helvetica-Bold",
    color: "#FFFFFF",
  },
  balanceValue: {
    fontSize: 12,
    fontFamily: "Helvetica-Bold",
    color: "#FFFFFF",
  },
});

const TERMS =
  "Customer is responsible for approved labor, materials, applicable taxes, " +
  "and agreed travel or mobilization charges.";

function formatPercent(basisPoints: number): string {
  return `${(basisPoints / 100).toFixed(2).replace(/\.00$/, "")}%`;
}

/** Whole numbers print bare; part-hours keep their decimals. */
function formatQty(qty: number): string {
  return Number.isInteger(qty) ? String(qty) : String(qty);
}

function InvoiceDocument({
  input,
  onLayout,
}: {
  input: InvoicePdfInput;
  onLayout?: OnLayout;
}) {
  const totals = computeInvoiceTotals({
    lines: input.lineItems,
    discountCents: input.discountCents,
    taxRateBasisPoints: input.taxRateBasisPoints,
    fixedTaxCents: input.fixedTaxCents,
    paymentsCents: input.paymentsCents,
    paid: input.paid,
  });

  const { customer } = input;
  const isInvoice = input.kind === "invoice";
  const title = input.kind.toUpperCase();
  const heading = input.voided ? `VOID ${title}` : title;
  // Nothing is owed on a quote or proposal: it says how long the price holds in
  // place of the due date, and ends on a total with no payments or balance.
  const dateLabel = isInvoice ? "DUE DATE" : "VALID UNTIL";
  const dateValue = isInvoice ? input.dueAt : input.validUntil;
  const emailLines = emailLinesFor(customer.email);

  const leftFields: Array<[string, MetaValue]> = [
    [isInvoice ? "BILL TO" : `${title} FOR`, customer.name],
    // Blank rather than echoing the company: this row names a person, and
    // repeating the business name reads as a data-entry mistake.
    ...(customer.individual
      ? []
      : ([["ATTN", customer.contact ?? ""]] as Array<[string, MetaValue]>)),
    ["PHONE", phoneLinesFor(customer.phone)],
    ["EMAIL", emailLines],
  ];
  const rightFields: Array<[string, string]> = [
    [`${title} #`, input.number],
    ["DATE", formatDate(input.issuedAt)],
    // A person rarely has a PO, so an empty box would only look unfinished.
    ...(customer.individual && !input.customerPo
      ? []
      : ([["CUSTOMER PO #", input.customerPo ?? ""]] as Array<
          [string, string]
        >)),
    // Blank when unset, like the other cells. On a quote or proposal that
    // would read as forgotten, and the customer has to know that the price has
    // no last day.
    [
      dateLabel,
      dateValue !== undefined ? formatDate(dateValue) : isInvoice ? "" : "N/A",
    ],
  ];

  // Zeros print as $0.00, never -$0.00 — the paper form lists these rows even
  // when they are empty, so the reader can see nothing was left out.
  const signed = (cents: number) =>
    cents > 0 ? `-${formatMoney(cents)}` : formatMoney(0);

  const totalRows: Array<[string, string]> = [
    ["SUBTOTAL", formatMoney(totals.subtotalCents)],
    ["DISCOUNT", signed(totals.discountCents)],
    ["TAX RATE", formatPercent(input.taxRateBasisPoints)],
    ["SALES TAX", formatMoney(totals.taxCents)],
  ];
  if (isInvoice) totalRows.push(["PAYMENTS", signed(totals.paymentsCents)]);

  const fillerCount = input.fillerRows ?? 0;

  return (
    <Document
      title={`${heading} ${input.number}`}
      language="en-US"
      onRender={onLayout}
    >
      <Page size="LETTER" style={base.page}>
        <Letterhead title={heading} logoPngBytes={input.logoPngBytes} />

        {/* Paired by row, not by column, so a taller left cell (two contact
            lines) stretches its right-hand neighbour and the rules line up. */}
        <View>
          {rightFields.map(([label, value], i) => {
            // The right side is never the shorter one: only the left can lose
            // a field on its own.
            const [leftLabel, leftValue] = leftFields[i] ?? ["", ""];
            return (
              <View key={label} style={base.metaRow}>
                <MetaLine label={leftLabel} value={leftValue} />
                <MetaLine label={label} value={value} />
              </View>
            );
          })}
          {input.job && (
            <View style={base.metaRow}>
              <MetaLine
                label="JOB"
                value={`${input.job.number}, ${input.job.title}`}
              />
            </View>
          )}
          <View style={base.metaRow}>
            <MetaLine label="ADDRESS" value={customer.address ?? ""} />
          </View>
        </View>

        <View style={base.table}>
          {/* `fixed` repeats the head on every page react-pdf creates. */}
          <View style={base.tHead} fixed>
            <View style={styles.cQty}>
              <Text style={base.tHeadText}>QTY / HRS</Text>
            </View>
            <View style={styles.cDesc}>
              <Text style={base.tHeadText}>
                DESCRIPTION OF WORK / MATERIALS
              </Text>
            </View>
            <View style={styles.cRate}>
              <Text style={base.tHeadText}>RATE</Text>
            </View>
            <View style={styles.cTax}>
              <Text style={base.tHeadText}>TAX</Text>
            </View>
            <View style={styles.cAmount}>
              <Text style={base.tHeadText}>AMOUNT</Text>
            </View>
          </View>

          {input.lineItems.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static PDF render, rows never reorder.
            <View style={base.tRow} key={`line-${i}`} wrap={false}>
              <View style={styles.cQty}>
                <Text style={base.cellCentre}>{formatQty(line.qty)}</Text>
              </View>
              <View style={styles.cDesc}>
                <Text style={base.cellText}>{line.description}</Text>
              </View>
              <View style={styles.cRate}>
                <Text style={base.cellCentre}>
                  {formatRate(line.rateCents, line.unit)}
                </Text>
              </View>
              <View style={styles.cTax}>
                <Text style={base.cellCentre}>
                  {line.taxable ? "Yes" : "No"}
                </Text>
              </View>
              <View style={styles.cAmount}>
                <Text style={base.cellCentre}>
                  {formatMoney(lineAmountCents(line))}
                </Text>
              </View>
            </View>
          ))}

          {Array.from({ length: fillerCount }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: blank filler rows; position is the identity.
            <View style={base.tRow} key={`filler-${i}`} wrap={false}>
              <View style={styles.cQty}>
                <Text style={base.cellCentre}> </Text>
              </View>
              <View style={styles.cDesc}>
                <Text style={base.cellText}> </Text>
              </View>
              <View style={styles.cRate}>
                <Text style={base.cellCentre}> </Text>
              </View>
              <View style={styles.cTax}>
                <Text style={base.cellCentre}> </Text>
              </View>
              <View style={styles.cAmount}>
                <Text style={base.cellCentre}> </Text>
              </View>
            </View>
          ))}
        </View>

        <View style={styles.foot} wrap={false}>
          <View style={styles.notes}>
            <View style={base.notesHead}>
              <Text style={base.notesHeadText}>NOTES / WORK PERFORMED</Text>
            </View>
            <NoteLines text={input.notes ?? ""} box={INVOICE_NOTES} />
          </View>

          <View style={styles.totals}>
            {totalRows.map(([label, value], i) => (
              <View
                key={label}
                style={
                  i % 2 === 0
                    ? [styles.totalRow, styles.totalRowShaded]
                    : styles.totalRow
                }
              >
                <Text style={styles.totalLabel}>{label}</Text>
                <Text style={styles.totalValue}>{value}</Text>
              </View>
            ))}
            <View style={styles.balanceRow}>
              <Text style={styles.balanceLabel}>
                {!isInvoice
                  ? `${title} TOTAL`
                  : input.voided
                    ? "NOTHING DUE"
                    : totals.balanceCents < 0
                      ? "CREDIT"
                      : "BALANCE DUE"}
              </Text>
              <Text style={styles.balanceValue}>
                {formatMoney(
                  !isInvoice
                    ? totals.totalCents
                    : input.voided
                      ? 0
                      : Math.abs(totals.balanceCents),
                )}
              </Text>
            </View>
          </View>
        </View>

        <View style={base.footer}>
          {input.proposal && (
            <Text style={styles.nextPage}>
              {printedTerms(termsOf(input.proposal)).length > 0
                ? "Payment schedule and terms are on the next page."
                : "The payment schedule is on the next page."}
            </Text>
          )}
          <Text style={base.thanks}>Thank you for your business.</Text>
          <Text style={base.smallPrint}>
            {!isInvoice || input.voided
              ? TERMS
              : `Make checks payable to ${LEGAL_NAME}. ${TERMS}`}
          </Text>
        </View>
      </Page>
      {input.proposal && (
        <ProposalPages
          proposal={input.proposal}
          number={input.number}
          job={input.job}
          totalCents={totals.totalCents}
        />
      )}
    </Document>
  );
}

export async function renderInvoicePdf(
  input: InvoicePdfInput,
): Promise<Uint8Array> {
  return renderWithFiller(
    (fillerRows, onLayout) => (
      <InvoiceDocument input={{ ...input, fillerRows }} onLayout={onLayout} />
    ),
    { fillerRows: input.fillerRows, suppress: input.suppressFillerRows },
  );
}

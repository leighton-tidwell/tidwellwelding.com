"use node";

import { Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { Infer } from "convex/values";
import { Fragment } from "react";
import { formatMoney } from "./invoiceMath";
import type { proposalValidator } from "./lib/proposals";
import { TERMS_BOXES, type Terms, termsOf } from "./lib/proposalTerms";
import { base, cell, GREY, RED, SHADE } from "./pdfLayout";
import { formatPercent, milestoneCents, scheduleProblem } from "./proposalMath";

const styles = StyleSheet.create({
  running: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 16,
    color: GREY,
    fontSize: 8,
  },
  runningJob: { flex: 1, maxLines: 1, textOverflow: "ellipsis" },
  heading: {
    fontSize: 14,
    fontFamily: "Helvetica-Bold",
    color: RED,
    marginTop: 4,
    marginBottom: 2,
  },
  draft: { fontFamily: "Helvetica-Bold", marginTop: 8 },
  cName: cell(),
  cShare: cell(56),
  cDue: cell(),
  cDays: cell(72),
  cAmount: cell(96, true),
  totalRow: { backgroundColor: SHADE },
  bold: { fontFamily: "Helvetica-Bold" },
  terms: { marginTop: 20 },
  termsHeading: { fontFamily: "Helvetica-Bold", marginTop: 10 },
  // The size too: a line height alone is of the renderer's own 18pt.
  termsText: { marginTop: 3, fontSize: 9, lineHeight: 1.35 },
  // As far under TERMS as a heading would be.
  ownTerms: { marginTop: 12 },
});

const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);

/** An empty box prints nothing, not even its heading. */
export const printedTerms = (
  terms: Terms,
): { heading?: string; text: string }[] =>
  (terms.own === undefined
    ? TERMS_BOXES.map(({ box, heading }) => ({ heading, text: terms[box] }))
    : [{ text: terms.own }]
  ).filter(({ text }) => text !== "");

/** How a proposal is paid, and its terms. They run on for as many pages as they
 * need, each with the proposal's number on it. */
export function ProposalPages({
  proposal,
  number,
  job,
  totalCents,
}: {
  proposal: Infer<typeof proposalValidator>;
  number: string;
  job?: { number: string; title: string };
  totalCents: number;
}) {
  const { milestones, splitBy } = proposal;
  const cents = milestoneCents(proposal, totalCents);
  const byPercent = splitBy === "percent";
  const printed = printedTerms(termsOf(proposal));
  return (
    <Page size="LETTER" style={base.page}>
      <View fixed>
        <View style={styles.running}>
          <Text style={styles.runningJob}>
            Proposal {number}
            {job && `, job ${job.number}, ${job.title}`}
          </Text>
          <Text
            render={({ pageNumber, totalPages }) =>
              `Page ${pageNumber} of ${totalPages}`
            }
          />
        </View>
        <View style={base.rule} />
      </View>

      <Text style={styles.heading}>PAYMENT SCHEDULE</Text>
      {scheduleProblem(proposal, totalCents) && (
        <Text style={styles.draft}>
          DRAFT: the payment schedule is not finished.
        </Text>
      )}
      {milestones.length > 0 && (
        <View style={base.table}>
          <View style={base.tHead} fixed>
            <View style={styles.cName}>
              <Text style={base.tHeadText}>MILESTONE</Text>
            </View>
            {byPercent && (
              <View style={styles.cShare}>
                <Text style={base.tHeadText}>SHARE</Text>
              </View>
            )}
            <View style={styles.cDue}>
              <Text style={base.tHeadText}>DUE</Text>
            </View>
            <View style={styles.cDays}>
              <Text style={base.tHeadText}>DAYS TO PAY</Text>
            </View>
            <View style={styles.cAmount}>
              <Text style={base.tHeadText}>AMOUNT</Text>
            </View>
          </View>
          {milestones.map((milestone, i) => (
            <View style={base.tRow} key={milestone.id} wrap={false}>
              <View style={styles.cName}>
                <Text style={base.cellText}>{milestone.name}</Text>
              </View>
              {byPercent && (
                <View style={styles.cShare}>
                  <Text style={base.cellCentre}>
                    {formatPercent(milestone.share)}
                  </Text>
                </View>
              )}
              <View style={styles.cDue}>
                <Text style={base.cellText}>{milestone.due}</Text>
              </View>
              <View style={styles.cDays}>
                <Text style={base.cellCentre}>{milestone.daysToPay}</Text>
              </View>
              <View style={styles.cAmount}>
                <Text style={base.cellCentre}>
                  {formatMoney(cents[i] ?? 0)}
                </Text>
              </View>
            </View>
          ))}
          <View style={[base.tRow, styles.totalRow]} wrap={false}>
            <View style={styles.cName}>
              <Text style={[base.cellText, styles.bold]}>TOTAL</Text>
            </View>
            {byPercent && (
              <View style={styles.cShare}>
                <Text style={[base.cellCentre, styles.bold]}>
                  {formatPercent(sum(milestones.map(({ share }) => share)))}
                </Text>
              </View>
            )}
            <View style={styles.cDue} />
            <View style={styles.cDays} />
            <View style={styles.cAmount}>
              <Text style={[base.cellCentre, styles.bold]}>
                {formatMoney(sum(cents))}
              </Text>
            </View>
          </View>
        </View>
      )}

      {printed.length > 0 && (
        <Text style={[styles.heading, styles.terms]} minPresenceAhead={60}>
          TERMS
        </Text>
      )}
      {printed.map(({ heading, text }) => (
        <Fragment key={heading ?? "own"}>
          {heading && (
            // Never the last thing on a page, with its text on the next.
            <Text style={styles.termsHeading} minPresenceAhead={30}>
              {heading}
            </Text>
          )}
          <Text
            style={
              heading ? styles.termsText : [styles.termsText, styles.ownTerms]
            }
          >
            {text}
          </Text>
        </Fragment>
      ))}
    </Page>
  );
}

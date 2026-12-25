import { ConvexError, v } from "convex/values";
import { printableNote } from "../noteLines";
import {
  MILESTONE_MAX,
  maxShare,
  type Schedule,
  sameSchedule,
  scheduleProblem,
} from "../proposalMath";
import type { QuoteStatus } from "./documentStatus";
import { type PricedFields, totalsFor } from "./financials";
import {
  type Terms,
  type TermsEdits,
  termsOf,
  termsProblem,
  termsToStore,
  termsValidator,
} from "./proposalTerms";

/** What makes a `shopQuotes` row a proposal, and the server's rules for it. */

export const proposalValidator = v.object({
  splitBy: v.union(v.literal("percent"), v.literal("amount")),
  milestones: v.array(
    v.object({
      id: v.string(),
      name: v.string(),
      /** Basis points when split by percent, else cents. */
      share: v.number(),
      due: v.string(),
      daysToPay: v.number(),
    }),
  ),
  /** Its own copy, made when it is started. None on one from before terms were
   * added: see termsOf. */
  terms: v.optional(termsValidator),
});

type Proposal = Schedule & { terms?: Terms };

/** What to call a row in a message. */
export const quoteNoun = (quote: {
  proposal?: unknown;
}): "quote" | "proposal" => (quote.proposal ? "proposal" : "quote");

const wholeUpTo = (value: number, max: number) =>
  Number.isSafeInteger(value) && value >= 0 && value <= max;

/** Whether the PDF can print it in its cell. The form takes out what it can't as
 * it is typed. */
const prints = (text: string) =>
  printableNote(text) === text && !text.includes("\n");

/** The proposal with the schedule that was sent, or a refusal. For drafts too:
 * it need not be finished, but every part of it has to be usable. */
export function scheduleToStore(
  stored: Proposal | undefined,
  sent: Schedule,
  was: Schedule | undefined,
): Proposal {
  if (!stored) throw new Error("Only a proposal has milestones");
  const next = {
    ...sent,
    // A page sends the milestones with whatever terms it was given. Terms are
    // saved box by box, by withTerms.
    terms: stored.terms,
    milestones: sent.milestones.map((milestone) => ({
      ...milestone,
      name: milestone.name.trim(),
      due: milestone.due.trim(),
    })),
  };
  const { milestones, splitBy } = next;
  if (milestones.length > MILESTONE_MAX.count) {
    throw new ConvexError(
      `A proposal can have up to ${MILESTONE_MAX.count} milestones.`,
    );
  }
  if (new Set(milestones.map(({ id }) => id)).size !== milestones.length) {
    throw new Error("Two milestones have the same id");
  }
  for (const [i, milestone] of milestones.entries()) {
    const { id, name, due, share, daysToPay } = milestone;
    if (id === "" || id.length > MILESTONE_MAX.id) {
      throw new Error("A milestone's id is empty or too long");
    }
    if (name.length > MILESTONE_MAX.name || due.length > MILESTONE_MAX.due) {
      throw new ConvexError(
        `Not saved. A milestone's name can be up to ${MILESTONE_MAX.name} characters, and when it is due up to ${MILESTONE_MAX.due}.`,
      );
    }
    if (!prints(name) || !prints(due)) {
      throw new ConvexError(
        `Not saved. In milestone ${i + 1}, “${prints(name) ? "When it is due" : "Name"}” has a character the PDF can't print. Type it again.`,
      );
    }
    if (!wholeUpTo(share, maxShare(splitBy))) {
      throw new Error("A milestone's share is out of range");
    }
    if (!wholeUpTo(daysToPay, MILESTONE_MAX.daysToPay)) {
      throw new Error("Days to pay must be a whole number from 0 to 365");
    }
  }
  // Whole, not row by row: two people's rows together may not add up.
  // A change that does not say what it was typed over is refused too.
  const seen = was !== undefined && sameSchedule(stored, was);
  if (!seen && !sameSchedule(stored, next)) {
    throw new ConvexError(
      "Not saved. Someone else has just changed the milestones. Check them, then save again.",
    );
  }
  return next;
}

/** The proposal with the terms boxes that were sent, or a refusal. */
export function withTerms(
  stored: Proposal | undefined,
  sent: TermsEdits,
  were: TermsEdits | undefined,
): Proposal {
  if (!stored) throw new Error("Only a proposal has terms");
  return { ...stored, terms: termsToStore(termsOf(stored), sent, were) };
}

/** Refuse a proposal that the customer has, or is about to get, unless its
 * milestones come to exactly its price and its terms are written. */
export function assertCanStandAs(
  status: QuoteStatus,
  quote: PricedFields & { proposal?: Proposal },
  refused: string,
): void {
  if (!quote.proposal || (status !== "sent" && status !== "accepted")) return;
  const problem =
    scheduleProblem(quote.proposal, totalsFor(quote).totalCents) ??
    termsProblem(termsOf(quote.proposal));
  if (problem) throw new ConvexError(`${refused} ${problem}`);
}

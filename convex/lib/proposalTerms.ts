import { ConvexError, type Infer, v } from "convex/values";
import { printableNote } from "../noteLines";
import { DEFAULT_DAYS_TO_PAY } from "../proposalMath";
import { assertSeen, keysOf, sameBox } from "./boxes";

/** The terms of a proposal. Shared by the server, the admin's forms and the
 * PDF, so all three name and limit the boxes alike. */

export const termsValidator = v.object({
  progress: v.string(),
  suspend: v.string(),
  changes: v.string(),
  acceptance: v.string(),
  exclusions: v.string(),
  other: v.string(),
  /** Set when the shop wrote its own terms. They print instead of the boxes. */
  own: v.optional(v.string()),
});

export type Terms = Infer<typeof termsValidator>;

/** The terms as a page sends them: only the boxes that changed. */
export const termsBoxes = {
  progress: v.optional(v.string()),
  suspend: v.optional(v.string()),
  changes: v.optional(v.string()),
  acceptance: v.optional(v.string()),
  exclusions: v.optional(v.string()),
  other: v.optional(v.string()),
  /** Null turns them off: a box that is not sent is left as it was. */
  own: v.optional(v.union(v.string(), v.null())),
};

const termsEdits = v.object(termsBoxes);
export type TermsEdits = Infer<typeof termsEdits>;

/** The boxes in the order they print, with the heading each prints under. */
export const TERMS_BOXES = [
  { box: "progress", heading: "Progress billing" },
  { box: "suspend", heading: "Late payment" },
  { box: "changes", heading: "Changes to the work" },
  { box: "acceptance", heading: "Acceptance" },
  { box: "exclusions", heading: "Not included" },
  { box: "other", heading: "Other terms" },
] as const;

/** The most characters one box, or the shop's own terms, may have. */
export const TERMS_MAX = { box: 1_000, own: 6_000 };

/** What a proposal says until the shop saves its own defaults. */
export const BUILT_IN_DEFAULTS: { terms: Terms; daysToPay: number } = {
  terms: {
    progress: "Work is billed by the payment schedule above.",
    suspend: "If a payment is late, work may stop until it is paid.",
    changes:
      "Work not listed in this proposal is priced and billed separately.",
    acceptance:
      "Accepting this proposal means you agree to its price, payment schedule and terms.",
    exclusions: "",
    other: "",
  },
  daysToPay: DEFAULT_DAYS_TO_PAY,
};

/** Its own copy. A proposal from before terms were added has none, and keeps
 * the built-in wording whatever the shop's defaults say now. */
export const termsOf = (proposal: { terms?: Terms }): Terms =>
  proposal.terms ?? BUILT_IN_DEFAULTS.terms;

/** Whether two sets of terms say the same. */
export const sameTerms = (a: Terms, b: Terms): boolean =>
  keysOf(termsBoxes).every((box) => a[box] === b[box]);

/** What History calls each box that is not the same in both. */
export const termsChanged = (a: Terms, b: Terms): string[] =>
  [...TERMS_BOXES, { box: "own", heading: "Own terms" } as const].flatMap(
    ({ box, heading }) => (a[box] === b[box] ? [] : [heading]),
  );

/** What is missing from the terms, or null. A draft may still have it. */
export const termsProblem = (terms: Terms): string | null =>
  terms.own?.trim() === ""
    ? "Write your own terms, or turn off “Write my own terms”."
    : null;

/** The terms with the boxes that were sent, or a refusal. */
export function termsToStore(
  stored: Terms,
  sent: TermsEdits,
  were: TermsEdits | undefined,
): Terms {
  const boxes = keysOf(termsBoxes);
  // Every page that has terms says what they were typed over.
  const unseen = boxes.some(
    (box) =>
      sent[box] !== undefined &&
      were?.[box] === undefined &&
      !sameBox(box, sent[box], stored[box]),
  );
  if (unseen) {
    throw new ConvexError(
      "Not saved. Reload this page, then change the terms again.",
    );
  }
  assertSeen(boxes, stored, sent, were);
  const next = { ...stored };
  for (const { box } of TERMS_BOXES) {
    const text = sent[box];
    if (text !== undefined) next[box] = usable(text, TERMS_MAX.box);
  }
  if (sent.own !== undefined) {
    next.own = sent.own === null ? undefined : usable(sent.own, TERMS_MAX.own);
  }
  return next;
}

function usable(sent: string, max: number): string {
  const text = sent.trim();
  if (text.length > max) {
    throw new ConvexError(
      `Not saved. That box can have up to ${max.toLocaleString("en-US")} characters.`,
    );
  }
  // The forms take these out as they are typed.
  if (printableNote(text) !== text) {
    throw new Error("Terms have a character the PDF can't print");
  }
  return text;
}

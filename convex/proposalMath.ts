import { formatMoney } from "./invoiceMath";

/**
 * How a proposal's price is split into milestones. Pure functions, no Convex
 * imports, so the browser and the server run the identical code. Every share is
 * of the total including tax.
 */

export type SplitBy = "percent" | "amount";

export type Milestone = {
  /** Tells it from the others while names and order change. */
  id: string;
  name: string;
  /** Basis points of the total when split by percent, else cents. */
  share: number;
  /** When it can be billed, in the shop's own words. */
  due: string;
  daysToPay: number;
};

export type Schedule = { splitBy: SplitBy; milestones: Milestone[] };

/** 100%, in basis points. */
export const WHOLE = 10_000;
/** The most one dollar share may be: $1 billion, as for the lines. */
const MAX_SHARE_CENTS = 100_000_000_000;

export const MILESTONE_MAX = {
  count: 20,
  id: 64,
  name: 80,
  due: 120,
  daysToPay: 365,
} as const;
export const DEFAULT_DAYS_TO_PAY = 7;

const sum = (numbers: number[]) => numbers.reduce((all, n) => all + n, 0);
const sharesOf = ({ milestones }: Schedule) => milestones.map((m) => m.share);

/** Half-up. A total is at most $2 billion with tax, so the product stays below
 * 2^53 and is exact. */
const part = (amount: number, share: number, of: number) =>
  Math.round((amount * share) / of);

/** Rounds every part, and has the last one take what rounding left over, so
 * they come to exactly `whole`. */
function partsOf(whole: number, shares: number[], of: number): number[] {
  const parts = shares.map((share) => part(whole, share, of));
  if (sum(shares) === of && parts.length > 0) {
    parts[parts.length - 1] = whole - sum(parts.slice(0, -1));
  }
  return parts;
}

/** What each milestone comes to. Until the percents add up to 100, each is
 * rounded by itself: the rest of the price is not yet the last one's. */
export function milestoneCents(
  schedule: Schedule,
  totalCents: number,
): number[] {
  return schedule.splitBy === "amount"
    ? sharesOf(schedule)
    : partsOf(totalCents, sharesOf(schedule), WHOLE);
}

/** The largest share that may be stored. */
export const maxShare = (splitBy: SplitBy) =>
  splitBy === "percent" ? WHOLE : MAX_SHARE_CENTS;

/** The same split counted the other way. Percents have two decimals, so dollars
 * turned into them can come to a few cents more or less than they were. */
export function switchSplit(
  schedule: Schedule,
  to: SplitBy,
  totalCents: number,
): Schedule {
  if (schedule.splitBy === to) return schedule;
  const cents = milestoneCents(schedule, totalCents);
  const shares =
    to === "amount"
      ? cents
      : totalCents > 0
        ? partsOf(WHOLE, cents, totalCents)
        : cents.map(() => 0);
  return {
    splitBy: to,
    milestones: schedule.milestones.map((milestone, i) => ({
      ...milestone,
      // Tiny parts can round to more than the whole, and leave the last below 0.
      share: Math.min(Math.max(shares[i] ?? 0, 0), maxShare(to)),
    })),
  };
}

/** 9550 to "95.5%". */
export const formatPercent = (basisPoints: number) => `${basisPoints / 100}%`;

/** What keeps the shares from coming to exactly the total, or null. */
export function sumProblem(
  schedule: Schedule,
  totalCents: number,
): string | null {
  const shares = sum(sharesOf(schedule));
  const byPercent = schedule.splitBy === "percent";
  const left = (byPercent ? WHOLE : totalCents) - shares;
  if (left === 0) return null;
  const fix = `${left > 0 ? "Add" : "Take off"} ${(byPercent ? formatPercent : formatMoney)(Math.abs(left))}.`;
  if (byPercent) {
    return `Milestones add up to ${formatPercent(shares)}. They must add up to 100%. ${fix}`;
  }
  return `Milestones come to ${formatMoney(shares)}. The proposal is ${formatMoney(totalCents)}. ${fix}`;
}

/** The first thing that keeps the proposal from going to the customer, in plain
 * words, or null. A draft may still have it. */
export function scheduleProblem(
  schedule: Schedule,
  totalCents: number,
): string | null {
  const { milestones } = schedule;
  if (totalCents <= 0) return "The proposal has no price yet. Add line items.";
  if (milestones.length === 0) return "Add at least one milestone.";
  const nameless = milestones.findIndex((m) => m.name.trim() === "");
  if (nameless >= 0) return `Milestone ${nameless + 1} needs a name.`;
  const undated = milestones.findIndex((m) => m.due.trim() === "");
  if (undated >= 0) return `Milestone ${undated + 1} needs when it is due.`;
  // Before the sum: the last one could get a cent that rounding left over.
  const shareless = milestones.findIndex((m) => m.share <= 0);
  if (shareless >= 0) return `Milestone ${shareless + 1} needs a share.`;
  const wrong = sumProblem(schedule, totalCents);
  if (wrong) return wrong;
  const free = milestoneCents(schedule, totalCents).findIndex((c) => c <= 0);
  return free < 0
    ? null
    : `Milestone ${free + 1} must come to more than $0.00.`;
}

/** Whether two schedules say the same. */
export function sameSchedule(a: Schedule, b: Schedule): boolean {
  return (
    a.splitBy === b.splitBy &&
    a.milestones.length === b.milestones.length &&
    a.milestones.every((one, i) => {
      const other = b.milestones[i];
      return (
        one.id === other?.id &&
        one.name === other.name &&
        one.share === other.share &&
        one.due === other.due &&
        one.daysToPay === other.daysToPay
      );
    })
  );
}

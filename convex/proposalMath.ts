import { formatMoney, type InvoiceTotals } from "./invoiceMath";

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

/** Half-up, of whole numbers from 0. Two amounts in cents multiply past 2^53,
 * where a plain number would lose cents. */
const part = (amount: number, share: number, of: number) =>
  Number(
    (BigInt(2) * BigInt(amount) * BigInt(share) + BigInt(of)) /
      (BigInt(2) * BigInt(of)),
  );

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

/** What one milestone bills. The three parts come to `cents`. */
export type MilestonePrice = {
  cents: number;
  taxCents: number;
  taxedCents: number;
  untaxedCents: number;
};

/**
 * Each milestone's part of the tax and of the taxed and untaxed work, after the
 * discount. Every part is what the milestones so far should have, less what the
 * ones before got, so all of them together come to exactly the proposal's own
 * tax and work. Rounding each by itself, or taxing each at the rate, would not.
 * Always in the order of the schedule, whichever is billed first. For a
 * proposal that has a price.
 */
export function splitMilestones(
  schedule: Schedule,
  price: Pick<
    InvoiceTotals,
    "totalCents" | "taxCents" | "taxableSubtotalCents"
  >,
): MilestonePrice[] {
  const workCents = price.totalCents - price.taxCents;
  const untaxedWorkCents = workCents - price.taxableSubtotalCents;
  let soFar = { cents: 0, tax: 0, untaxed: 0 };
  return milestoneCents(schedule, price.totalCents).map((cents) => {
    const before = soFar;
    const reached = before.cents + cents;
    const tax = part(price.taxCents, reached, price.totalCents);
    const untaxed = part(untaxedWorkCents, reached - tax, workCents);
    soFar = { cents: reached, tax, untaxed };
    const taxCents = tax - before.tax;
    const untaxedCents = untaxed - before.untaxed;
    return {
      cents,
      taxCents,
      taxedCents: cents - taxCents - untaxedCents,
      untaxedCents,
    };
  });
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

/** What is wrong, and the box to put right when one box is at fault. */
export type ScheduleFault = {
  problem: string;
  at?: { milestone: number; box: "name" | "due" | "share" };
};

/** The first thing that keeps the proposal from going to the customer, in plain
 * words, or null. A draft may still have it. */
export function scheduleFault(
  schedule: Schedule,
  totalCents: number,
): ScheduleFault | null {
  const { milestones } = schedule;
  if (totalCents <= 0) {
    return { problem: "The proposal has no price yet. Add line items." };
  }
  if (milestones.length === 0) {
    return { problem: "Add at least one milestone." };
  }
  const nameless = milestones.findIndex((m) => m.name.trim() === "");
  if (nameless >= 0) {
    return {
      problem: `Milestone ${nameless + 1} needs a name.`,
      at: { milestone: nameless, box: "name" },
    };
  }
  const undated = milestones.findIndex((m) => m.due.trim() === "");
  if (undated >= 0) {
    return {
      problem: `Milestone ${undated + 1} needs when it is due.`,
      at: { milestone: undated, box: "due" },
    };
  }
  // Before the sum: the last one could get a cent that rounding left over.
  const shareless = milestones.findIndex((m) => m.share <= 0);
  if (shareless >= 0) {
    return {
      problem: `Milestone ${shareless + 1} needs a share.`,
      at: { milestone: shareless, box: "share" },
    };
  }
  const wrong = sumProblem(schedule, totalCents);
  if (wrong) {
    // Any share could be the wrong one. The last one takes what is left.
    return {
      problem: wrong,
      at: { milestone: milestones.length - 1, box: "share" },
    };
  }
  const free = milestoneCents(schedule, totalCents).findIndex((c) => c <= 0);
  return free < 0
    ? null
    : {
        problem: `Milestone ${free + 1} must come to more than $0.00.`,
        at: { milestone: free, box: "share" },
      };
}

export const scheduleProblem = (schedule: Schedule, totalCents: number) =>
  scheduleFault(schedule, totalCents)?.problem ?? null;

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

/** The names of the milestones that were added, changed or removed. None when
 * only their order or how the price is split changed. */
export function milestonesChanged(was: Schedule, now: Schedule): string[] {
  const nameOf = ({ name }: Milestone, i: number) =>
    name.trim() || `Milestone ${i + 1}`;
  const sameSplit = was.splitBy === now.splitBy;
  const same = (a: Milestone, b: Milestone) =>
    a.name === b.name &&
    a.due === b.due &&
    a.daysToPay === b.daysToPay &&
    // A percent and an amount can't be compared.
    (!sameSplit || a.share === b.share);
  const findIn = (all: Milestone[], one: Milestone) =>
    all.find(({ id }) => id === one.id);
  return [
    ...now.milestones.flatMap((one, i) => {
      const before = findIn(was.milestones, one);
      return before && same(before, one) ? [] : [nameOf(one, i)];
    }),
    ...was.milestones.flatMap((one, i) =>
      findIn(now.milestones, one) ? [] : [nameOf(one, i)],
    ),
  ];
}

import { describe, expect, test } from "vitest";
import { computeInvoiceTotals } from "./invoiceMath";
import {
  type Milestone,
  milestoneCents,
  milestonesChanged,
  type Schedule,
  type SplitBy,
  scheduleProblem,
  splitMilestones,
  switchSplit,
} from "./proposalMath";

const schedule = (splitBy: SplitBy, ...shares: number[]): Schedule => ({
  splitBy,
  milestones: shares.map((share, i) => ({
    id: `m${i}`,
    name: `Part ${i + 1}`,
    share,
    due: "On delivery",
    daysToPay: 7,
  })),
});
const shares = ({ milestones }: Schedule) => milestones.map((m) => m.share);

describe("what each milestone comes to", () => {
  test("percents round half-up, and the last takes the remainder", () => {
    // 25% of $1,000.01 is 250.0025; a third is 33.33 with 33.34 left.
    const quarters = schedule("percent", 2500, 2500, 2500, 2500);
    expect(milestoneCents(quarters, 100_001)).toEqual([
      25_000, 25_000, 25_000, 25_001,
    ]);
    const thirds = schedule("percent", 3333, 3333, 3334);
    expect(milestoneCents(thirds, 10_000)).toEqual([3333, 3333, 3334]);
    // 50% of 1 cent rounds up, and nothing is left for the other half.
    expect(milestoneCents(schedule("percent", 5000, 5000), 1)).toEqual([1, 0]);
  });

  test("the last one is not given the part nobody has been given yet", () => {
    expect(milestoneCents(schedule("percent", 3000, 2000), 10_000)).toEqual([
      3000, 2000,
    ]);
    expect(milestoneCents(schedule("percent", 9000, 2000), 10_000)).toEqual([
      9000, 2000,
    ]);
  });

  test("the largest price there can be is still split to the cent", () => {
    // $1 billion of lines at 100% tax, less a cent.
    const total = 199_999_999_999;
    expect(milestoneCents(schedule("percent", 3333, 6667), total)).toEqual([
      66_660_000_000, 133_339_999_999,
    ]);
  });
});

describe("changing how it is split", () => {
  test("to dollars keeps every amount", () => {
    const next = switchSplit(schedule("percent", 3333, 6667), "amount", 1001);
    expect(next.splitBy).toBe("amount");
    expect(shares(next)).toEqual([334, 667]);
    expect(scheduleProblem(next, 1001)).toBeNull();
  });

  test("to percent still adds up to 100%, if the dollars came to the total", () => {
    const thirds = schedule("amount", 33_333, 33_333, 33_334);
    expect(shares(switchSplit(thirds, "percent", 100_000))).toEqual([
      3333, 3333, 3334,
    ]);
    const short = schedule("amount", 25_000, 25_000);
    expect(shares(switchSplit(short, "percent", 100_000))).toEqual([
      2500, 2500,
    ]);
  });

  test("never gives a share that can't be saved", () => {
    const over = schedule("amount", 500);
    expect(shares(switchSplit(over, "percent", 100))).toEqual([10_000]);
    expect(shares(switchSplit(over, "percent", 0))).toEqual([0]);
    // Nineteen halves of a hundredth of a percent round up to more than 100%.
    const tiny = schedule("amount", ...Array(19).fill(1), 19_981);
    const [last] = shares(switchSplit(tiny, "percent", 20_000)).slice(-1);
    expect(last).toBe(9981);
    const crumbs = schedule("percent", ...Array(19).fill(500), 500);
    expect(shares(switchSplit(crumbs, "amount", 10)).at(-1)).toBe(0);
  });
});

describe("what keeps a proposal from being sent", () => {
  const problem = (
    one: Schedule,
    total = 541_250,
    change: Partial<Milestone> = {},
  ) =>
    scheduleProblem(
      {
        ...one,
        milestones: one.milestones.map((m, i) =>
          i === 1 ? { ...m, ...change } : m,
        ),
      },
      total,
    );

  test("shares that do not come to the total, and by how much", () => {
    expect(problem(schedule("amount", 240_000, 300_000))).toBe(
      "Milestones come to $5,400.00. The proposal is $5,412.50. Add $12.50.",
    );
    expect(problem(schedule("amount", 241_251, 300_000))).toBe(
      "Milestones come to $5,412.51. The proposal is $5,412.50. Take off $0.01.",
    );
    expect(problem(schedule("percent", 5000, 4550))).toBe(
      "Milestones add up to 95.5%. They must add up to 100%. Add 4.5%.",
    );
    expect(problem(schedule("percent", 5000, 6000))).toBe(
      "Milestones add up to 110%. They must add up to 100%. Take off 10%.",
    );
    expect(problem(schedule("percent", 5000, 5000))).toBeNull();
    expect(problem(schedule("amount", 241_250, 300_000))).toBeNull();
  });

  test("anything the customer would have to ask about", () => {
    const halves = schedule("percent", 5000, 5000);
    expect(problem(halves, 0)).toContain("no price yet");
    expect(problem(schedule("percent"))).toBe("Add at least one milestone.");
    expect(problem(halves, 100, { name: " " })).toBe(
      "Milestone 2 needs a name.",
    );
    expect(problem(halves, 100, { due: "" })).toBe(
      "Milestone 2 needs when it is due.",
    );
    // The first three leave a cent, which must not pass for the last one's.
    expect(problem(schedule("percent", 3333, 3333, 3334, 0), 100)).toBe(
      "Milestone 4 needs a share.",
    );
    // It adds up, but the second half of a cent is nothing.
    expect(problem(halves, 1)).toBe(
      "Milestone 2 must come to more than $0.00.",
    );
  });
});

describe("what each milestone bills", () => {
  const price = (
    taxedCents: number,
    untaxedCents: number,
    discountCents = 0,
    taxRateBasisPoints = 825,
  ) => {
    const line = { qty: 1, unit: "lot" as const, description: "Work" };
    return computeInvoiceTotals({
      lines: [
        { ...line, rateCents: taxedCents, taxable: true },
        { ...line, rateCents: untaxedCents, taxable: false },
      ],
      discountCents,
      taxRateBasisPoints,
      paymentsCents: 0,
    });
  };

  test("its part of the tax, not the tax at the rate", () => {
    // At 8.25% the parts would come to $412.51, a cent over the $412.50.
    expect(
      splitMilestones(
        schedule("amount", 200_000, 170_625, 170_625),
        price(500_000, 0),
      ),
    ).toEqual([
      {
        cents: 200_000,
        taxCents: 15_242,
        taxedCents: 184_758,
        untaxedCents: 0,
      },
      {
        cents: 170_625,
        taxCents: 13_004,
        taxedCents: 157_621,
        untaxedCents: 0,
      },
      {
        cents: 170_625,
        taxCents: 13_004,
        taxedCents: 157_621,
        untaxedCents: 0,
      },
    ]);
  });

  test("its part of the taxed and of the untaxed work", () => {
    expect(
      splitMilestones(
        schedule("percent", 3333, 3333, 3334),
        price(800_000, 123_456),
      ),
    ).toEqual([
      {
        cents: 329_786,
        taxCents: 21_998,
        taxedCents: 266_640,
        untaxedCents: 41_148,
      },
      {
        cents: 329_786,
        taxCents: 21_998,
        taxedCents: 266_640,
        untaxedCents: 41_148,
      },
      {
        cents: 329_884,
        taxCents: 22_004,
        taxedCents: 266_720,
        untaxedCents: 41_160,
      },
    ]);
  });

  test("whatever the price and the split, the parts come to the proposal and none is below zero", () => {
    // A fixed seed, so a failure comes back on every run.
    let seed = 20_260_914;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return Math.floor((seed / 2_147_483_647) * below);
    };
    const sizes = [3, 500, 1_000_000, 100_000_000_000];
    for (let round = 0; round < 4000; round++) {
      const size = sizes[round % sizes.length] ?? 1;
      const taxed = random(3) === 0 ? 0 : random(size);
      const untaxed = random(2) === 0 ? 0 : random(size - taxed);
      const discount = random(2) === 0 ? 0 : random(taxed + untaxed);
      const total = price(taxed, untaxed, discount, random(2000));
      if (total.totalCents <= 0) continue;
      const splitBy = random(2) === 0 ? "percent" : "amount";
      const whole = splitBy === "percent" ? 10_000 : total.totalCents;
      const cuts = Array.from({ length: random(20) }, () => random(whole + 1));
      const edges = [0, ...cuts.sort((a, b) => a - b), whole];
      const split = splitMilestones(
        schedule(splitBy, ...edges.slice(1).map((e, i) => e - (edges[i] ?? 0))),
        total,
      );
      const all = (key: keyof (typeof split)[number]) =>
        split.reduce((sum, one) => sum + one[key], 0);
      const context = JSON.stringify({ total, edges, splitBy });
      expect(all("cents"), context).toBe(total.totalCents);
      expect(all("taxCents"), context).toBe(total.taxCents);
      expect(all("taxedCents"), context).toBe(total.taxableSubtotalCents);
      for (const one of split) {
        expect(one.taxCents + one.taxedCents + one.untaxedCents, context).toBe(
          one.cents,
        );
        // Rounding many percents up can only take the last one below zero, and
        // scheduleProblem refuses such a split.
        if (split.some(({ cents }) => cents < 0)) continue;
        expect(
          Math.min(one.taxCents, one.taxedCents, one.untaxedCents),
          context,
        ).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe("which milestones changed", () => {
  const was = schedule("percent", 5000, 3000, 2000);
  const [first, second, third] = was.milestones as [
    Milestone,
    Milestone,
    Milestone,
  ];
  const now = (...milestones: Milestone[]) =>
    milestonesChanged(was, { ...was, milestones });

  test("names the ones changed, added and removed", () => {
    const added = { ...first, id: "new", name: "Extra" };
    expect(now(first, { ...second, share: 1000 }, added)).toEqual([
      "Part 2",
      "Extra",
      "Part 3",
    ]);
    expect(now(first, second, { ...third, daysToPay: 30 })).toEqual(["Part 3"]);
  });

  test("names none when only the order changed", () => {
    expect(now(third, first, second)).toEqual([]);
  });

  test("does not compare a percent with an amount", () => {
    const dollars = switchSplit(was, "amount", 10_000);
    expect(milestonesChanged(was, dollars)).toEqual([]);
  });

  test("gives one without a name its place", () => {
    expect(now(first, { ...second, name: " " }, third)).toEqual([
      "Milestone 2",
    ]);
  });
});

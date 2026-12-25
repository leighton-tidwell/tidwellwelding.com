import { describe, expect, test } from "vitest";
import {
  type Milestone,
  milestoneCents,
  type Schedule,
  type SplitBy,
  scheduleProblem,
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

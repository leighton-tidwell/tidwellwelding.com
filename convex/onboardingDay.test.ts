import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import crons from "./crons";
import { BUILT_IN_DEFAULTS } from "./lib/proposalTerms";
import { ARGS_REFUSED } from "./lib/server";
import { ONBOARDING_DAY_KEY, saveToday } from "./onboardingDay";
import { LABOR_RATE_KEY } from "./settings";
import { argsOf, setup, type T } from "./testing.setup";

let t: T;
beforeEach(() => {
  // Before every time used below: inside a function the clock never goes back.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 6, 1) });
  t = setup();
});
afterEach(() => {
  vi.useRealTimers();
});

const runAt = async (time: string) => {
  vi.setSystemTime(new Date(time));
  await t.mutation(internal.onboardingDay.saveToday, {});
};
const rows = () => t.run((ctx) => ctx.db.query("shopSettings").collect());

test("a new day is written over the old one, in the same row", async () => {
  await runAt("2026-07-14T17:05:00Z");
  const [first, ...others] = await rows();
  expect(others).toEqual([]);
  expect(first).toMatchObject({
    key: ONBOARDING_DAY_KEY,
    onboardingDay: "2026-07-14",
    updatedAt: Date.parse("2026-07-14T17:05:00Z"),
  });
  await runAt("2026-07-15T17:05:00Z");
  expect(await rows()).toEqual([
    {
      ...first,
      onboardingDay: "2026-07-15",
      updatedAt: Date.parse("2026-07-15T17:05:00Z"),
    },
  ]);
});

test("later runs on the same day write nothing", async () => {
  await runAt("2026-07-14T05:05:00Z");
  const before = await rows();
  expect(before).toHaveLength(1);
  await runAt("2026-07-14T06:05:00Z");
  await runAt("2026-07-15T04:05:00Z");
  expect(await rows()).toEqual(before);
});

test.each([
  ["summer", "2026-07-15T04:59:59.999Z", "2026-07-14"],
  ["summer", "2026-07-15T05:00:00.000Z", "2026-07-15"],
  ["winter", "2027-01-01T05:59:59.999Z", "2026-12-31"],
  ["winter", "2027-01-01T06:00:00.000Z", "2027-01-01"],
])("in %s, %s is %s in Texas", async (_season, time, day) => {
  await runAt(time);
  expect((await rows()).map((row) => row.onboardingDay)).toEqual([day]);
});

test("the shop's other settings stay as they are", async () => {
  await t.run(async (ctx) => {
    const updatedAt = 1;
    await ctx.db.insert("shopSettings", {
      key: LABOR_RATE_KEY,
      numberValue: 123,
      updatedAt,
    });
    await ctx.db.insert("shopSettings", {
      key: "proposalDefaults",
      proposalDefaults: BUILT_IN_DEFAULTS,
      updatedAt,
    });
    await ctx.db.insert("shopSettings", {
      key: "onboardingLock",
      onboardingLock: true,
      updatedAt,
    });
  });
  const others = await rows();
  for (const day of ["2026-07-14", "2026-07-15"]) {
    await runAt(`${day}T17:05:00Z`);
    const added = expect.objectContaining({ onboardingDay: day });
    expect(await rows()).toEqual([...others, added]);
  }
});

test("it can't be called from outside, and takes no arguments", async () => {
  expect(saveToday).toHaveProperty("isInternal", true);
  expect(saveToday).not.toHaveProperty("isPublic");
  expect(JSON.parse(argsOf(saveToday as never))).toEqual({
    type: "object",
    value: {},
  });
  const sent = t.mutation(internal.onboardingDay.saveToday, {
    day: "2026-07-14",
  } as never);
  await expect(sent).rejects.toThrow(ARGS_REFUSED);
  expect(await rows()).toEqual([]);
});

test("it runs every hour, a few minutes past", () => {
  const name = getFunctionName(internal.onboardingDay.saveToday);
  const jobs = Object.values(crons.crons).filter((job) => job.name === name);
  expect(jobs).toEqual([
    { name, args: [{}], schedule: { type: "hourly", minuteUTC: 5 } },
  ]);
});

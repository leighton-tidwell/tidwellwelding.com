import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { LOCKED_MESSAGE } from "./lib/onboardingLock";
import type { StarterKey } from "./lib/starterTasks";
import {
  everyRow,
  type NewHire,
  newHire,
  readyVideo,
  setLock,
  setSwitches,
} from "./lock.setup";
import { person, setup, type T } from "./testing.setup";

/** The time clock while open onboarding tasks lock somebody. The clock itself is
 * tested in timeClock.test.ts. */

const HOUR = 3_600_000;
const MIN = 60_000;
// Tue 15 Dec 2026, 8:00 in Granbury.
const START = Date.parse("2026-12-15T14:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START - MIN);
});
afterEach(() => {
  vi.useRealTimers();
});
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

const NOT_IN = "You can clock in when your required tasks are done.";
const NO_BREAK =
  "You can't come back from a break until your required tasks are done. Clock out instead.";
const NO_RETURN =
  "You can go back to work when your required tasks are done. You can still clock out.";

/** A new hire with one task open. The lock is still off. */
async function hire(options: Parameters<typeof newHire>[1] = {}) {
  const t = setup();
  const me = await newHire(t, options);
  return { t, me, clock: clockOf(t, me.token) };
}

const clockOf = (t: T, token: string) => ({
  in: (jobId?: Id<"jobs">) =>
    t.mutation(api.timeClock.clockIn, { token, jobId }),
  to: (kind: "shop" | "break" | "job", jobId?: Id<"jobs">) =>
    t.mutation(api.timeClock.switchTo, { token, kind, jobId }),
  out: () => t.mutation(api.timeClock.clockOut, { token }),
  day: () => t.query(api.timeClock.myDay, { token }),
});

/** Expects exactly this refusal, and that nothing was written. */
async function refuses(t: T, call: () => Promise<unknown>, message: string) {
  const before = await everyRow(t);
  await expect(call()).rejects.toMatchObject({ data: message });
  expect(await everyRow(t)).toEqual(before);
}

type JobOptions = {
  status?: Doc<"jobs">["status"];
  on?: boolean;
  gone?: boolean;
};
/** A job that the person is on, unless said otherwise. */
const job = (
  t: T,
  { by, id }: NewHire,
  { status = "in_progress", on = true, gone = false }: JobOptions = {},
) =>
  t.run(async (ctx) => {
    const customerId = await ctx.db.insert("customers", {
      kind: "company",
      name: "Example Ranch",
      createdAt: 1,
      updatedAt: 1,
    });
    const jobId = await ctx.db.insert("jobs", {
      ...{ number: `J-${status}-${on}-${gone}`, customerId, status },
      ...{ title: "A made-up gate", createdAt: 1, updatedAt: 1 },
    });
    if (on) {
      const crew = { jobId, userId: id, assignedBy: by, from: 1 };
      await ctx.db.insert("jobAssignments", crew);
    }
    if (gone) await ctx.db.delete(jobId);
    return jobId;
  });

const entries = (t: T) => t.run((ctx) => ctx.db.query("timeEntries").collect());

describe("clocking in", () => {
  test.each<StarterKey>(["w9", "pay", "safety", "6A"])(
    "waits for the last required task (%s), also with a date still ahead, and then works at once",
    async (last) => {
      const other = last === "6A" ? "safety" : "6A";
      const { t, me, clock } = await hire({
        ...{ open: [last, other], dueOn: "2027-01-15" },
      });
      await me.account({ workType: "contractor" });
      await setSwitches(t, me.by, { signingOn: true, w9On: true });
      await setLock(t, true);
      await refuses(t, clock.in, NOT_IN);
      await me.finish(other);
      await refuses(t, clock.in, NOT_IN);
      await me.finish(last);
      await clock.in();
      expect(await entries(t)).toHaveLength(1);
    },
  );

  test("works through the due date for somebody who finished onboarding, and not the day after", async () => {
    const { t, me } = await hire({ dueOn: "2026-12-15" });
    await me.account({ workType: "contractor", onboardedAt: 1 });
    await setLock(t, true);
    vi.setSystemTime(Date.parse("2026-12-16T05:59:00Z"));
    const { token } = await signIn(t);
    const clock = clockOf(t, token);
    await clock.in();
    await clock.out();
    later(MIN);
    await refuses(t, clock.in, NOT_IN);
    await me.account({ workType: "employee" });
    await clock.in();
  });

  test("again after clocking out is asked again", async () => {
    const { t, clock } = await hire();
    await clock.in();
    await setLock(t, true);
    later(HOUR);
    await clock.out();
    await refuses(t, clock.in, NOT_IN);
  });

  test("while clocked in says so first, as without the lock", async () => {
    const { t, clock } = await hire();
    await clock.in();
    await setLock(t, true);
    await refuses(t, clock.in, "Already clocked in.");
    await clock.out();
    await refuses(t, clock.in, NOT_IN);
  });
});

/** Signs the new hire in again: a session lasts 12 hours. */
async function signIn(t: T, email = "employee@example.com") {
  const password = "a-long-enough-password";
  const result = await t.mutation(api.auth.login, { email, password });
  if (!result.ok || !result.token) throw new Error("No sign-in");
  return { token: result.token };
}

describe("a job", () => {
  const JOBS = [
    ["an open job", {}],
    ["a closed job", { status: "closed" }],
    ["a job they aren't on", { on: false }],
    ["a job that is gone", { gone: true }],
  ] as const;

  test.each(JOBS)(
    "gets the same refusal for %s, wherever they are on the clock",
    async (_, options) => {
      const { t, me, clock } = await hire();
      const jobId = await job(t, me, options);
      await setLock(t, true);
      await refuses(t, () => clock.in(jobId), LOCKED_MESSAGE);
      await refuses(t, () => clock.to("job", jobId), LOCKED_MESSAGE);

      await setLock(t, false);
      await clock.in();
      await setLock(t, true);
      await refuses(t, () => clock.in(jobId), LOCKED_MESSAGE);
      await refuses(t, () => clock.to("job", jobId), LOCKED_MESSAGE);
      await setLock(t, false);
      later(HOUR);
      await clock.to("break");
      await setLock(t, true);
      await refuses(t, () => clock.to("job", jobId), LOCKED_MESSAGE);
      await refuses(t, () => clock.to("job"), LOCKED_MESSAGE);

      // The same job is what runs.
      const running = (await entries(t)).find((row) => !row.endedAt);
      if (!running) throw new Error("Nothing runs");
      await t.run((ctx) => ctx.db.patch(running._id, { kind: "job", jobId }));
      await refuses(t, () => clock.to("job", jobId), LOCKED_MESSAGE);
      await clock.out();
    },
  );

  test("can be left for shop time but not for a break, and not gone back to", async () => {
    const { t, me, clock } = await hire();
    const jobId = await job(t, me);
    vi.setSystemTime(START);
    await clock.in(jobId);
    await setLock(t, true);
    await refuses(t, () => clock.to("job", jobId), LOCKED_MESSAGE);
    await refuses(t, () => clock.to("break"), NO_BREAK);
    later(HOUR);
    await clock.to("shop");
    await refuses(t, () => clock.to("job", jobId), LOCKED_MESSAGE);
    later(30 * MIN);
    await clock.out();
    expect(await entries(t)).toMatchObject([
      { kind: "job", jobId, startedAt: START, endedAt: START + HOUR },
      { kind: "shop", endedAt: START + HOUR + 30 * MIN },
    ]);
  });
});

describe("a break", () => {
  test("can't be started, and the paid time keeps running", async () => {
    const { t, clock } = await hire();
    await clock.in();
    await setLock(t, true);
    later(HOUR);
    await refuses(t, () => clock.to("break"), NO_BREAK);
    expect(await clock.day()).toMatchObject({
      open: { kind: "shop" },
      todayWorkedMinutes: 60,
    });
    // Pressing what already runs still does nothing.
    const before = await everyRow(t);
    await clock.to("shop");
    expect(await everyRow(t)).toEqual(before);
  });

  test("that was running can only end with clocking out", async () => {
    const { t, me, clock } = await hire();
    const jobId = await job(t, me);
    await clock.in(jobId);
    later(HOUR);
    await clock.to("break");
    expect((await clock.day()).resume?.kind).toBe("job");
    await setLock(t, true);
    expect((await clock.day()).resume).toEqual({ kind: "shop", job: null });
    await clock.to("break");
    await refuses(t, () => clock.to("shop"), NO_RETURN);
    later(30 * MIN);
    await clock.out();
    expect(await clock.day()).toMatchObject({
      ...{ open: null, todayWorkedMinutes: 60, todayBreakMinutes: 30 },
    });
  });

  test("goes back to the job once the last task is done", async () => {
    const { t, me, clock } = await hire();
    const jobId = await job(t, me);
    await clock.in(jobId);
    await clock.to("break");
    await setLock(t, true);
    await refuses(t, () => clock.to("job", jobId), LOCKED_MESSAGE);
    await me.finish("6A");
    expect((await clock.day()).resume?.job).not.toBeNull();
    await clock.to("job", jobId);
    expect((await clock.day()).open?.kind).toBe("job");
  });

  test("worked through is put right by HR after clocking out", async () => {
    const { t, me, clock } = await hire();
    const hr = await person(t, "hr");
    await t.run((ctx) => ctx.db.patch(hr.id, { workType: "employee" }));
    await clock.in();
    later(HOUR);
    await clock.to("break");
    await setLock(t, true);
    await refuses(t, () => clock.to("shop"), NO_RETURN);
    later(HOUR);
    await clock.out();

    const pause = (await entries(t)).find(({ kind }) => kind === "break");
    if (!pause?.endedAt) throw new Error("No break");
    const { _id: entryId, startedAt, endedAt } = pause;
    const reason = "Went back to work";
    await t.mutation(api.timeClock.editEntry, {
      ...{ token: hr.token, entryId, seen: { startedAt, endedAt }, reason },
      ...{ startedAt, endedAt: startedAt + 20 * MIN },
    });
    await t.mutation(api.timeClock.addEntry, {
      ...{ token: hr.token, userId: me.id, work: { kind: "shop" }, reason },
      ...{ startedAt: startedAt + 20 * MIN, endedAt },
    });
    expect(await clock.day()).toMatchObject({
      ...{ todayWorkedMinutes: 100, todayBreakMinutes: 20 },
    });
  });
});

describe("clocking out", () => {
  test.each([
    ["shop time", "shop"],
    ["a job", "job"],
    ["a break", "break"],
  ] as const)(
    "works from %s with the lock on, off again and after the last task, with the same minutes",
    async (_, kind) => {
      const after = [];
      for (const [on, done] of [
        [null, false],
        [true, false],
        [false, false],
        [true, true],
      ] as const) {
        vi.setSystemTime(START - MIN);
        const { t, me, clock } = await hire();
        const jobId = await job(t, me);
        vi.setSystemTime(START);
        await clock.in();
        later(HOUR);
        if (kind !== "shop") {
          await clock.to(kind, kind === "job" ? jobId : undefined);
        }
        await setLock(t, true);
        await refuses(t, () => clock.in(jobId), LOCKED_MESSAGE);
        if (done) await me.finish("6A");
        await setLock(t, on);
        later(25 * MIN);
        await clock.out();
        after.push(
          (await entries(t)).map(({ kind, startedAt, endedAt }) => [
            kind,
            startedAt,
            endedAt,
          ]),
        );
      }
      const end = START + HOUR + 25 * MIN;
      const expected =
        kind === "shop"
          ? [["shop", START, end]]
          : [
              ["shop", START, START + HOUR],
              [kind, START + HOUR, end],
            ];
      expect(after).toEqual([expected, expected, expected, expected]);
    },
  );

  test("works for a shift with nothing running, which can't go on", async () => {
    const { t, me, clock } = await hire();
    await t.run((ctx) =>
      ctx.db.insert("shifts", { userId: me.id, startedAt: START }),
    );
    await setLock(t, true);
    await refuses(t, () => clock.to("shop"), NO_RETURN);
    await refuses(t, () => clock.to("break"), NO_BREAK);
    await clock.out();
    await refuses(t, clock.out, "Not clocked in.");
  });

  test("works after a change of work type or role in the middle of a shift", async () => {
    for (const [first, then] of [
      [{ workType: "employee" }, { workType: "contractor" }],
      [{ role: "owner" }, { role: "manager" }],
    ] as const) {
      const { t, me, clock } = await hire();
      await me.account(first);
      await setLock(t, true);
      await clock.in();
      await me.account(then);
      await refuses(t, () => clock.to("break"), NO_BREAK);
      await clock.out();

      await me.account(first);
      await clock.in();
      await clock.to("break");
      await me.account(then);
      await refuses(t, () => clock.to("shop"), NO_RETURN);
      await clock.out();
    }
  });
});

describe("whom it is about", () => {
  test.each([
    ["employee", "contractor"],
    ["employee", undefined],
    ["manager", "contractor"],
    ["hr", undefined],
  ] as const)(
    "a new %s (%s) can't clock in, and can once they are on payroll, an owner or a developer",
    async (role, workType) => {
      const { t, me, clock } = await hire({ role });
      await me.account({ workType });
      await setLock(t, true);
      for (const change of [
        { workType: "employee" },
        { role: "owner" },
        { role: "developer" },
      ] as const) {
        await refuses(t, clock.in, NOT_IN);
        await me.account(change);
        await clock.in();
        await clock.to("break");
        await clock.to("shop");
        await clock.out();
        await me.account({ role, workType });
      }
      await refuses(t, clock.in, NOT_IN);
    },
  );

  test("nobody without the permission for the clock, or without a role, gets further than that", async () => {
    const { t, me, clock } = await hire();
    const shiftId = await clock.in();
    await setLock(t, true);
    await refuses(t, () => clock.to("break"), NO_BREAK);
    const { token } = me;
    const calls = [
      clock.in,
      () => clock.to("break"),
      clock.out,
      clock.day,
      () =>
        t.mutation(api.timeClock.addPunchLocation, {
          ...{ token, shiftId, punch: "in" },
          location: { ok: false, reason: "denied" },
        }),
    ];
    const refusals = async () => {
      const before = await everyRow(t);
      const all = [];
      for (const call of calls) {
        all.push(await call().catch((error: { data?: unknown }) => error.data));
      }
      expect(await everyRow(t)).toEqual(before);
      return new Set(all);
    };
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        ...{ userId: me.id, permission: "time.own", effect: "deny" },
        ...{ grantedBy: me.by, createdAt: 1, reason: "A made-up reason" },
      }),
    );
    expect(await refusals()).toEqual(
      new Set(["You do not have access to that."]),
    );
    await me.account({ role: undefined });
    const [only, ...others] = await refusals();
    expect(others).toEqual([]);
    expect(only).not.toBe(LOCKED_MESSAGE);
    expect(typeof only).toBe("string");
  });
});

test("a finished video lets its person clock in in the same session", async () => {
  const { t, me, clock } = await hire();
  await readyVideo(t, me.taskOf("6A"));
  await setLock(t, true);
  await refuses(t, clock.in, NOT_IN);
  const mine = { token: me.token, assignmentId: me.taskOf("6A") };
  await t.mutation(api.onboarding.start, mine);
  const { play } = await t.mutation(api.onboardingVideos.start, mine);
  for (let report = 1; report <= 6; report++) {
    later(10_000);
    await t.mutation(api.onboardingVideos.report, {
      ...{ ...mine, play, report, positionMs: report * 10_000 },
    });
  }
  await clock.in();
  expect(await entries(t)).toHaveLength(1);
});

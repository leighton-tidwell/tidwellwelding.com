import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { Role } from "./lib/permissions";
import { nextWeekStart, shopWeekStart } from "./lib/timesheet";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
]);

const PASSWORD = "correct horse battery staple";
const HOUR = 3_600_000;
const MIN = 60_000;
// Mon 14 Dec 2026, 00:00 CST.
const WEEK = Date.parse("2026-12-14T06:00:00Z");

function setup() {
  const t = convexTest(schema, modules);
  rateLimiterComponent.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(WEEK + 7 * HOUR);
});
afterEach(() => vi.useRealTimers());

const at = (ms: number) => vi.setSystemTime(ms);

type Person = { id: Id<"adminUsers">; email: string; token: string };

/**
 * Sessions last 12 hours, and these tests walk the clock across days, so a
 * person signs in again (as they would at the shop) before acting later on.
 */
async function signInAgain(t: T, who: Person): Promise<void> {
  const res = await t.mutation(api.auth.login, {
    email: who.email,
    password: PASSWORD,
  });
  if (!res.ok || !res.token) throw new Error(`login failed: ${res.error}`);
  who.token = res.token;
}

async function person(
  t: T,
  role: Role,
  opts: { email?: string; supervisorId?: Id<"adminUsers"> } = {},
): Promise<Person> {
  const email = opts.email ?? `${role}@example.com`;
  const id = await t.mutation(internal.auth.createAdminUser, {
    email,
    role,
    name: `${role} person`,
    supervisorId: opts.supervisorId,
  });
  const link = await t.mutation(internal.auth.issueSetupToken, { userId: id });
  await t.mutation(api.auth.setPassword, { token: link, password: PASSWORD });
  const res = await t.mutation(api.auth.login, { email, password: PASSWORD });
  if (!res.ok || !res.token) throw new Error(`login failed: ${res.error}`);
  return { id, email, token: res.token };
}

/** The one entry a test expects, failing loudly if it is missing. */
function first<X>(xs: readonly X[]): X {
  const x = xs[0];
  if (x === undefined) throw new Error("expected at least one item");
  return x;
}

/** An entry the way an edit form that was just opened has it. */
async function shown(t: T, entryId: Id<"timeEntries">) {
  const entry = await t.run((ctx) => ctx.db.get(entryId));
  if (!entry) throw new Error("no such entry");
  const { startedAt, endedAt, jobId } = entry;
  return { entryId, seen: { startedAt, endedAt, jobId } };
}

async function refused(p: Promise<unknown>, snippet = "access") {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "expected the call to be refused").toBeInstanceOf(ConvexError);
  expect(String((err as ConvexError<string>).data)).toContain(snippet);
}

/** A manager, two people reporting to them, someone outside the team, HR and the owner. */
async function crew(t: T) {
  const manager = await person(t, "manager");
  const eli = await person(t, "employee", {
    email: "eli@example.com",
    supervisorId: manager.id,
  });
  const ana = await person(t, "employee", {
    email: "ana@example.com",
    supervisorId: manager.id,
  });
  const outsider = await person(t, "employee", { email: "out@example.com" });
  const hr = await person(t, "hr");
  const owner = await person(t, "owner");
  return { manager, eli, ana, outsider, hr, owner };
}

describe("punching the clock", () => {
  test("clock in, take a break, back to work, clock out", async () => {
    const t = setup();
    const { token } = await person(t, "employee");

    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token });
    at(WEEK + 11 * HOUR);
    await t.mutation(api.timeClock.switchTo, { token, kind: "break" });
    at(WEEK + 11 * HOUR + 30 * MIN);
    await t.mutation(api.timeClock.switchTo, { token, kind: "shop" });
    at(WEEK + 15 * HOUR + 30 * MIN);
    await t.mutation(api.timeClock.clockOut, { token });

    const day = await t.query(api.timeClock.myDay, { token });
    expect(day.open).toBeNull();
    expect(day.todayWorkedMinutes).toBe(480);
    expect(day.todayBreakMinutes).toBe(30);
  });

  test("while clocked in, myDay shows what is running and counts up to now", async () => {
    const t = setup();
    const { token } = await person(t, "employee");
    await t.mutation(api.timeClock.clockIn, { token });
    at(WEEK + 9 * HOUR);
    const day = await t.query(api.timeClock.myDay, { token });
    expect(day.open?.kind).toBe("shop");
    expect(day.todayWorkedMinutes).toBe(120);
  });

  test("one open shift per person", async () => {
    const t = setup();
    const { token } = await person(t, "employee");
    await t.mutation(api.timeClock.clockIn, { token });
    await refused(
      t.mutation(api.timeClock.clockIn, { token }),
      "Already clocked in",
    );
  });

  test("switching or clocking out needs an open shift", async () => {
    const t = setup();
    const { token } = await person(t, "employee");
    await refused(
      t.mutation(api.timeClock.switchTo, { token, kind: "break" }),
      "Not clocked in",
    );
    await refused(
      t.mutation(api.timeClock.clockOut, { token }),
      "Not clocked in",
    );
  });

  test("a deactivated account cannot punch", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    await t.run((ctx) => ctx.db.patch(id, { status: "deactivated" }));
    await refused(
      t.mutation(api.timeClock.clockIn, { token }),
      "Not signed in",
    );
  });

  test("a deny override on time.own blocks the clock", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    const owner = await person(t, "owner");
    const shiftId = await t.mutation(api.timeClock.clockIn, { token });
    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: id,
      permission: "time.own",
      effect: "deny",
      reason: "test",
    });
    await refused(t.mutation(api.timeClock.clockIn, { token }));
    for (const kind of ["shop", "break"] as const) {
      await refused(t.mutation(api.timeClock.switchTo, { token, kind }));
    }
    await refused(t.mutation(api.timeClock.clockOut, { token }));
    await refused(t.query(api.timeClock.myDay, { token }));
    await refused(
      t.mutation(api.timeClock.addPunchLocation, {
        token,
        shiftId,
        punch: "in",
        location: { ok: false, reason: "Made up" },
      }),
    );
  });
});

describe("who sees whose time", () => {
  test("an employee sees only their own week", async () => {
    const t = setup();
    const { eli, ana } = await crew(t);
    await t.query(api.timeClock.week, {
      token: eli.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    await refused(
      t.query(api.timeClock.week, {
        token: eli.token,
        userId: ana.id,
        weekStart: WEEK,
      }),
    );
  });

  test("a manager sees their reports and nobody else", async () => {
    const t = setup();
    const { manager, eli, ana, outsider } = await crew(t);
    const team = await t.query(api.timeClock.team, {
      token: manager.token,
      weekStart: WEEK,
    });
    expect(team.map((r) => r.userId).sort()).toEqual([ana.id, eli.id].sort());
    await refused(
      t.query(api.timeClock.week, {
        token: manager.token,
        userId: outsider.id,
        weekStart: WEEK,
      }),
    );
  });

  test("HR and the owner see everyone", async () => {
    const t = setup();
    const c = await crew(t);
    for (const who of [c.hr, c.owner]) {
      const team = await t.query(api.timeClock.team, {
        token: who.token,
        weekStart: WEEK,
      });
      expect(team.map((r) => r.userId)).toEqual(
        expect.arrayContaining([c.eli.id, c.ana.id, c.outsider.id]),
      );
    }
  });

  test("an employee cannot list a team", async () => {
    const t = setup();
    const { eli } = await crew(t);
    await refused(
      t.query(api.timeClock.team, { token: eli.token, weekStart: WEEK }),
    );
  });

  test("a shift open past 12 hours is flagged for the manager", async () => {
    const t = setup();
    const { manager, eli } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 7 * HOUR + 12 * HOUR + MIN);
    await signInAgain(t, manager);
    await signInAgain(t, eli);
    const team = await t.query(api.timeClock.team, {
      token: manager.token,
      weekStart: WEEK,
    });
    expect(team.find((r) => r.userId === eli.id)?.longOpenShift).toBe(true);
    // Flagged, never closed behind anyone's back.
    const day = await t.query(api.timeClock.myDay, { token: eli.token });
    expect(day.open).not.toBeNull();
  });
});

describe("approving a week", () => {
  async function workedWeek(t: T, token: string) {
    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token });
    at(WEEK + 15 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token });
  }

  test("the manager approves a report's week, which locks it", async () => {
    const t = setup();
    const { manager, eli, hr } = await crew(t);
    await workedWeek(t, eli.token);
    at(nextWeekStart(WEEK) + HOUR);
    for (const who of [manager, eli, hr]) await signInAgain(t, who);
    await t.mutation(api.timeClock.approveWeek, {
      token: manager.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    const week = await t.query(api.timeClock.week, {
      token: eli.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(week.approval?.status).toBe("approved");
    // Locked: even HR has to reopen before editing.
    await refused(
      t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...(await shown(t, first(week.entries)._id)),
        startedAt: WEEK + 8 * HOUR,
        endedAt: WEEK + 15 * HOUR,
        reason: "came in late",
      }),
      "approved",
    );
  });

  test("a stretch longer than 24 hours has to be corrected before the week is approved", async () => {
    const t = setup();
    const { manager, eli, hr } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    // Forgot to clock out on Monday, and did it on Wednesday.
    at(WEEK + 55 * HOUR);
    await signInAgain(t, eli);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    at(nextWeekStart(WEEK) + HOUR);
    for (const who of [manager, hr]) await signInAgain(t, who);
    const approve = () =>
      t.mutation(api.timeClock.approveWeek, {
        token: manager.token,
        userId: eli.id,
        weekStart: WEEK,
      });
    await refused(approve(), "longer than 24 hours");

    const sheet = () =>
      t.query(api.timeClock.week, {
        token: hr.token,
        userId: eli.id,
        weekStart: WEEK,
      });
    await t.mutation(api.timeClock.editEntry, {
      token: hr.token,
      ...(await shown(t, first((await sheet()).entries)._id)),
      startedAt: WEEK + 7 * HOUR,
      endedAt: WEEK + 15 * HOUR,
      reason: "Forgot to clock out on Monday",
    });
    await approve();
    expect((await sheet()).approval?.status).toBe("approved");
  });

  test("nobody approves their own week, and a manager cannot approve outside the team", async () => {
    const t = setup();
    const { manager, outsider } = await crew(t);
    await refused(
      t.mutation(api.timeClock.approveWeek, {
        token: manager.token,
        userId: manager.id,
        weekStart: WEEK,
      }),
      "own",
    );
    await refused(
      t.mutation(api.timeClock.approveWeek, {
        token: manager.token,
        userId: outsider.id,
        weekStart: WEEK,
      }),
    );
  });

  test("an employee cannot approve", async () => {
    const t = setup();
    const { eli, ana } = await crew(t);
    await refused(
      t.mutation(api.timeClock.approveWeek, {
        token: eli.token,
        userId: ana.id,
        weekStart: WEEK,
      }),
    );
  });

  test("HR reopens an approved week with a reason; a manager cannot", async () => {
    const t = setup();
    const { manager, eli, hr } = await crew(t);
    await workedWeek(t, eli.token);
    at(nextWeekStart(WEEK) + HOUR);
    for (const who of [manager, hr]) await signInAgain(t, who);
    await t.mutation(api.timeClock.approveWeek, {
      token: manager.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    await refused(
      t.mutation(api.timeClock.reopenWeek, {
        token: manager.token,
        userId: eli.id,
        weekStart: WEEK,
        reason: "fix",
      }),
    );
    await t.mutation(api.timeClock.reopenWeek, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
      reason: "Eli forgot to clock out Friday",
    });
    const week = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(week.approval?.status).toBe("reopened");
  });
});

describe("editing time", () => {
  test("a correction that changes nothing is refused and leaves no trail", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const sheet = async () =>
      await t.query(api.timeClock.week, {
        token: hr.token,
        userId: eli.id,
        weekStart: WEEK,
      });
    const entry = first((await sheet()).entries);
    await refused(
      t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...(await shown(t, entry._id)),
        startedAt: entry.startedAt,
        endedAt: entry.endedAt as number,
        work: { kind: "shop" },
        reason: "Checked with Eli",
      }),
      "Nothing is different yet",
    );
    expect((await sheet()).edits).toEqual([]);
  });

  test("HR edits an entry with a reason, recording before and after", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 15 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const before = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    const entryId = first(before.entries)._id;

    at(WEEK + 17 * HOUR);
    await t.mutation(api.timeClock.editEntry, {
      token: hr.token,
      ...(await shown(t, entryId)),
      startedAt: WEEK + 7 * HOUR,
      endedAt: WEEK + 16 * HOUR,
      reason: "Stayed to unload the truck",
    });

    const after = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(after.totals.workedMinutes).toBe(540);
    expect(after.edits).toHaveLength(1);
    expect(first(after.edits)).toMatchObject({
      entryId,
      reason: "Stayed to unload the truck",
      before: {
        startedAt: first(before.entries).startedAt,
        endedAt: first(before.entries).endedAt,
      },
      after: { startedAt: WEEK + 7 * HOUR, endedAt: WEEK + 16 * HOUR },
    });
  });

  test("an edit without a reason is refused", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const week = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    await refused(
      t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...(await shown(t, first(week.entries)._id)),
        startedAt: WEEK + 7 * HOUR,
        endedAt: WEEK + 10 * HOUR,
        reason: "   ",
      }),
      "reason",
    );
  });

  test("an edit that ends before it starts is refused", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const week = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    await refused(
      t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...(await shown(t, first(week.entries)._id)),
        startedAt: WEEK + 10 * HOUR,
        endedAt: WEEK + 9 * HOUR,
        reason: "typo",
      }),
      "end after",
    );
  });

  test("managers and employees cannot edit time", async () => {
    const t = setup();
    const { manager, eli } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const week = await t.query(api.timeClock.week, {
      token: eli.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    for (const who of [manager, eli]) {
      await refused(
        t.mutation(api.timeClock.editEntry, {
          token: who.token,
          ...(await shown(t, first(week.entries)._id)),
          startedAt: WEEK + 6 * HOUR,
          endedAt: WEEK + 9 * HOUR,
          reason: "padding",
        }),
      );
    }
  });
});

describe("more than 24 hours of work in one shift", () => {
  /** Eli works 16 hours, takes a break, and works on without clocking out. */
  async function longShift(t: T) {
    const { eli, hr } = await crew(t);
    const { token } = eli;
    await t.mutation(api.timeClock.clockIn, { token });
    at(WEEK + 17 * HOUR);
    await signInAgain(t, eli);
    await t.mutation(api.timeClock.switchTo, {
      token: eli.token,
      kind: "break",
    });
    at(WEEK + 17 * HOUR + 30 * MIN);
    await t.mutation(api.timeClock.switchTo, {
      token: eli.token,
      kind: "shop",
    });
    const close = (hours: number) =>
      t.mutation(api.timeClock.closeShift, {
        token: hr.token,
        userId: eli.id,
        endedAt: WEEK + 17 * HOUR + 30 * MIN + hours * HOUR,
        reason: "Forgot to clock out",
      });
    at(WEEK + 2 * 24 * HOUR);
    await signInAgain(t, hr);
    return { eli, hr, close };
  }

  test("a forgotten shift can't be closed with that much work in it", async () => {
    const t = setup();
    const { close } = await longShift(t);
    await refused(close(15), "more than 24 hours of work");
    // The break doesn't count: this shift is 24.5 hours long.
    await close(14);
  });

  test("a correction can't stretch it that far, but can bring it down", async () => {
    const t = setup();
    const { eli, hr, close } = await longShift(t);
    await close(13);
    const last = async () => {
      const entry = await t.run((ctx) =>
        ctx.db.query("timeEntries").order("desc").first(),
      );
      if (!entry) throw new Error("Eli has no entry.");
      return entry;
    };
    const endAt = async (hours: number) => {
      const entry = await last();
      return t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...(await shown(t, entry._id)),
        startedAt: entry.startedAt,
        endedAt: entry.startedAt + hours * HOUR,
        reason: "Read the time wrong",
      });
    };
    await refused(endAt(15), "more than 24 hours of work");
    const { _id, startedAt } = await last();
    await t.run((ctx) => ctx.db.patch(_id, { endedAt: startedAt + 20 * HOUR }));
    await endAt(16);

    at(nextWeekStart(WEEK) + HOUR);
    await signInAgain(t, hr);
    const approve = () =>
      t.mutation(api.timeClock.approveWeek, {
        token: hr.token,
        userId: eli.id,
        weekStart: WEEK,
      });
    await refused(approve(), "more than 24 hours of work");
    await endAt(5);
    await approve();
  });
});

test("a break HR removed can be put back, but only inside a shift", async () => {
  const t = setup();
  const { eli, hr } = await crew(t);
  const { token } = eli;
  const shiftId = await t.mutation(api.timeClock.clockIn, { token });
  at(WEEK + 11 * HOUR);
  await t.mutation(api.timeClock.switchTo, { token, kind: "break" });
  at(WEEK + 12 * HOUR);
  await t.mutation(api.timeClock.switchTo, { token, kind: "shop" });
  at(WEEK + 15 * HOUR);
  await t.mutation(api.timeClock.clockOut, { token });
  at(WEEK + 16 * HOUR);
  const lunch = await t.run((ctx) =>
    ctx.db
      .query("timeEntries")
      .filter((q) => q.eq(q.field("kind"), "break"))
      .first(),
  );
  if (!lunch?.endedAt) throw new Error("Eli took no break.");
  await t.mutation(api.timeClock.removeEntry, {
    token: hr.token,
    ...(await shown(t, lunch._id)),
    reason: "Wrong person",
  });
  const putBack = (startedAt: number, endedAt: number) =>
    t.mutation(api.timeClock.addEntry, {
      token: hr.token,
      userId: eli.id,
      startedAt,
      endedAt,
      work: { kind: "break" },
      reason: "It was a break after all",
    });
  await refused(
    putBack(WEEK + 15 * HOUR, WEEK + 15.5 * HOUR),
    "inside a shift",
  );
  const entryId = await putBack(lunch.startedAt, lunch.endedAt);
  expect(await t.run((ctx) => ctx.db.get(entryId))).toMatchObject({
    shiftId,
    kind: "break",
  });
});

describe("pay rates and payroll", () => {
  test("a rate can't change the pay for an approved week, and a correction wins", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    const rate = (centsPerHour: number) =>
      t.mutation(api.timeClock.setPayRate, {
        token: hr.token,
        userId: eli.id,
        centsPerHour,
        effectiveFrom: WEEK,
      });
    const paid = async () => {
      const csv = await t.query(api.timeClock.payrollCsv, {
        token: hr.token,
        weekStart: WEEK,
      });
      return csv.split("\r\n").at(-1)?.split(",").at(5);
    };
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    await rate(2000);
    await rate(2500);
    expect(await paid()).toBe("25.00");

    at(nextWeekStart(WEEK) + HOUR);
    await signInAgain(t, hr);
    const week = { token: hr.token, userId: eli.id, weekStart: WEEK };
    await t.mutation(api.timeClock.approveWeek, week);
    await refused(rate(3000), "already approved");
    expect(await paid()).toBe("25.00");
    await t.mutation(api.timeClock.reopenWeek, {
      ...week,
      token: hr.token,
      reason: "Wrong rate",
    });
    await rate(3000);
    expect(await paid()).toBe("30.00");
  });

  test("payroll names someone without a name the way the screens do", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    await t.run((ctx) => ctx.db.patch(eli.id, { name: undefined }));
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    const csv = await t.query(api.timeClock.payrollCsv, {
      token: hr.token,
      weekStart: WEEK,
    });
    expect(csv).toContain("2026-12-14,Unnamed employee,eli@example.com,");
  });

  test("HR sets rate history; the CSV pays overtime at time and a half", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    await t.mutation(api.timeClock.setPayRate, {
      token: hr.token,
      userId: eli.id,
      centsPerHour: 2000,
      effectiveFrom: WEEK - 30 * 24 * HOUR,
    });
    for (const d of [0, 1, 2, 3, 4]) {
      at(WEEK + d * 24 * HOUR + 8 * HOUR);
      await signInAgain(t, eli);
      await t.mutation(api.timeClock.clockIn, { token: eli.token });
      at(WEEK + d * 24 * HOUR + 17 * HOUR);
      await t.mutation(api.timeClock.clockOut, { token: eli.token });
    }
    await signInAgain(t, hr);
    const csv = await t.query(api.timeClock.payrollCsv, {
      token: hr.token,
      weekStart: WEEK + 3 * 24 * HOUR,
    });
    const row = csv.split("\r\n").find((l) => l.includes("eli@example.com"));
    expect(row).toBe(
      "2026-12-14,employee person,eli@example.com,40.00,5.00,20.00,800.00,150.00,950.00,no",
    );
  });

  test("payroll says which weeks were approved, and a reopened week is not", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    at(WEEK + 8 * 24 * HOUR);
    await signInAgain(t, hr);
    const approved = async () => {
      const csv = await t.query(api.timeClock.payrollCsv, {
        token: hr.token,
        weekStart: WEEK,
      });
      return csv.split("\r\n").at(-1)?.split(",").at(-1);
    };
    const theWeek = { token: hr.token, userId: eli.id, weekStart: WEEK };
    expect(await approved()).toBe("no");
    await t.mutation(api.timeClock.approveWeek, theWeek);
    expect(await approved()).toBe("yes");
    await t.mutation(api.timeClock.reopenWeek, {
      ...theWeek,
      reason: "Friday was missing",
    });
    expect(await approved()).toBe("no");
  });

  test("managers and employees never see wages", async () => {
    const t = setup();
    const { manager, eli } = await crew(t);
    for (const who of [manager, eli]) {
      await refused(
        t.query(api.timeClock.payrollCsv, {
          token: who.token,
          weekStart: WEEK,
        }),
      );
      await refused(
        t.query(api.timeClock.payRates, { token: who.token, userId: eli.id }),
      );
      await refused(
        t.mutation(api.timeClock.setPayRate, {
          token: who.token,
          userId: eli.id,
          centsPerHour: 9999,
          effectiveFrom: WEEK,
        }),
      );
    }
  });

  test("a rate must be a whole number of cents, up to $1,000 an hour", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    for (const centsPerHour of [0, -100, 12.5, 100_001]) {
      await refused(
        t.mutation(api.timeClock.setPayRate, {
          token: hr.token,
          userId: eli.id,
          centsPerHour,
          effectiveFrom: WEEK,
        }),
        "rate",
      );
    }
  });

  test("weekStart is normalised to the shop's Monday", async () => {
    expect(shopWeekStart(WEEK + 3 * 24 * HOUR)).toBe(WEEK);
  });
});

describe("recordShift (internal, for the seed)", () => {
  test("records back-to-back entries and keeps the shift spanning them", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    await t.mutation(internal.timeClock.recordShift, {
      userId: id,
      entries: [
        { kind: "shop", startedAt: WEEK + HOUR, endedAt: WEEK + 3 * HOUR },
        { kind: "break", startedAt: WEEK + 3 * HOUR, endedAt: WEEK + 4 * HOUR },
        { kind: "shop", startedAt: WEEK + 4 * HOUR, endedAt: WEEK + 6 * HOUR },
      ],
    });
    const week = await t.query(api.timeClock.week, {
      token,
      userId: id,
      weekStart: WEEK,
    });
    expect(week.totals.workedMinutes).toBe(240);
    expect(week.totals.breakMinutes).toBe(60);
  });

  test("refuses gaps, overlaps with existing time, and a second open shift", async () => {
    const t = setup();
    const { id } = await person(t, "employee");
    await refused(
      t.mutation(internal.timeClock.recordShift, {
        userId: id,
        entries: [
          { kind: "shop", startedAt: WEEK, endedAt: WEEK + HOUR },
          {
            kind: "shop",
            startedAt: WEEK + 2 * HOUR,
            endedAt: WEEK + 3 * HOUR,
          },
        ],
      }),
      "back to back",
    );
    await t.mutation(internal.timeClock.recordShift, {
      userId: id,
      entries: [{ kind: "shop", startedAt: WEEK, endedAt: WEEK + 2 * HOUR }],
    });
    await refused(
      t.mutation(internal.timeClock.recordShift, {
        userId: id,
        entries: [
          { kind: "shop", startedAt: WEEK + HOUR, endedAt: WEEK + 3 * HOUR },
        ],
      }),
      "overlap",
    );
    await t.mutation(internal.timeClock.recordShift, {
      userId: id,
      entries: [{ kind: "shop", startedAt: WEEK + 5 * HOUR }],
    });
    await refused(
      t.mutation(internal.timeClock.recordShift, {
        userId: id,
        entries: [{ kind: "shop", startedAt: WEEK + 6 * HOUR }],
      }),
      "Already clocked in",
    );
  });
});

describe("location at clock in and out", () => {
  const shop = { lat: 32.4357, lng: -97.7942, accuracyM: 12 };

  test("the device's position is saved on the shift at both ends", async () => {
    const t = setup();
    const { manager, eli } = await crew(t);
    await t.mutation(api.timeClock.clockIn, {
      token: eli.token,
      location: { ...shop, ok: true },
    });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, {
      token: eli.token,
      location: { ok: false, reason: "Location permission denied" },
    });
    const week = await t.query(api.timeClock.week, {
      token: manager.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(first(week.shifts)).toMatchObject({
      clockInLocation: {
        ok: true,
        lat: shop.lat,
        lng: shop.lng,
        accuracyM: 12,
      },
      clockOutLocation: { ok: false, reason: "Location permission denied" },
    });
  });

  test("a punch with no location still goes through and says so", async () => {
    const t = setup();
    const { eli } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    const week = await t.query(api.timeClock.week, {
      token: eli.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(first(week.shifts).clockInLocation).toMatchObject({
      ok: false,
      reason: "No location sent",
    });
  });

  test("a location that arrives after the punch is added to it", async () => {
    const t = setup();
    const { eli } = await crew(t);
    const { token } = eli;
    const shiftId = await t.mutation(api.timeClock.clockIn, { token });
    at(WEEK + 9 * HOUR);
    expect(await t.mutation(api.timeClock.clockOut, { token })).toBe(shiftId);
    at(WEEK + 9 * HOUR + 8_000);
    await t.mutation(api.timeClock.addPunchLocation, {
      token,
      shiftId,
      punch: "out",
      location: { ...shop, ok: true },
    });

    const shift = await t.run((ctx) => ctx.db.get(shiftId));
    expect(shift).toMatchObject({
      // The time is the tap's, not the location's.
      endedAt: WEEK + 9 * HOUR,
      clockInLocation: { ok: false, reason: "No location sent" },
      clockOutLocation: { ...shop, ok: true },
    });
    // The timesheet says how late it came. The clock drifts a little here.
    const out = shift?.clockOutLocation;
    const late = (out?.ok && out.addedAfterMs) || 0;
    expect(Math.round(late / 1_000)).toBe(8);
  });

  test("correcting the time does not give a punch longer to add its location", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    at(WEEK + 7 * HOUR);
    const shiftId = await t.mutation(api.timeClock.clockIn, {
      token: eli.token,
    });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    at(WEEK + 10 * HOUR);
    const entry = await t.run((ctx) => ctx.db.query("timeEntries").first());
    if (!entry) throw new Error("Eli has no entry.");
    await t.mutation(api.timeClock.editEntry, {
      token: hr.token,
      ...(await shown(t, entry._id)),
      startedAt: entry.startedAt,
      endedAt: WEEK + 10 * HOUR - MIN,
      reason: "Stayed later",
    });
    await refused(
      t.mutation(api.timeClock.addPunchLocation, {
        token: eli.token,
        shiftId,
        punch: "out",
        location: { ...shop, ok: true },
      }),
      "too late",
    );
  });

  test("a location can't be added late, twice, early or to another's punch", async () => {
    const t = setup();
    const { eli, ana } = await crew(t);
    const start = Date.now();
    const shiftId = await t.mutation(api.timeClock.clockIn, {
      token: eli.token,
    });
    const add = (token: string, punch: "in" | "out", lat: number = shop.lat) =>
      t.mutation(api.timeClock.addPunchLocation, {
        token,
        shiftId,
        punch,
        location: { ...shop, lat, ok: true },
      });

    await refused(add(ana.token, "in"), "not your shift");
    await refused(add(eli.token, "out"), "not waiting");
    await refused(add(eli.token, "in", 123), "not a real place");
    at(start + 6 * MIN);
    await refused(add(eli.token, "in"), "too late");
    at(start + 4 * MIN);
    await add(eli.token, "in");
    await refused(add(eli.token, "in"), "not waiting");
  });

  test("impossible coordinates are refused", async () => {
    const t = setup();
    const { eli } = await crew(t);
    await refused(
      t.mutation(api.timeClock.clockIn, {
        token: eli.token,
        location: { ok: true, lat: 123, lng: 0, accuracyM: 5 },
      }),
      "location",
    );
  });

  test("someone outside the team never sees where a person punched", async () => {
    const t = setup();
    const { eli, outsider } = await crew(t);
    await t.mutation(api.timeClock.clockIn, {
      token: eli.token,
      location: { ...shop, ok: true },
    });
    await refused(
      t.query(api.timeClock.week, {
        token: outsider.token,
        userId: eli.id,
        weekStart: WEEK,
      }),
    );
  });
});

test("the team list says who is working, on break, or out", async () => {
  const t = setup();
  const { manager, eli, ana } = await crew(t);
  await t.mutation(api.timeClock.clockIn, { token: eli.token });
  await t.mutation(api.timeClock.clockIn, { token: ana.token });
  await t.mutation(api.timeClock.switchTo, { token: ana.token, kind: "break" });
  let team = await t.query(api.timeClock.team, {
    token: manager.token,
    weekStart: WEEK,
  });
  const now = (id: string) => team.find((r) => r.userId === id)?.now;
  expect(now(eli.id)).toBe("working");
  expect(now(ana.id)).toBe("break");
  await t.mutation(api.timeClock.clockOut, { token: eli.token });
  team = await t.query(api.timeClock.team, {
    token: manager.token,
    weekStart: WEEK,
  });
  expect(now(eli.id)).toBe("out");
});

test("the team list never shows a sign-in email", async () => {
  const t = setup();
  const { manager, eli } = await crew(t);
  await t.run((ctx) => ctx.db.patch(eli.id, { name: undefined }));
  const team = await t.query(api.timeClock.team, {
    token: manager.token,
    weekStart: WEEK,
  });
  expect(team.find((r) => r.userId === eli.id)?.name).toBe("Unnamed employee");
  expect(JSON.stringify(team)).not.toContain("@example.com");
});

describe("review fixes", () => {
  const NEXT = nextWeekStart(WEEK);

  test("a week can't be approved until it has ended, so nobody is locked out mid-week", async () => {
    const t = setup();
    const { manager, eli } = await crew(t);
    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 15 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    await refused(
      t.mutation(api.timeClock.approveWeek, {
        token: manager.token,
        userId: eli.id,
        weekStart: WEEK,
      }),
      "ended",
    );
    at(WEEK + 31 * HOUR);
    await signInAgain(t, eli);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
  });

  test("HR closes a shift someone forgot to clock out of, with a reason, and the week can then be approved", async () => {
    const t = setup();
    const { manager, eli, hr } = await crew(t);
    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(NEXT + HOUR);
    for (const who of [manager, hr]) await signInAgain(t, who);
    await refused(
      t.mutation(api.timeClock.closeShift, {
        token: hr.token,
        userId: eli.id,
        endedAt: WEEK + 15 * HOUR,
        reason: "",
      }),
      "reason",
    );
    await refused(
      t.mutation(api.timeClock.closeShift, {
        token: manager.token,
        userId: eli.id,
        endedAt: WEEK + 15 * HOUR,
        reason: "Left at 3",
      }),
    );
    await t.mutation(api.timeClock.closeShift, {
      token: hr.token,
      userId: eli.id,
      endedAt: WEEK + 15 * HOUR,
      reason: "Left at 3, forgot to clock out",
    });
    const week = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(week.totals.workedMinutes).toBe(8 * 60);
    expect(first(week.edits)).toMatchObject({
      reason: "Left at 3, forgot to clock out",
      after: { endedAt: WEEK + 15 * HOUR },
    });
    expect(first(week.edits).before?.endedAt).toBeUndefined();
    await t.mutation(api.timeClock.approveWeek, {
      token: manager.token,
      userId: eli.id,
      weekStart: WEEK,
    });
  });

  test("closing a shift must end after it started and not in the future", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await refused(
      t.mutation(api.timeClock.closeShift, {
        token: hr.token,
        userId: eli.id,
        endedAt: WEEK + 6 * HOUR,
        reason: "Fix",
      }),
      "after it starts",
    );
    await refused(
      t.mutation(api.timeClock.closeShift, {
        token: hr.token,
        userId: eli.id,
        endedAt: WEEK + 10 * HOUR,
        reason: "Fix",
      }),
      "future",
    );
  });

  test("closing a shift can't make one entry longer than 24 hours", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 72 * HOUR);
    await signInAgain(t, hr);
    const close = (endedAt: number) =>
      t.mutation(api.timeClock.closeShift, {
        token: hr.token,
        userId: eli.id,
        endedAt,
        reason: "Forgot to clock out",
      });
    await refused(close(WEEK + 31 * HOUR + MIN), "24 hours");
    await close(WEEK + 31 * HOUR);
    const week = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(first(week.entries).endedAt).toBe(WEEK + 31 * HOUR);
  });

  test("the approval history never shows a sign-in email", async () => {
    const t = setup();
    const { manager, eli } = await crew(t);
    at(NEXT + HOUR);
    for (const who of [manager, eli]) await signInAgain(t, who);
    await t.run((ctx) => ctx.db.patch(manager.id, { name: undefined }));
    await t.mutation(api.timeClock.approveWeek, {
      token: manager.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    const week = await t.query(api.timeClock.week, {
      token: eli.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(first(week.approvalHistory).by).toBe("Unnamed manager");
  });

  test("nobody corrects, closes or reopens their own time", async () => {
    const t = setup();
    const { manager, hr, owner } = await crew(t);
    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token: hr.token });
    at(WEEK + 9 * HOUR);
    await refused(
      t.mutation(api.timeClock.closeShift, {
        token: hr.token,
        userId: hr.id,
        endedAt: WEEK + 8 * HOUR,
        reason: "Fix",
      }),
      "own",
    );
    await t.mutation(api.timeClock.clockOut, { token: hr.token });
    const week = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: hr.id,
      weekStart: WEEK,
    });
    await refused(
      t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...(await shown(t, first(week.entries)._id)),
        startedAt: WEEK + 6 * HOUR,
        endedAt: WEEK + 9 * HOUR,
        reason: "Fix",
      }),
      "own",
    );
    at(NEXT + HOUR);
    for (const who of [manager, hr, owner]) await signInAgain(t, who);
    // The owner approves HR's week; HR still can't reopen it.
    await t.mutation(api.timeClock.approveWeek, {
      token: owner.token,
      userId: hr.id,
      weekStart: WEEK,
    });
    await refused(
      t.mutation(api.timeClock.reopenWeek, {
        token: hr.token,
        userId: hr.id,
        weekStart: WEEK,
        reason: "Fix",
      }),
      "own",
    );
  });

  test("every approval and reopen is kept, not overwritten", async () => {
    const t = setup();
    const { manager, eli, hr } = await crew(t);
    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 15 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    at(NEXT + HOUR);
    for (const who of [manager, hr]) await signInAgain(t, who);
    const args = { userId: eli.id, weekStart: WEEK };
    await t.mutation(api.timeClock.approveWeek, {
      token: manager.token,
      ...args,
    });
    await t.mutation(api.timeClock.reopenWeek, {
      token: hr.token,
      ...args,
      reason: "first fix",
    });
    await t.mutation(api.timeClock.approveWeek, {
      token: manager.token,
      ...args,
    });
    await t.mutation(api.timeClock.reopenWeek, {
      token: hr.token,
      ...args,
      reason: "second fix",
    });
    const week = await t.query(api.timeClock.week, {
      token: hr.token,
      ...args,
    });
    expect(week.approval?.status).toBe("reopened");
    expect(
      week.approvalHistory.map((a) => [a.status, a.by, a.reason ?? null]),
    ).toEqual([
      ["approved", "manager person", null],
      ["reopened", "hr person", "first fix"],
      ["approved", "manager person", null],
      ["reopened", "hr person", "second fix"],
    ]);
  });

  test("a new rate takes effect from the start of the next pay week, so a week is never paid at two rates", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    const wed = WEEK + 2 * 24 * HOUR + 9 * HOUR;
    await t.mutation(api.timeClock.setPayRate, {
      token: hr.token,
      userId: eli.id,
      centsPerHour: 2000,
      effectiveFrom: WEEK,
    });
    await t.mutation(api.timeClock.setPayRate, {
      token: hr.token,
      userId: eli.id,
      centsPerHour: 2500,
      effectiveFrom: wed,
    });
    const rates = await t.query(api.timeClock.payRates, {
      token: hr.token,
      userId: eli.id,
    });
    expect(rates.map((r) => [r.centsPerHour, r.effectiveFrom])).toEqual(
      expect.arrayContaining([
        [2000, WEEK],
        [2500, NEXT],
      ]),
    );
  });

  test("punch errors speak in the business's voice, never 'you'", async () => {
    const t = setup();
    const { eli } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    await expect(
      t.mutation(api.timeClock.clockIn, { token: eli.token }),
    ).rejects.toThrow(/^(?!.*\byou\b).*already clocked in/i);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    await expect(
      t.mutation(api.timeClock.clockOut, { token: eli.token }),
    ).rejects.toThrow(/^(?!.*\byou\b).*not clocked in/i);
  });
});

describe("time on a job", () => {
  /** A job with `crew` on it now, made directly so these tests stay about time. */
  async function jobWith(
    t: T,
    crew: Person[],
    opts: {
      managerId?: Id<"adminUsers">;
      number?: string;
      status?: "in_progress" | "closed" | "lost";
    } = {},
  ) {
    return await t.run(async (ctx) => {
      const now = Date.now();
      const customerId = await ctx.db.insert("customers", {
        kind: "company",
        name: "Ferris Fabrication LLC",
        phone: "8175550142",
        createdAt: now,
        updatedAt: now,
      });
      const number = opts.number ?? "J-0001";
      const jobId = await ctx.db.insert("jobs", {
        number,
        customerId,
        title: "Mezzanine stair stringers",
        status: opts.status ?? "in_progress",
        managerId: opts.managerId,
        createdAt: now,
        updatedAt: now,
      });
      for (const p of crew) {
        await ctx.db.insert("jobAssignments", {
          jobId,
          userId: p.id,
          assignedBy: p.id,
          from: now,
        });
      }
      return jobId;
    });
  }

  /** Someone's timesheet for the test week, as `reader` sees it. */
  const sheetOf = (t: T, reader: Person, who: Person) =>
    t.query(api.timeClock.week, {
      token: reader.token,
      userId: who.id,
      weekStart: WEEK,
    });

  test("someone on a job clocks in to it, switches to shop time and back, and it all counts as worked", async () => {
    const t = setup();
    const { eli, manager } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token: eli.token, jobId });
    const day = await t.query(api.timeClock.myDay, { token: eli.token });
    expect(day.open).toMatchObject({
      kind: "job",
      job: { _id: jobId, number: "J-0001", title: "Mezzanine stair stringers" },
    });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.switchTo, {
      token: eli.token,
      kind: "shop",
    });
    at(WEEK + 10 * HOUR);
    await t.mutation(api.timeClock.switchTo, {
      token: eli.token,
      kind: "job",
      jobId,
    });
    at(WEEK + 12 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const week = await t.query(api.timeClock.week, {
      token: manager.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(week.totals.workedMinutes).toBe(5 * 60);
    expect(week.entries.map((e) => [e.kind, e.job?.number ?? null])).toEqual([
      ["job", "J-0001"],
      ["shop", null],
      ["job", "J-0001"],
    ]);
  });

  test("time goes only on a job the person is on now", async () => {
    const t = setup();
    const { eli, ana } = await crew(t);
    const theirs = await jobWith(t, [ana]);
    await refused(
      t.mutation(api.timeClock.clockIn, { token: eli.token, jobId: theirs }),
      "not on that job",
    );
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    await refused(
      t.mutation(api.timeClock.switchTo, {
        token: eli.token,
        kind: "job",
        jobId: theirs,
      }),
      "not on that job",
    );
    await refused(
      t.mutation(api.timeClock.switchTo, { token: eli.token, kind: "job" }),
      "Pick a job",
    );
  });

  test("taken off a job, a person can no longer start time on it", async () => {
    const t = setup();
    const { eli } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("jobAssignments")
        .withIndex("by_user", (q) => q.eq("userId", eli.id))
        .first();
      if (row) await ctx.db.patch(row._id, { to: Date.now() });
    });
    await refused(
      t.mutation(api.timeClock.clockIn, { token: eli.token, jobId }),
      "not on that job",
    );
  });

  test("a job's hours by person, shown only for people the viewer may see time for", async () => {
    const t = setup();
    const { eli, ana, manager, hr, outsider } = await crew(t);
    const jobId = await jobWith(t, [eli, ana, outsider], {
      managerId: manager.id,
    });
    // One after another: the test clock only runs forward.
    let clock = WEEK + 7 * HOUR;
    for (const [who, hours] of [
      [eli, 3],
      [ana, 2],
      [outsider, 4],
    ] as const) {
      at(clock);
      await t.mutation(api.timeClock.clockIn, { token: who.token, jobId });
      clock += hours * HOUR;
      at(clock);
      await t.mutation(api.timeClock.clockOut, { token: who.token });
    }
    const byPerson = (rows: { userId: string; minutes: number }[]) =>
      Object.fromEntries(rows.map((r) => [r.userId, r.minutes]));

    const forHr = await t.query(api.timeClock.jobHours, {
      token: hr.token,
      jobId,
    });
    expect(forHr.totalMinutes).toBe(9 * 60);
    expect(byPerson(forHr.people)).toEqual({
      [eli.id]: 180,
      [ana.id]: 120,
      [outsider.id]: 240,
    });

    // The manager sees their reports' hours; the outsider's are counted in
    // no total they can see.
    const forManager = await t.query(api.timeClock.jobHours, {
      token: manager.token,
      jobId,
    });
    expect(byPerson(forManager.people)).toEqual({
      [eli.id]: 180,
      [ana.id]: 120,
    });
    expect(forManager.totalMinutes).toBe(300);

    const forEli = await t.query(api.timeClock.jobHours, {
      token: eli.token,
      jobId,
    });
    expect(byPerson(forEli.people)).toEqual({ [eli.id]: 180 });
  });

  test("nobody reads hours on a job they can't see", async () => {
    const t = setup();
    const { eli, ana } = await crew(t);
    const jobId = await jobWith(t, [ana]);
    await refused(t.query(api.timeClock.jobHours, { token: eli.token, jobId }));
  });

  test("the punch card lists the jobs a person can put time on", async () => {
    const t = setup();
    const { eli, ana } = await crew(t);
    const mine = await jobWith(t, [eli], { number: "J-0001" });
    await jobWith(t, [ana], { number: "J-0002" });
    const jobs = await t.query(api.timeClock.myJobs, { token: eli.token });
    expect(jobs.map((j) => j._id)).toEqual([mine]);
  });

  test("a job someone left and came back to is on the punch card once", async () => {
    const t = setup();
    const { eli } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    await endAssignment(t, eli.id);
    await t.run((ctx) =>
      ctx.db.insert("jobAssignments", {
        jobId,
        userId: eli.id,
        assignedBy: eli.id,
        from: Date.now(),
      }),
    );
    const jobs = await t.query(api.timeClock.myJobs, { token: eli.token });
    expect(jobs.map((j) => j._id)).toEqual([jobId]);
  });

  test("back from a break resumes the job, whichever device ends the break", async () => {
    const t = setup();
    const { eli } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    await t.mutation(api.timeClock.clockIn, { token: eli.token, jobId });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.switchTo, {
      token: eli.token,
      kind: "break",
    });
    // Nothing on the client remembers the job: the server says where to go.
    const onBreak = await t.query(api.timeClock.myDay, { token: eli.token });
    expect(onBreak.resume).toMatchObject({ kind: "job", job: { _id: jobId } });
  });

  test("taken off the job during a break, the break resumes on shop time", async () => {
    const t = setup();
    const { eli } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    await t.mutation(api.timeClock.clockIn, { token: eli.token, jobId });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.switchTo, {
      token: eli.token,
      kind: "break",
    });
    await endAssignment(t, eli.id);
    const day = await t.query(api.timeClock.myDay, { token: eli.token });
    expect(day.resume).toEqual({ kind: "shop", job: null });
  });

  test("taking someone off a job moves their running time on it to shop time", async () => {
    const t = setup();
    const { eli, owner } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    await t.mutation(api.timeClock.clockIn, { token: eli.token, jobId });
    at(WEEK + 10 * HOUR);
    const row = await t.run(async (ctx) =>
      ctx.db
        .query("jobAssignments")
        .withIndex("by_user", (q) => q.eq("userId", eli.id))
        .first(),
    );
    if (!row) throw new Error("no assignment");
    await t.mutation(api.jobs.unassign, {
      token: owner.token,
      assignmentId: row._id,
      reason: "Needed at the shop",
    });
    const day = await t.query(api.timeClock.myDay, { token: eli.token });
    expect(day.open).toMatchObject({ kind: "shop", job: null });
    const hours = await t.query(api.timeClock.jobHours, {
      token: owner.token,
      jobId,
    });
    expect(hours.totalMinutes).toBe(3 * 60);
  });

  test("taking someone off a job they are clocked in to needs a reason and leaves a trail", async () => {
    const t = setup();
    const { eli, owner } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    const crewRow = async () => {
      const page = await t.query(api.jobs.get, {
        token: owner.token,
        id: jobId,
      });
      return first(page?.crew ?? []);
    };
    const { _id: assignmentId, needsReason } = await crewRow();
    expect(needsReason).toBe(false);
    await t.mutation(api.timeClock.clockIn, { token: eli.token, jobId });
    expect((await crewRow()).needsReason).toBe(true);

    at(WEEK + 10 * HOUR);
    for (const reason of [undefined, " . "]) {
      await refused(
        t.mutation(api.jobs.unassign, {
          token: owner.token,
          assignmentId,
          reason,
        }),
        "a reason is required",
      );
    }
    // Refused means nothing moved: still on the crew, still on the job.
    expect((await crewRow()).needsReason).toBe(true);

    await t.mutation(api.jobs.unassign, {
      token: owner.token,
      assignmentId,
      reason: "Needed at the shop",
    });
    const sheet = await t.query(api.timeClock.week, {
      token: owner.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(sheet.edits).toMatchObject([
      {
        reason: "Needed at the shop",
        by: "owner person",
        before: { startedAt: WEEK + 10 * HOUR, kind: "job", jobId },
        after: { startedAt: WEEK + 10 * HOUR, kind: "shop" },
      },
    ]);
  });

  test("a manager who takes themselves off a job just switches to shop time", async () => {
    const t = setup();
    const { manager } = await crew(t);
    const jobId = await jobWith(t, [manager], { managerId: manager.id });
    await t.mutation(api.timeClock.clockIn, { token: manager.token, jobId });
    at(WEEK + 8 * HOUR);
    const page = await t.query(api.jobs.get, {
      token: manager.token,
      id: jobId,
    });
    const row = first(page?.crew ?? []);
    expect(row).toMatchObject({ movable: true, needsReason: false });
    await t.mutation(api.jobs.unassign, {
      token: manager.token,
      assignmentId: row._id,
    });
    const sheet = await t.query(api.timeClock.week, {
      token: manager.token,
      userId: manager.id,
      weekStart: WEEK,
    });
    expect(sheet.entries.map((e) => e.kind)).toEqual(["job", "shop"]);
    expect(sheet.edits).toEqual([]);
  });

  test("a closed or lost job takes no new time and drops off the punch card", async () => {
    const t = setup();
    const { eli } = await crew(t);
    const closed = await jobWith(t, [eli], {
      number: "J-0001",
      status: "closed",
    });
    const lost = await jobWith(t, [eli], { number: "J-0002", status: "lost" });
    const open = await jobWith(t, [eli], { number: "J-0003" });
    for (const jobId of [closed, lost]) {
      await refused(
        t.mutation(api.timeClock.clockIn, { token: eli.token, jobId }),
        "no longer taking time",
      );
    }
    const jobs = await t.query(api.timeClock.myJobs, { token: eli.token });
    expect(jobs.map((j) => j._id)).toEqual([open]);
  });

  test("HR moves an entry onto the job it was really on, and the trail says so", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const sheet = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    const entry = first(sheet.entries);
    await t.mutation(api.timeClock.editEntry, {
      token: hr.token,
      ...(await shown(t, entry._id)),
      startedAt: entry.startedAt,
      endedAt: entry.endedAt ?? 0,
      work: { kind: "job", jobId },
      reason: "Was on the stair job all morning.",
    });
    const after = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    expect(first(after.entries)).toMatchObject({ kind: "job", jobId });
    expect(first(after.edits)).toMatchObject({
      before: { kind: "shop" },
      after: { kind: "job", jobId },
      workBefore: "Shop time",
      workAfter: "J-0001",
      by: "hr person",
    });
  });

  test("a correction to a finished stretch leaves a running shift running", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.switchTo, {
      token: eli.token,
      kind: "job",
      jobId,
    });
    at(WEEK + 10 * HOUR);
    const morning = first(await sheetOf(t, hr, eli).then((w) => w.entries));
    await t.mutation(api.timeClock.editEntry, {
      token: hr.token,
      ...(await shown(t, morning._id)),
      startedAt: WEEK + 6 * HOUR,
      endedAt: WEEK + 9 * HOUR,
      reason: "Started at 6",
    });
    const day = await t.query(api.timeClock.myDay, { token: eli.token });
    expect(day.open).toMatchObject({
      kind: "job",
      shiftStartedAt: WEEK + 6 * HOUR,
    });
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
  });

  test("the owner adds hours nobody punched: they count, on the job too, and the trail says who and why", async () => {
    const t = setup();
    const { eli, hr, owner } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    at(WEEK + 20 * HOUR);
    await signInAgain(t, owner);
    await signInAgain(t, hr);
    const span = { startedAt: WEEK + 8 * HOUR, endedAt: WEEK + 12 * HOUR };
    await t.mutation(api.timeClock.addEntry, {
      token: owner.token,
      userId: eli.id,
      ...span,
      work: { kind: "job", jobId },
      reason: " Phone was dead ",
    });
    const sheet = await sheetOf(t, hr, eli);
    expect(sheet.totals.workedMinutes).toBe(240);
    expect(sheet.shifts).toMatchObject([
      { ...span, clockInLocation: null, clockOutLocation: null },
    ]);
    const edit = first(sheet.edits);
    expect(edit).toMatchObject({
      reason: "Phone was dead",
      by: "owner person",
      workAfter: "J-0001",
      after: span,
    });
    expect(edit.before).toBeUndefined();
    const hours = await t.query(api.timeClock.jobHours, {
      token: hr.token,
      jobId,
    });
    expect(hours.people).toMatchObject([
      { userId: eli.id, minutes: 240, entries: [{ ...span, minutes: 240 }] },
    ]);
  });

  test("added hours are held to the rules of any correction", async () => {
    const t = setup();
    const { eli, ana, manager, hr } = await crew(t);
    const jobId = await jobWith(t, [ana]);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    at(WEEK + 10 * HOUR);
    const good = {
      token: hr.token,
      userId: eli.id,
      startedAt: WEEK + 5 * HOUR,
      endedAt: WEEK + 7 * HOUR,
      work: { kind: "shop" as const },
      reason: "Opened up early",
    };
    const add = (change: Partial<Omit<typeof good, "work">>) =>
      t.mutation(api.timeClock.addEntry, { ...good, ...change });
    await refused(add({ token: eli.token }));
    await refused(add({ token: manager.token }));
    await refused(add({ userId: hr.id }), "own time");
    await refused(add({ reason: "  " }), "reason");
    await refused(add({ endedAt: WEEK + 8 * HOUR }), "overlap");
    await refused(add({ endedAt: good.startedAt }), "after it starts");
    await refused(
      add({ startedAt: WEEK + 9 * HOUR, endedAt: WEEK + 11 * HOUR }),
      "future",
    );
    await refused(
      add({ startedAt: WEEK - 48 * HOUR, endedAt: WEEK - 20 * HOUR }),
      "24 hours",
    );
    await refused(
      t.mutation(api.timeClock.addEntry, {
        ...good,
        work: { kind: "job", jobId },
      }),
      "not on that job",
    );
    await add({});
    expect((await sheetOf(t, hr, eli)).totals.workedMinutes).toBe(4 * 60);
  });

  test("an approved week takes no added or removed time until it is reopened", async () => {
    const t = setup();
    const { eli, manager, hr } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    at(nextWeekStart(WEEK) + HOUR);
    await signInAgain(t, manager);
    await signInAgain(t, hr);
    await t.mutation(api.timeClock.approveWeek, {
      token: manager.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    await refused(
      t.mutation(api.timeClock.addEntry, {
        token: hr.token,
        userId: eli.id,
        startedAt: WEEK + 10 * HOUR,
        endedAt: WEEK + 11 * HOUR,
        work: { kind: "shop" },
        reason: "Stayed late",
      }),
      "locked",
    );
    const entry = first((await sheetOf(t, hr, eli)).entries);
    await refused(
      t.mutation(api.timeClock.removeEntry, {
        token: hr.token,
        ...(await shown(t, entry._id)),
        reason: "Not worked",
      }),
      "locked",
    );
  });

  test("time that was never worked is removed with a reason, and the trail keeps it", async () => {
    const t = setup();
    const { eli, manager, hr } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const entry = first((await sheetOf(t, hr, eli)).entries);
    const remove = async (token: string, reason: string) =>
      t.mutation(api.timeClock.removeEntry, {
        token,
        ...(await shown(t, entry._id)),
        reason,
      });
    await refused(remove(eli.token, "oops"));
    await refused(remove(manager.token, "oops"));
    await refused(remove(hr.token, " "), "reason");
    await remove(hr.token, "Punched in by accident");
    const sheet = await sheetOf(t, hr, eli);
    expect(sheet.entries).toEqual([]);
    expect(sheet.shifts).toEqual([]);
    const edit = first(sheet.edits);
    expect(edit).toMatchObject({
      reason: "Punched in by accident",
      workBefore: "Shop time",
      before: { startedAt: entry.startedAt, endedAt: entry.endedAt },
    });
    expect(edit.after).toBeUndefined();
  });

  test("time typed from the minute someone clocked out starts at that punch", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    const out = WEEK + 9 * HOUR + 37_000;
    at(out);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    at(WEEK + 12 * HOUR);
    const added = await t.mutation(api.timeClock.addEntry, {
      token: hr.token,
      userId: eli.id,
      startedAt: WEEK + 9 * HOUR,
      endedAt: WEEK + 10 * HOUR,
      work: { kind: "shop" },
      reason: "Stayed late",
    });
    const startOfAdded = async () =>
      (await sheetOf(t, hr, eli)).entries.find((e) => e._id === added)
        ?.startedAt;
    expect(await startOfAdded()).toBe(out);
    await t.mutation(api.timeClock.editEntry, {
      token: hr.token,
      ...(await shown(t, added)),
      startedAt: WEEK + 9 * HOUR,
      endedAt: WEEK + 11 * HOUR,
      reason: "Stayed later",
    });
    expect(await startOfAdded()).toBe(out);
  });

  test("a person's hours on a job are the sum of the lines shown", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    at(WEEK + 20 * HOUR);
    await signInAgain(t, hr);
    // Two stretches of 10.5 minutes: each shows as 11.
    for (const hour of [8, 10]) {
      await t.mutation(api.timeClock.addEntry, {
        token: hr.token,
        userId: eli.id,
        startedAt: WEEK + hour * HOUR,
        endedAt: WEEK + hour * HOUR + 10.5 * 60_000,
        work: { kind: "job", jobId },
        reason: "Phone was dead",
      });
    }
    const hours = await t.query(api.timeClock.jobHours, {
      token: hr.token,
      jobId,
    });
    expect(first(hours.people).entries.map((e) => e.minutes)).toEqual([11, 11]);
    expect(first(hours.people).minutes).toBe(22);
    expect(hours.totalMinutes).toBe(22);
  });

  test("removing the end of a shift drops that punch's location and names a removed break", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    const location = { ok: true as const, lat: 33, lng: -84, accuracyM: 5 };
    await t.mutation(api.timeClock.clockIn, { token: eli.token, location });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.switchTo, {
      token: eli.token,
      kind: "break",
    });
    at(WEEK + 10 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token, location });
    const rest = (await sheetOf(t, hr, eli)).entries.find(
      (e) => e.kind === "break",
    );
    if (!rest) throw new Error("no break recorded");
    await t.mutation(api.timeClock.removeEntry, {
      token: hr.token,
      ...(await shown(t, rest._id)),
      reason: "Left, not on break",
    });
    const sheet = await sheetOf(t, hr, eli);
    expect(first(sheet.shifts)).toMatchObject({
      endedAt: WEEK + 9 * HOUR,
      clockInLocation: location,
      clockOutLocation: null,
    });
    expect(first(sheet.edits)).toMatchObject({
      workBefore: "Break",
      before: { clockOutLocation: location },
    });
    // The start of the shift was not removed, so its punch is not lost.
    expect(first(sheet.edits).before?.clockInLocation).toBeUndefined();
  });

  test("removing a whole shift keeps where both punches were made", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    const location = { ok: true as const, lat: 33, lng: -84, accuracyM: 5 };
    await t.mutation(api.timeClock.clockIn, { token: eli.token, location });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token, location });
    await t.mutation(api.timeClock.removeEntry, {
      token: hr.token,
      ...(await shown(t, first((await sheetOf(t, hr, eli)).entries)._id)),
      reason: "Punched in by accident",
    });
    const sheet = await sheetOf(t, hr, eli);
    expect(sheet.shifts).toEqual([]);
    expect(first(sheet.edits).before).toMatchObject({
      clockInLocation: location,
      clockOutLocation: location,
    });
  });

  test("a stretch can't be pulled out of an approved week by moving its end", async () => {
    const t = setup();
    const { eli, manager, hr } = await crew(t);
    const next = nextWeekStart(WEEK);
    at(nextWeekStart(next) + HOUR);
    for (const who of [manager, hr]) await signInAgain(t, who);
    const night = await t.mutation(api.timeClock.addEntry, {
      token: hr.token,
      userId: eli.id,
      startedAt: next - 2 * HOUR,
      endedAt: next + 2 * HOUR,
      work: { kind: "shop" },
      reason: "Sunday night job",
    });
    await t.mutation(api.timeClock.approveWeek, {
      token: manager.token,
      userId: eli.id,
      weekStart: next,
    });
    await refused(
      t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...(await shown(t, night)),
        startedAt: next - 2 * HOUR,
        endedAt: next - HOUR,
        reason: "Left at 11",
      }),
      "locked",
    );
  });

  test("a correction can't stretch one entry past 24 hours", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const entry = first((await sheetOf(t, hr, eli)).entries);
    const stretchBack = async (hours: number) =>
      t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...(await shown(t, entry._id)),
        startedAt: WEEK + 9 * HOUR - hours * HOUR,
        endedAt: WEEK + 9 * HOUR,
        reason: "Started the day before",
      });
    await refused(stretchBack(25), "24 hours");
    await stretchBack(24);
  });

  test("the trail says what the time was on, even when only the times moved", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    const jobId = await jobWith(t, [eli]);
    await t.mutation(api.timeClock.clockIn, { token: eli.token, jobId });
    at(WEEK + 12 * HOUR);
    await t.mutation(api.timeClock.closeShift, {
      token: hr.token,
      userId: eli.id,
      endedAt: WEEK + 11 * HOUR,
      reason: "Forgot to clock out",
    });
    const entry = first((await sheetOf(t, hr, eli)).entries);
    at(WEEK + 12 * HOUR + MIN);
    await t.mutation(api.timeClock.editEntry, {
      token: hr.token,
      ...(await shown(t, entry._id)),
      startedAt: entry.startedAt,
      endedAt: WEEK + 10 * HOUR,
      reason: "Left at 10",
    });
    const { edits } = await sheetOf(t, hr, eli);
    expect(edits).toHaveLength(2);
    for (const edit of edits) {
      expect(edit).toMatchObject({
        workBefore: "J-0001",
        workAfter: "J-0001",
        before: { kind: "job", jobId },
        after: { kind: "job", jobId },
      });
    }
  });

  test("a correction from an out-of-date screen is refused, not saved over someone else's", async () => {
    const t = setup();
    const { eli, hr, owner } = await crew(t);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 11 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const { entries } = await sheetOf(t, hr, eli);
    const opened = await shown(t, first(entries)._id);
    await t.mutation(api.timeClock.editEntry, {
      token: hr.token,
      ...opened,
      startedAt: WEEK + 6.5 * HOUR,
      endedAt: WEEK + 11 * HOUR,
      reason: "Came in early",
    });

    // The owner opened the same time before HR saved.
    await refused(
      t.mutation(api.timeClock.editEntry, {
        token: owner.token,
        ...opened,
        startedAt: WEEK + 7 * HOUR,
        endedAt: WEEK + 10 * HOUR,
        reason: "Left early",
      }),
      "Someone else changed this time",
    );
    await refused(
      t.mutation(api.timeClock.removeEntry, {
        token: owner.token,
        ...opened,
        reason: "Not worked",
      }),
      "Someone else changed this time",
    );
    const after = await sheetOf(t, hr, eli);
    expect(after.entries).toMatchObject([
      { startedAt: WEEK + 6.5 * HOUR, endedAt: WEEK + 11 * HOUR },
    ]);
    expect(after.edits).toHaveLength(1);
  });

  test.each(["end", "job"] as const)(
    "a correction is refused when only the %s changed since it was opened",
    async (changed) => {
      const t = setup();
      const { eli, hr, owner } = await crew(t);
      const jobId = await jobWith(t, [eli]);
      await t.mutation(api.timeClock.clockIn, { token: eli.token });
      at(WEEK + 11 * HOUR);
      await t.mutation(api.timeClock.clockOut, { token: eli.token });
      const entry = first((await sheetOf(t, hr, eli)).entries);
      const opened = await shown(t, entry._id);
      const endedAt = WEEK + 11 * HOUR;
      await t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...opened,
        startedAt: entry.startedAt,
        endedAt: changed === "end" ? WEEK + 10 * HOUR : endedAt,
        work: changed === "job" ? { kind: "job", jobId } : undefined,
        reason: "Checked with Eli",
      });
      const stale = { token: owner.token, ...opened, reason: "Not worked" };
      await refused(
        t.mutation(api.timeClock.editEntry, {
          ...stale,
          startedAt: entry.startedAt,
          endedAt,
        }),
        "Someone else changed this time",
      );
      await refused(
        t.mutation(api.timeClock.removeEntry, stale),
        "Someone else changed this time",
      );
    },
  );

  test("a reason has to say something, in 500 characters or fewer", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    at(WEEK + 12 * HOUR);
    const add = (reason: string) =>
      t.mutation(api.timeClock.addEntry, {
        token: hr.token,
        userId: eli.id,
        startedAt: WEEK + 8 * HOUR,
        endedAt: WEEK + 9 * HOUR,
        work: { kind: "shop" },
        reason,
      });
    for (const nothing of [" . ", "x", "ok", "\u3164\u3164\u3164"]) {
      await refused(add(nothing), "reason is required");
    }
    await refused(add("x".repeat(501)), "500 characters");
    await add("x".repeat(500));
  });

  test("HR can't put time on a job the person wasn't on at the time", async () => {
    const t = setup();
    const { eli, ana, hr } = await crew(t);
    const theirs = await jobWith(t, [ana]);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 9 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const sheet = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    const entry = first(sheet.entries);
    await refused(
      t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...(await shown(t, entry._id)),
        startedAt: entry.startedAt,
        endedAt: entry.endedAt ?? 0,
        work: { kind: "job", jobId: theirs },
        reason: "Wrong job.",
      }),
      "was not on that job",
    );
  });

  test("seeded job time must name a job the person is on", async () => {
    const t = setup();
    const { eli, ana } = await crew(t);
    const theirs = await jobWith(t, [ana]);
    await refused(
      t.mutation(internal.timeClock.recordShift, {
        userId: eli.id,
        entries: [
          {
            kind: "job",
            jobId: theirs,
            startedAt: WEEK + 7 * HOUR,
            endedAt: WEEK + 8 * HOUR,
          },
        ],
      }),
      "was not on that job",
    );
  });

  describe("jobs a correction can move time to", () => {
    test("HR sees every job the person has been on, past crew included", async () => {
      const t = setup();
      const { eli, hr } = await crew(t);
      const past = await jobWith(t, [eli], { number: "J-0001" });
      await endAssignment(t, eli.id);
      const now = await jobWith(t, [eli], { number: "J-0002" });
      const jobs = await t.query(api.timeClock.jobsOf, {
        token: hr.token,
        userId: eli.id,
      });
      expect(jobs.map((j) => j._id)).toEqual([past, now]);
    });

    test("a manager, who cannot correct time, gets nothing", async () => {
      const t = setup();
      const { eli, manager } = await crew(t);
      await jobWith(t, [eli]);
      await refused(
        t.query(api.timeClock.jobsOf, { token: manager.token, userId: eli.id }),
        "do not have access",
      );
    });
  });
});

/** End someone's current assignment, as taking them off a job does. */
async function endAssignment(t: T, userId: Id<"adminUsers">) {
  await t.run(async (ctx) => {
    const row = await ctx.db
      .query("jobAssignments")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (row) await ctx.db.patch(row._id, { to: Date.now() });
  });
}

describe("time clock dates are held to the shared rules", () => {
  test("a pay rate cannot start in a year nobody could mean", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    for (const effectiveFrom of [
      Date.UTC(2500, 0, 1, 18),
      new Date(WEEK).setUTCFullYear(5),
    ]) {
      await refused(
        t.mutation(api.timeClock.setPayRate, {
          token: hr.token,
          userId: eli.id,
          centsPerHour: 2000,
          effectiveFrom,
        }),
        "The start date needs a year from 2000 to 2100.",
      );
    }
  });

  test("an edited time entry cannot move to a year nobody could mean", async () => {
    const t = setup();
    const { eli, hr } = await crew(t);
    at(WEEK + 7 * HOUR);
    await t.mutation(api.timeClock.clockIn, { token: eli.token });
    at(WEEK + 15 * HOUR);
    await t.mutation(api.timeClock.clockOut, { token: eli.token });
    const week = await t.query(api.timeClock.week, {
      token: hr.token,
      userId: eli.id,
      weekStart: WEEK,
    });
    at(WEEK + 17 * HOUR);
    await refused(
      t.mutation(api.timeClock.editEntry, {
        token: hr.token,
        ...(await shown(t, first(week.entries)._id)),
        startedAt: new Date(WEEK + 7 * HOUR).setUTCFullYear(26),
        endedAt: WEEK + 15 * HOUR,
        reason: "Fixing the clock-in",
      }),
      "The start time needs a year from 2000 to 2100.",
    );
  });
});

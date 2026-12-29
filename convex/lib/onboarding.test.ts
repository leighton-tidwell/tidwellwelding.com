import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { LABOR_RATE_KEY } from "../settings";
import { person, setup, type T } from "../testing.setup";
import { requireSession, requireSessionEvenLocked } from "./access";
import {
  type Ending,
  endAssignment,
  finishAssignment,
  ownOpenAssignment,
  requireRefusal,
  type TaskKind,
} from "./onboarding";
import { NO_ROLE_MESSAGE } from "./permissions";
import { BUILT_IN_DEFAULTS } from "./proposalTerms";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** 11 pm on March 14 in Granbury, which is already March 15 in UTC. */
const NOW = Date.UTC(2027, 2, 15, 4);
/** 11 pm on March 10 in Granbury, March 11 in UTC. */
const VERSION_MADE = Date.UTC(2027, 2, 11, 5);
/** Midday in Granbury, as a date box sends it. */
const MARCH_9 = Date.UTC(2027, 2, 9, 18);
const MARCH_10 = Date.UTC(2027, 2, 10, 18);
const MARCH_14 = Date.UTC(2027, 2, 14, 17);
const MARCH_15 = Date.UTC(2027, 2, 15, 17);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const worker = "worker" as Id<"adminUsers">;
const hr = "hr" as Id<"adminUsers">;
const witness = "witness" as Id<"adminUsers">;
const versionId = "version" as Id<"onboardingVersions">;
const version = { _id: versionId, createdAt: VERSION_MADE };
const olderVersion = {
  _id: "older" as Id<"onboardingVersions">,
  createdAt: VERSION_MADE - 30 * DAY,
};

type Assignment = Doc<"onboardingAssignments">;
type Refusal = NonNullable<Assignment["refusal"]>;

const refusal: Refusal = {
  by: hr,
  at: MARCH_14,
  givenOn: MARCH_14,
  how: "paper",
  witness: { userId: witness },
};
const open = {
  userId: worker,
  versionId,
  kind: "sign",
  state: "open",
} satisfies Partial<Assignment>;
const refused = { ...open, refusal };

const paper = (signedOn: number): Ending => ({
  state: "paper",
  by: hr,
  signedOn,
  version,
});
const declined: Ending = {
  state: "declined",
  by: hr,
  reason: "Owner agreed they may start",
  version,
};
const waived: Ending = {
  state: "waived",
  by: hr,
  reason: "Already did this course",
};

describe("endAssignment: ends that can be true", () => {
  test("done has the time and no ended", () => {
    expect(endAssignment(open, { state: "done" }, NOW)).toEqual({
      state: "done",
      finishedAt: NOW,
    });
  });

  test("somebody who refused can still sign after all", () => {
    expect(endAssignment(refused, { state: "done" }, NOW).state).toBe("done");
    expect(endAssignment(refused, paper(MARCH_14), NOW).state).toBe("paper");
  });

  test("paper keeps the date on the page, up to today in the shop", () => {
    expect(endAssignment(open, paper(MARCH_14), NOW)).toEqual({
      state: "paper",
      ended: { by: hr, at: NOW, signedOn: MARCH_14 },
    });
  });

  test("paper dated today can be recorded in the morning", () => {
    // A date box sends midday, which is still to come at 8 am.
    const morning = Date.UTC(2027, 2, 14, 13);
    expect(endAssignment(open, paper(MARCH_14), morning).state).toBe("paper");
  });

  test("paper may be signed on the shop day the version was made", () => {
    // Earlier than the version by the clock, and a day earlier in UTC.
    expect(endAssignment(open, paper(MARCH_10), NOW).state).toBe("paper");
  });

  test("declined may rest on a refusal given the day the version was made", () => {
    const sameDay = { ...refused, refusal: { ...refusal, givenOn: MARCH_10 } };
    expect(endAssignment(sameDay, declined, NOW).state).toBe("declined");
  });

  test("declined and waived keep the trimmed reason", () => {
    expect(endAssignment(refused, declined, NOW)).toEqual({
      state: "declined",
      ended: { by: hr, at: NOW, reason: "Owner agreed they may start" },
    });
    expect(
      endAssignment(
        { ...open, kind: "video" },
        { ...waived, reason: "  The file is broken " },
        NOW,
      ),
    ).toEqual({
      state: "waived",
      ended: { by: hr, at: NOW, reason: "The file is broken" },
    });
  });
});

describe("endAssignment: ends that can't be true", () => {
  test.each(["done", "paper", "declined", "waived"] as const)(
    "one that is %s already never changes again",
    (state) => {
      for (const ending of [
        { state: "done" } as const,
        paper(MARCH_14),
        declined,
        waived,
      ]) {
        expect(() => endAssignment({ ...refused, state }, ending, NOW)).toThrow(
          "already ended",
        );
      }
    },
  );

  test("declined without a recorded refusal", () => {
    expect(() => endAssignment(open, declined, NOW)).toThrow(
      "Record the refusal first.",
    );
  });

  test("paper for a video", () => {
    expect(() =>
      endAssignment({ ...open, kind: "video" }, paper(MARCH_14), NOW),
    ).toThrow("watched or waived");
  });

  test("declined for a video", () => {
    expect(() =>
      endAssignment({ ...refused, kind: "video" }, declined, NOW),
    ).toThrow("watched or waived");
  });

  test("paper without a date on the page", () => {
    const undated = { state: "paper", by: hr, version } as unknown as Ending;
    expect(() => endAssignment(open, undated, NOW)).toThrow(
      "The date on the page is not a date.",
    );
  });

  test("declined without a reason", () => {
    expect(() =>
      endAssignment(refused, { ...declined, reason: " . " }, NOW),
    ).toThrow("a reason is required");
  });

  test("waived without a reason", () => {
    expect(() => endAssignment(open, { ...waived, reason: "" }, NOW)).toThrow(
      "a reason is required",
    );
  });

  test("paper dated tomorrow in the shop, though UTC is there already", () => {
    expect(() => endAssignment(open, paper(MARCH_15), NOW)).toThrow(
      "The date on the page is in the future.",
    );
  });

  test("paper dated the day before the version was made", () => {
    expect(() => endAssignment(open, paper(MARCH_9), NOW)).toThrow(
      "before this version was made",
    );
  });

  test("paper checked against another version than the assigned one", () => {
    expect(() =>
      endAssignment(
        open,
        { state: "paper", by: hr, signedOn: MARCH_9, version: olderVersion },
        NOW,
      ),
    ).toThrow("not the version");
  });

  test("declined on a refusal given on a day that has not come", () => {
    const early = { ...refused, refusal: { ...refusal, givenOn: MARCH_15 } };
    expect(() => endAssignment(early, declined, NOW)).toThrow(
      "The day it was given is in the future.",
    );
  });

  test("declined on a refusal given the day before the version was made", () => {
    const early = { ...refused, refusal: { ...refusal, givenOn: MARCH_9 } };
    expect(() => endAssignment(early, declined, NOW)).toThrow(
      "The day it was given is before this version was made.",
    );
  });

  test("declined checked against another version than the assigned one", () => {
    const early = { ...refused, refusal: { ...refusal, givenOn: MARCH_9 } };
    expect(() =>
      endAssignment(early, { ...declined, version: olderVersion }, NOW),
    ).toThrow("not the version");
  });

  test("declined on a refusal witnessed by the person themselves", () => {
    const alone = {
      ...refused,
      refusal: { ...refusal, witness: { userId: worker } },
    };
    expect(() => endAssignment(alone, declined, NOW)).toThrow("witness");
  });
});

describe("requireRefusal", () => {
  const check = (change: Partial<Refusal>) =>
    requireRefusal({ ...refusal, ...change }, open, version, NOW);

  test("takes a third person with an account, or a trimmed name", () => {
    expect(check({})).toEqual(refusal);
    expect(check({ witness: { name: "  Pat Example " } }).witness).toEqual({
      name: "Pat Example",
    });
  });

  test("the day it was given can be today in the shop, not tomorrow", () => {
    expect(check({ givenOn: MARCH_14 }).givenOn).toBe(MARCH_14);
    expect(() => check({ givenOn: MARCH_15 })).toThrow("in the future");
    expect(() => check({ givenOn: Number.NaN })).toThrow("is not a date");
  });

  test("the day it was given can be the day the version was made, not before", () => {
    expect(check({ givenOn: MARCH_10 }).givenOn).toBe(MARCH_10);
    expect(() => check({ givenOn: MARCH_9 })).toThrow(
      "before this version was made",
    );
  });

  test("another version than the assigned one can't vouch for the day", () => {
    expect(() =>
      requireRefusal({ ...refusal, givenOn: MARCH_9 }, open, olderVersion, NOW),
    ).toThrow("not the version");
  });

  test("the recorder can't be the witness", () => {
    expect(() => check({ witness: { userId: hr } })).toThrow("witness");
  });

  test("the person it is about can't be the witness", () => {
    expect(() => check({ witness: { userId: worker } })).toThrow("witness");
  });

  test.each([
    ["blank", "   "],
    ["drawn as a blank", "\u3164\u3164"],
    ["turned around by a hidden character", "Pat \u202eelpmaxE"],
    ["split over two lines", "Pat\nExample"],
    ["split by a tab", "Pat\tExample"],
    ["split by a line separator", "Pat\u2028Example"],
    ["split by a paragraph separator", "Pat\u2029Example"],
    ["spaced with a character that only looks blank", "Pat\u2800Example"],
  ])("a witness's name can't be %s", (_, name) => {
    expect(() => check({ witness: { name } })).toThrow(
      "Type the witness's name.",
    );
  });

  test("a witness's name stops at 200 characters", () => {
    const name = "a".repeat(200);
    expect(check({ witness: { name } }).witness).toEqual({ name });
    expect(() => check({ witness: { name: `${name}a` } })).toThrow(
      "200 characters",
    );
  });
});

/** An open assignment for somebody, with its task and version. */
async function assign(
  t: T,
  userId: Id<"adminUsers">,
  kind: TaskKind = "video",
  extra: Partial<Assignment> = {},
): Promise<Id<"onboardingAssignments">> {
  return await t.run(async (ctx) => {
    const taskId = await ctx.db.insert("onboardingTasks", {
      kind,
      title: "Example task",
      active: true,
      createdBy: userId,
      updatedAt: VERSION_MADE,
    });
    const madeId = await ctx.db.insert("onboardingVersions", {
      taskId,
      number: 1,
      title: "Example task",
      bucket: kind === "video" ? "resources" : "signing",
      file: { key: "example-key", sha256: "0".repeat(64), bytes: 1 },
      createdBy: userId,
      createdAt: VERSION_MADE,
    });
    return await ctx.db.insert("onboardingAssignments", {
      userId,
      taskId,
      versionId: madeId,
      kind,
      order: 0,
      assignedBy: userId,
      assignedAt: VERSION_MADE,
      state: "open",
      ...extra,
    });
  });
}

const NOT_OPEN = "That task is not open for you.";

/** The ways a task is not the caller's to finish as a video. */
async function notTheirs(t: T, meId: Id<"adminUsers">) {
  const other = await person(t, "manager");
  const gone = await assign(t, meId);
  await t.run(async (ctx) => ctx.db.delete(gone));
  const by = other.id;
  return {
    "someone else's": await assign(t, other.id),
    done: await assign(t, meId, "video", { state: "done", finishedAt: NOW }),
    waived: await assign(t, meId, "video", {
      state: "waived",
      ended: { by, at: NOW, reason: "Example reason" },
    }),
    "another kind": await assign(t, meId, "sign"),
    "not there": gone,
  };
}

describe("ownOpenAssignment", () => {
  test("gives the caller their own open task and its version", async () => {
    const t = setup();
    const me = await person(t, "employee");
    const id = await assign(t, me.id);
    await t.run(async (ctx) => {
      const got = await ownOpenAssignment(ctx, me.token, id, "video");
      expect(got.access.user._id).toBe(me.id);
      expect(got.assignment._id).toBe(id);
      expect(got.version._id).toBe(got.assignment.versionId);
    });
  });

  test("says the same for someone else's, ended, another kind and missing", async () => {
    const t = setup();
    const me = await person(t, "employee");
    for (const [why, id] of Object.entries(await notTheirs(t, me.id))) {
      const error = await t
        .run((ctx) => ownOpenAssignment(ctx, me.token, id, "video"))
        .catch((e) => e);
      expect(error.data, why).toBe(NOT_OPEN);
    }
  });

  test("refuses somebody signed out, and somebody deactivated", async () => {
    const t = setup();
    const me = await person(t, "employee");
    const id = await assign(t, me.id);
    const open = () =>
      t.run(async (ctx) => {
        const own = await ownOpenAssignment(ctx, me.token, id, "video");
        return own.assignment._id;
      });

    await t.run((ctx) => ctx.db.patch(me.id, { status: "deactivated" }));
    await expect(open()).rejects.toThrow("Not signed in.");

    await t.run((ctx) => ctx.db.patch(me.id, { status: "active" }));
    await expect(open()).resolves.toBe(id);
    await t.mutation(api.auth.logout, { token: me.token });
    await expect(open()).rejects.toThrow("Not signed in.");
  });
});

describe("finishAssignment", () => {
  const audit = (t: T) =>
    t.run((ctx) =>
      ctx.db
        .query("auditLog")
        .withIndex("by_action", (q) => q.eq("action", "onboarding.finished"))
        .collect(),
    );

  test("marks it done at server time, with one audit row and no file keys", async () => {
    const t = setup();
    const me = await person(t, "employee");
    // Somebody else gave it, so the row can't name them by mistake.
    const giver = await person(t, "hr");
    const id = await assign(t, me.id, "sign", { assignedBy: giver.id });
    // The test database nudges the clock on by a millisecond for each row.
    const later = NOW + HOUR;
    vi.setSystemTime(later);
    await t.run(async (ctx) => {
      const own = await ownOpenAssignment(ctx, me.token, id, "sign");
      await finishAssignment(ctx, own.access, own.assignment, "sign");
    });

    const row = (await t.run((ctx) => ctx.db.get(id)))!;
    expect(row.state).toBe("done");
    expect(row.finishedAt).toBeGreaterThanOrEqual(later);
    expect(row.finishedAt).toBeLessThan(later + 1000);
    expect(row.ended).toBeUndefined();

    const rows = await audit(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: me.id, targetId: me.id });
    // The whole of it, so a key added to it later fails here.
    expect(rows[0]?.after).toEqual({
      assignmentId: id,
      taskId: row.taskId,
      versionId: row.versionId,
    });
  });

  test("refuses the same ones when it is called directly, and writes nothing", async () => {
    const t = setup();
    const me = await person(t, "employee");
    for (const [why, id] of Object.entries(await notTheirs(t, me.id))) {
      const before = await t.run((ctx) => ctx.db.get(id));
      const error = await t
        .run(async (ctx) => {
          const access = await requireSession(ctx, me.token);
          // What a caller could pass: a copy that says all is well.
          const claimed = {
            ...before,
            _id: id,
            userId: me.id,
            state: "open",
            kind: "video",
          } as Assignment;
          await finishAssignment(ctx, access, claimed, "video");
        })
        .catch((e) => e);
      expect(error.data, why).toBe(NOT_OPEN);
      expect(await t.run((ctx) => ctx.db.get(id)), why).toEqual(before);
    }
    expect(await audit(t)).toEqual([]);
  });

  test("the second of two finishes in one mutation is refused", async () => {
    const t = setup();
    const me = await person(t, "employee");
    const id = await assign(t, me.id);
    await t.run(async (ctx) => {
      const own = await ownOpenAssignment(ctx, me.token, id, "video");
      await finishAssignment(ctx, own.access, own.assignment, "video");
      await expect(
        finishAssignment(ctx, own.access, own.assignment, "video"),
      ).rejects.toThrow(NOT_OPEN);
    });
    expect(await audit(t)).toHaveLength(1);
  });
});

describe("people and settings from before onboarding", () => {
  test("a person with no work type signs in and is let through both gates", async () => {
    const t = setup();
    const me = await person(t, "employee");
    await t.run(async (ctx) => {
      for (const gate of [requireSession, requireSessionEvenLocked]) {
        const access = await gate(ctx, me.token);
        expect(access.user._id).toBe(me.id);
        expect(access.user.workType).toBeUndefined();
      }
    });
  });

  test("both gates refuse an account with no role in the same words", async () => {
    const t = setup();
    const me = await person(t, "employee");
    await t.run((ctx) => ctx.db.patch(me.id, { role: undefined }));
    for (const gate of [requireSession, requireSessionEvenLocked]) {
      await expect(
        t.run(async (ctx) => (await gate(ctx, me.token)).role),
      ).rejects.toThrow(NO_ROLE_MESSAGE);
    }
  });

  test("a settings row with no lock in it is still read", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    await t.run(async (ctx) => {
      await ctx.db.insert("shopSettings", {
        key: LABOR_RATE_KEY,
        numberValue: 123,
        updatedAt: VERSION_MADE,
      });
      // Nothing writes this row any more, but one may still be stored.
      await ctx.db.insert("shopSettings", {
        key: "onboardingDay",
        onboardingDay: "2027-03-10",
        updatedAt: VERSION_MADE,
      });
    });
    const { token } = owner;
    expect(await t.query(api.settings.getLaborRateAdmin, { token })).toBe(123);
    expect(await t.query(api.settings.getProposalDefaults, { token })).toEqual(
      BUILT_IN_DEFAULTS,
    );
  });
});

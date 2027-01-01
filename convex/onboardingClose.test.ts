import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import { finishAssignment, type TaskKind } from "./lib/onboarding";
import { makeTask, type TaskFiles } from "./lib/onboardingCatalog";
import {
  type MayClose,
  mayClose,
  mayDecideRefusal,
  requireMayEndFor,
} from "./lib/onboardingClose";
import { ROLES } from "./lib/permissions";
import {
  person,
  saveDocument,
  saveDocumentVersion,
  saveGiven,
  setup,
  type T,
} from "./testing.setup";

const NO_ACCESS = "You do not have access to that.";
const OWN = "You can't close your own task.";
const OWNER_DECIDES =
  "Only the owner can close this one, because it was refused before.";
const ENDED = "That task has already ended.";
const SAY_WHY = "Say why this task is waived (a reason is required).";
const TOO_LONG = "Keep the reason to 500 characters or fewer.";
const NUMBER =
  "This looks like a Social Security, tax or card number. Take it out, then send again.";
const REASON = "Did this at the other shop";
/** Closing a document to sign is in paperClosing.test.ts. */
const KINDS = ["video", "acknowledge"] as const;
const MANAGERS = ["hr", "owner", "developer"] as const;

type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;
type AssignmentId = Id<"onboardingAssignments">;
type Signed = { id: UserId; token: string };

const filesFor = (kind: TaskKind): TaskFiles => {
  const pin = (key: string) => ({ key, sha256: "a".repeat(64), bytes: 1 });
  return kind === "video"
    ? {
        bucket: "resources",
        file: pin("video"),
        captions: pin("captions"),
        cover: pin("cover"),
        seconds: 60,
      }
    : { bucket: "signing", file: pin("page") };
};

let t: T;
let by: Record<(typeof MANAGERS)[number], Signed>;
let worker: Signed;
beforeEach(async () => {
  t = setup();
  by = {
    hr: await person(t, "hr"),
    owner: await person(t, "owner"),
    developer: await person(t, "developer"),
  };
  worker = await person(t, "employee");
  vi.stubEnv("ADMIN_OWNER_ID", by.owner.id);
});
afterEach(() => vi.unstubAllEnvs());

const account = (fields: Partial<Doc<"adminUsers">>) =>
  t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      email: `someone-${Math.random()}@example.com`,
      status: "active",
      createdAt: 1,
      ...fields,
    }),
  );

const make = (kind: TaskKind = "acknowledge"): Promise<TaskId> =>
  t.run(async (ctx) => {
    const task = { title: `Example ${kind}`, files: filesFor(kind) };
    if (kind === "sign" || kind === "acknowledge") {
      const document = { ...task, kind, audience: "both" } as const;
      return saveDocument(ctx, by.developer.id, document);
    }
    const access = await requireSession(ctx, by.developer.token);
    return makeTask(ctx, access, { ...task, kind, audience: undefined });
  });
const publish = (taskId: TaskId) =>
  t.run((ctx) =>
    saveDocumentVersion(ctx, by.developer.id, taskId, {
      title: "Example, next one",
      files: filesFor("sign"),
    }),
  );
/** A new open assignment of a document's current version. */
const give = (taskId: TaskId, userId = worker.id): Promise<AssignmentId> =>
  t.run((ctx) => saveGiven(ctx, by.developer.id, userId, taskId));

/** The same for a video. */
const giveVideo = (taskId: TaskId, userId = worker.id): Promise<AssignmentId> =>
  t.run(async (ctx) => {
    const versionId = (await ctx.db.get(taskId))?.currentVersion;
    if (!versionId) throw new Error("No version");
    return await ctx.db.insert("onboardingAssignments", {
      userId,
      taskId,
      versionId,
      kind: "video",
      order: 1,
      assignedBy: by.developer.id,
      assignedAt: 1,
      state: "open",
    });
  });

const close = (token: string, assignmentId: AssignmentId, reason = REASON) =>
  t.mutation(api.onboarding.closeTask, { token, assignmentId, reason });
const patch = (
  id: AssignmentId,
  fields: Partial<Doc<"onboardingAssignments">>,
) => t.run((ctx) => ctx.db.patch(id, fields));
/** A refusal, put in by hand: no public function records one. */
const refuse = (id: AssignmentId, at = 5) =>
  patch(id, {
    refusal: {
      by: by.hr.id,
      at,
      givenOn: 4,
      how: "paper",
      witness: { name: "Sam Example" },
    },
  });
const sign = (id: AssignmentId) =>
  t.run(async (ctx) => {
    const row = await ctx.db.get(id);
    if (!row) throw new Error("No such assignment");
    const access = await requireSession(ctx, worker.token);
    await finishAssignment(ctx, access, row, row.kind);
  });
/** What the rule says, without closing anything. */
const answer = (token: string, id: AssignmentId): Promise<MayClose> =>
  t.run(async (ctx) => {
    const row = await ctx.db.get(id);
    if (!row) throw new Error("No such assignment");
    return mayClose(ctx, await requireSession(ctx, token), row);
  });

/** Everything closing a task could change. */
const stored = () =>
  t.run(async (ctx) => ({
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    versions: await ctx.db.query("onboardingVersions").collect(),
    watches: await ctx.db.query("onboardingWatches").collect(),
    audit: await ctx.db.query("auditLog").collect(),
  }));
const closings = async () =>
  (await stored()).audit.filter((row) => row.action === "onboarding.waived");
const assignment = (id: AssignmentId) => t.run((ctx) => ctx.db.get(id));

/** Refused with exactly this, and nothing at all is different after it. */
async function refused(call: () => Promise<unknown>, message: string) {
  const before = await stored();
  await expect(call()).rejects.toMatchObject({ data: message });
  expect(await stored()).toEqual(before);
}

describe("who can close somebody's task", () => {
  test.each(
    MANAGERS.flatMap((role) => KINDS.map((kind) => [role, kind] as const)),
  )("%s closes one of kind %s of somebody below them", async (role, kind) => {
    const taskId = await make(kind);
    const id = await (kind === "video" ? giveVideo : give)(taskId);
    const open = await assignment(id);
    const from = Date.now();
    expect(await close(by[role].token, id, `  ${REASON} `)).toBeNull();

    const closed = await assignment(id);
    expect(closed).toEqual({
      ...open,
      state: "waived",
      ended: { by: by[role].id, at: expect.any(Number), reason: REASON },
    });
    expect(closed?.ended?.at).toBeGreaterThanOrEqual(from);
    // The test database can be a few milliseconds ahead of the clock.
    expect(closed?.ended?.at).toBeLessThan(from + 60_000);
    // Field for field: another field would show here too.
    expect(await closings()).toEqual([
      {
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        at: expect.any(Number),
        actorId: by[role].id,
        action: "onboarding.waived",
        targetId: worker.id,
        reason: REASON,
        after: {
          assignmentId: id,
          taskId: open?.taskId,
          versionId: open?.versionId,
        },
      },
    ]);
  });

  test("also a retired task, a document that no longer fits, and one of an account that is off", async () => {
    const [retired, misfit, off] = [
      await make(),
      await make("acknowledge"),
      await make("video"),
    ];
    const gone = await account({ role: "employee" });
    const ids = [
      await give(retired),
      await give(misfit),
      await giveVideo(off, gone),
    ];
    await t.mutation(api.onboarding.retireTask, {
      token: by.hr.token,
      taskId: retired,
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(misfit, { audience: "contractor" });
      await ctx.db.patch(worker.id, { workType: "employee" });
      await ctx.db.patch(gone, { status: "deactivated" });
    });
    for (const id of ids) {
      await close(by.hr.token, id);
      expect(await assignment(id)).toMatchObject({ state: "waived" });
    }
  });

  test("everyone else gets one and the same refusal", async () => {
    const manager = await person(t, "manager");
    const taskId = await make();
    const id = await give(taskId);
    const theirs = await give(taskId, manager.id);
    const otherHr = await give(taskId, await account({ role: "hr" }));
    const owners = await give(taskId, by.owner.id);
    const otherOwner = await give(taskId, await account({ role: "owner" }));
    const developers = await give(taskId, by.developer.id);
    const leaver = await account({ role: "employee" });
    const orphan = await give(taskId, leaver);
    const missing = await give(taskId, await account({ role: "employee" }));
    await t.run(async (ctx) => {
      await ctx.db.delete(leaver);
      await ctx.db.delete(missing);
    });
    // Whatever else is wrong with a task, only this refusal is given.
    for (const one of [otherHr, theirs, otherOwner, orphan]) {
      await refuse(one);
      await patch(one, { state: "waived" });
    }
    const calls: [string, AssignmentId][] = [
      [worker.token, id],
      [manager.token, id],
      // No permission comes before "your own".
      [worker.token, id],
      [manager.token, theirs],
      [by.hr.token, otherHr],
      [by.hr.token, owners],
      [by.owner.token, otherOwner],
      [by.owner.token, developers],
      ...MANAGERS.flatMap((role): [string, AssignmentId][] => [
        [by[role].token, orphan],
        [by[role].token, missing],
      ]),
    ];
    for (const [token, one] of calls) {
      for (const reason of [REASON, "", "123-45-6789"]) {
        await refused(() => close(token, one, reason), NO_ACCESS);
      }
    }
  });

  test("somebody whose permission was taken away can't, and gets that refusal for their own task too", async () => {
    const taskId = await make();
    const [id, own] = [await give(taskId), await give(taskId, by.hr.id)];
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        userId: by.hr.id,
        permission: "onboarding.manage",
        effect: "deny",
        reason: "test",
        grantedBy: by.owner.id,
        createdAt: 1,
      }),
    );
    await refused(() => close(by.hr.token, id), NO_ACCESS);
    await refused(() => close(by.hr.token, own), NO_ACCESS);
    // The helper asks for the permission itself.
    await refused(() => mayEnd(by.hr.token, id), NO_ACCESS);
    await close(by.owner.token, id);
  });

  test.each(MANAGERS)("%s can't close their own task", async (role) => {
    const id = await give(await make(), by[role].id);
    const call = () => close(by[role].token, id);
    await refused(call, OWN);
    await refuse(id);
    await refused(call, OWN);
    expect(await answer(by[role].token, id)).toEqual({
      may: false,
      cause: "own",
    });
    await patch(id, { state: "done", finishedAt: 6 });
    await refused(call, OWN);
  });
});

const mayEnd = (token: string, id: AssignmentId) =>
  t.run(async (ctx) => {
    const row = await ctx.db.get(id);
    if (!row) throw new Error("No such assignment");
    await requireMayEndFor(ctx, await requireSession(ctx, token), row);
  });

describe("after a refusal", () => {
  test("only an owner decides", async () => {
    // The same account each time, and it is the one in the setting.
    const user = await t.run((ctx) => ctx.db.get(by.owner.id));
    if (!user) throw new Error("No such account");
    expect(ROLES.filter((role) => mayDecideRefusal({ user, role }))).toEqual([
      "owner",
    ]);
  });

  /** A second owner, set up through the invite link. */
  const secondOwner = async (): Promise<Signed> => {
    const email = "second-owner@example.com";
    const password = "a-long-enough-password";
    const { userId, link } = await t.mutation(internal.people.prepareInvite, {
      token: by.developer.token,
      email,
      name: "Second Owner",
      role: "owner",
    });
    const invite = new URL(link).searchParams.get("token") ?? "";
    await t.mutation(api.auth.setPassword, { token: invite, password });
    const { token } = await t.mutation(api.auth.login, { email, password });
    if (!token) throw new Error("Not signed in");
    return { id: userId, token };
  };
  /** Two open tasks: one refused, one refused the time before. */
  const refusedTasks = async () => {
    const [now, taskId] = [await give(await make()), await make()];
    await refuse(now);
    const first = await give(taskId);
    await refuse(first);
    await sign(first);
    return [
      { id: now, why: "refused" },
      { id: await give(taskId), why: "refusedEarlier" },
    ];
  };
  /** Neither the rule, the helper nor closing lets them, and nothing is saved. */
  const cannotClose = async (token: string, id: AssignmentId, why: string) => {
    const before = await stored();
    expect(await answer(token, id)).toEqual({
      may: false,
      cause: "ownerDecides",
      why,
      at: 5,
    });
    expect(await stored()).toEqual(before);
    await refused(() => mayEnd(token, id), OWNER_DECIDES);
    await refused(() => close(token, id), OWNER_DECIDES);
  };

  test("another owner can't close it, and the one in the setting can", async () => {
    const other = await secondOwner();
    for (const { id, why } of await refusedTasks()) {
      await cannotClose(other.token, id, why);
      expect(await answer(by.owner.token, id)).toEqual({ may: true });
      await mayEnd(by.owner.token, id);
      await close(by.owner.token, id);
      expect(await assignment(id)).toMatchObject({ state: "waived" });
    }
    // One that was never refused is still any owner's to close.
    const plain = await give(await make());
    await close(other.token, plain);
    expect(await assignment(plain)).toMatchObject({ state: "waived" });
  });

  test.each<[string, () => string | undefined]>([
    ["missing", () => undefined],
    ["empty", () => ""],
    ["the owner's email address", () => "owner@example.com"],
    ["a developer's id", () => by.developer.id],
  ])("nobody can close it while the setting is %s", async (_, value) => {
    vi.stubEnv("ADMIN_OWNER_ID", value());
    for (const { id, why } of await refusedTasks()) {
      for (const role of MANAGERS) await cannotClose(by[role].token, id, why);
    }
    // Everything else about closing stays as it was.
    for (const role of MANAGERS) {
      const plain = await give(await make());
      await close(by[role].token, plain);
      expect(await assignment(plain)).toMatchObject({ state: "waived" });
    }
  });

  test("HR and a developer can't close it, and the owner can", async () => {
    const id = await give(await make());
    await refuse(id);
    for (const reason of [REASON, "", "123-45-6789"]) {
      await refused(() => close(by.hr.token, id, reason), OWNER_DECIDES);
      await refused(() => close(by.developer.token, id, reason), OWNER_DECIDES);
    }
    const { refusal } = (await assignment(id)) ?? {};
    await close(by.owner.token, id);
    expect(await assignment(id)).toMatchObject({ state: "waived", refusal });
    // Already ended comes after it.
    await refused(() => close(by.hr.token, id), OWNER_DECIDES);
    await refused(() => close(by.owner.token, id), ENDED);
  });

  test("they can still finish it themselves", async () => {
    const id = await give(await make());
    await refuse(id);
    await refused(() => close(by.hr.token, id), OWNER_DECIDES);
    await sign(id);
    expect(await assignment(id)).toMatchObject({ state: "done" });
  });

  /** Each gives the task again after a refusal, and returns the open one. */
  const again: Record<string, (id: TaskId) => Promise<AssignmentId>> = {
    "the same version": async (taskId) => {
      const first = await give(taskId);
      await refuse(first);
      await close(by.owner.token, first);
      return give(taskId);
    },
    "a newer version": async (taskId) => {
      const first = await give(taskId);
      await refuse(first);
      await close(by.owner.token, first);
      await publish(taskId);
      return give(taskId);
    },
    "two back, with a signed one in between": async (taskId) => {
      const first = await give(taskId);
      await refuse(first);
      await close(by.owner.token, first);
      await sign(await give(taskId));
      return give(taskId);
    },
    "refused, then signed after all": async (taskId) => {
      const first = await give(taskId);
      await refuse(first);
      await sign(first);
      return give(taskId);
    },
  };
  test.each(Object.entries(again))(
    "it still counts when the task is given again: %s",
    async (_, giveAgain) => {
      const taskId = await make();
      const id = await giveAgain(taskId);
      expect(await assignment(id)).not.toHaveProperty("refusal");
      await refused(() => close(by.hr.token, id), OWNER_DECIDES);
      await refused(() => close(by.developer.token, id), OWNER_DECIDES);
      expect(await answer(by.hr.token, id)).toEqual({
        may: false,
        cause: "ownerDecides",
        why: "refusedEarlier",
        at: 5,
      });
      await close(by.owner.token, id);
      expect(await assignment(id)).toMatchObject({ state: "waived" });
    },
  );

  test("the date is this task's own refusal, or else the newest earlier one", async () => {
    const taskId = await make();
    const ids: AssignmentId[] = [];
    for (const at of [30, 70, 50]) {
      const id = await give(taskId);
      await refuse(id, at);
      await sign(id);
      ids.push(id);
    }
    const id = await give(taskId);
    expect(await answer(by.hr.token, id)).toMatchObject({
      why: "refusedEarlier",
      at: 70,
    });
    await refuse(id, 60);
    expect(await answer(by.hr.token, id)).toMatchObject({
      why: "refused",
      at: 60,
    });
  });

  test("another person's refusal and one of another task change nothing", async () => {
    const [taskId, other] = [await make(), await make()];
    const id = await give(taskId);
    await refuse(await give(taskId, await account({ role: "employee" })));
    await refuse(await give(other));
    await close(by.hr.token, id);
    expect(await assignment(id)).toMatchObject({ state: "waived" });
  });

  test("the helper counts a refusal on a later assignment, and doesn't mind an ended one", async () => {
    const taskId = await make();
    const first = await give(taskId);
    await sign(first);
    await mayEnd(by.hr.token, first);
    const second = await give(taskId);
    await refuse(second);
    await refused(() => mayEnd(by.hr.token, first), OWNER_DECIDES);
    await mayEnd(by.owner.token, first);
  });
});

describe("after I don't want to sign", () => {
  const WONT_SIGN =
    "Only the owner can close this one, because they said they don't want to sign it.";
  const say = (
    assignmentId: AssignmentId,
    kind: "broken" | "wontSign" = "wontSign",
  ) =>
    t.mutation(api.onboardingMessages.send, {
      token: worker.token,
      assignmentId,
      kind,
    });
  /** Marks everything they sent as handled, saved by hand. */
  const handleAll = () =>
    t.run(async (ctx) => {
      for (const { _id } of await ctx.db
        .query("onboardingMessages")
        .collect()) {
        await ctx.db.patch(_id, { handledAt: 9, handledBy: by.hr.id });
      }
    });

  test("only the owner can close it, also once the message was handled", async () => {
    const id = await give(await make());
    await say(id);
    await refused(() => close(by.hr.token, id), WONT_SIGN);
    await handleAll();
    await refused(() => close(by.hr.token, id), WONT_SIGN);
    await refused(() => close(by.developer.token, id), WONT_SIGN);
    expect(await answer(by.hr.token, id)).toEqual({
      may: false,
      cause: "ownerDecides",
      why: "wontSign",
      at: expect.any(Number),
    });
    await close(by.owner.token, id);
    expect(await assignment(id)).toMatchObject({ state: "waived" });
  });

  /** Three open tasks: said about this one, the same and handled, and said the
   * time before. */
  const unwanted = async () => {
    const [handled, taskId] = [await give(await make()), await make()];
    await say(handled);
    await handleAll();
    const now = await give(await make());
    await say(now);
    const first = await give(taskId);
    await say(first);
    await sign(first);
    return [
      { id: now, why: "wontSign" },
      { id: handled, why: "wontSign" },
      { id: await give(taskId), why: "wontSignEarlier" },
    ];
  };
  /** Neither the rule, the helper nor closing lets them, and nothing is saved. */
  const cannotClose = async (token: string, id: AssignmentId, why: string) => {
    expect(await answer(token, id)).toEqual({
      may: false,
      cause: "ownerDecides",
      why,
      at: expect.any(Number),
    });
    await refused(() => mayEnd(token, id), WONT_SIGN);
    await refused(() => close(token, id), WONT_SIGN);
  };

  test("another owner can't close it, and the one in the setting can", async () => {
    const other = await person(t, "manager");
    await t.run((ctx) => ctx.db.patch(other.id, { role: "owner" }));
    for (const { id, why } of await unwanted()) {
      await cannotClose(other.token, id, why);
      expect(await answer(by.owner.token, id)).toEqual({ may: true });
      await mayEnd(by.owner.token, id);
      await close(by.owner.token, id);
      expect(await assignment(id)).toMatchObject({ state: "waived" });
    }
    // They are an owner: they can close one nobody said that about.
    const plain = await give(await make());
    await close(other.token, plain);
    expect(await assignment(plain)).toMatchObject({ state: "waived" });
  });

  test.each([
    ["missing", undefined],
    ["empty", ""],
  ])("nobody can close it while the setting is %s", async (_, value) => {
    vi.stubEnv("ADMIN_OWNER_ID", value);
    for (const { id, why } of await unwanted()) {
      for (const role of MANAGERS) await cannotClose(by[role].token, id, why);
    }
  });

  test("the person can still sign", async () => {
    const id = await give(await make());
    await say(id);
    await sign(id);
    expect(await assignment(id)).toMatchObject({ state: "done" });
  });

  test.each([false, true])(
    "it still counts when the task is given again, in a newer version too (handled: %s)",
    async (handled) => {
      const taskId = await make();
      const first = await give(taskId);
      await say(first);
      if (handled) await handleAll();
      await close(by.owner.token, first);
      const second = await give(taskId);
      await refused(() => close(by.hr.token, second), WONT_SIGN);
      await sign(second);
      await publish(taskId);
      const third = await give(taskId);
      await refused(() => close(by.hr.token, third), WONT_SIGN);
      expect(await answer(by.hr.token, third)).toMatchObject({
        why: "wontSignEarlier",
      });
      await close(by.owner.token, third);
    },
  );

  test("a recorded refusal is named before it", async () => {
    const id = await give(await make());
    await say(id);
    await refuse(id, 60);
    expect(await answer(by.hr.token, id)).toMatchObject({
      why: "refused",
      at: 60,
    });
  });

  test("a refusal from before is named before it too", async () => {
    const taskId = await make();
    const first = await give(taskId);
    await refuse(first, 60);
    await sign(first);
    const id = await give(taskId);
    await say(id);
    expect(await answer(by.hr.token, id)).toMatchObject({
      why: "refusedEarlier",
      at: 60,
    });
  });

  test("other messages, other tasks and other people's change nothing", async () => {
    const taskId = await make();
    const theirs = await give(taskId, await account({ role: "employee" }));
    const [id, other] = [await give(taskId), await give(await make())];
    await say(id, "broken");
    await say(other);
    await close(by.hr.token, id);
    await close(by.hr.token, theirs);
    await refused(() => close(by.hr.token, other), WONT_SIGN);
  });
});

test("the rule's answer is what closing then really does", async () => {
  const no = (cause: "own" | "rank"): MayClose => ({ may: false, cause });
  const yes: MayClose = { may: true };
  const ask = (why: "refused" | "refusedEarlier"): MayClose => ({
    may: false,
    cause: "ownerDecides",
    why,
    at: 5,
  });
  const expected: Record<(typeof MANAGERS)[number], MayClose[]> = {
    hr: [no("own"), yes, ask("refused"), ask("refusedEarlier"), no("rank")],
    owner: [no("own"), yes, yes, yes, no("rank")],
    developer: [no("own"), yes, ask("refused"), ask("refusedEarlier"), yes],
  };
  const does = (rule: MayClose) => {
    if (rule.may) return null;
    return {
      signing: NO_ACCESS,
      own: OWN,
      rank: NO_ACCESS,
      ownerDecides: OWNER_DECIDES,
    }[rule.cause];
  };
  const otherOwner = await account({ role: "owner" });
  for (const role of MANAGERS) {
    const { id: viewer, token } = by[role];
    const [plain, refusedNow, earlier] = [
      await make(),
      await make(),
      await make(),
    ];
    const first = await give(earlier);
    await refuse(first);
    await sign(first);
    const now = await give(refusedNow);
    await refuse(now);
    const cases = [
      await give(plain, viewer),
      await give(plain),
      now,
      await give(earlier),
      await give(plain, otherOwner),
    ];
    for (const [i, id] of cases.entries()) {
      const rule = await answer(token, id);
      expect(rule, `${role}, case ${i}`).toEqual(expected[role][i]);
      const message = does(rule);
      if (message) await refused(() => close(token, id), message);
      else expect(await close(token, id)).toBeNull();
    }
  }
});

describe("the reason", () => {
  test("has to say something, in at most 500 characters", async () => {
    const id = await give(await make());
    const { token } = by.hr;
    const missing = { token, assignmentId: id } as unknown as Parameters<
      typeof t.mutation<typeof api.onboarding.closeTask>
    >[1];
    const before = await stored();
    await expect(t.mutation(api.onboarding.closeTask, missing)).rejects.toThrow(
      /reason/,
    );
    expect(await stored()).toEqual(before);
    for (const reason of ["", "   ", "....", "ab"]) {
      await refused(() => close(token, id, reason), SAY_WHY);
    }
    await refused(() => close(token, id, "a".repeat(501)), TOO_LONG);
    await close(token, id, "a".repeat(500));
    expect((await closings())[0]?.reason).toBe("a".repeat(500));
  });

  test("a private number in it is refused, and is in no row, error or log", async () => {
    const id = await give(await make());
    const logs = (["log", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level),
    );
    for (const number of [
      "123-45-6789",
      "12-3456789",
      "4111 1111 1111 1111",
      "4111111111111111",
      "4000 0000 0004 2012 - 12-26",
    ]) {
      const call = () => close(by.hr.token, id, `Gave us ${number} today`);
      await refused(call, NUMBER);
      const error = await call().catch((thrown: Error) => thrown);
      expect(`${error} ${JSON.stringify(error)}`).not.toContain(number);
      expect(JSON.stringify(await stored())).not.toContain(number);
      expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(
        number,
      );
    }
    for (const log of logs) log.mockRestore();
    await close(by.hr.token, id, "Order 12345678, call 555-010-1234");
    expect((await closings())[0]?.reason).toBe(
      "Order 12345678, call 555-010-1234",
    );
  });

  test("nine digits in a row are refused anywhere in it and nothing is saved, but not eight or ten", async () => {
    const id = await give(await make());
    const before = await stored();
    for (const reason of [
      "123456789 is theirs",
      "Gave us 123456789 today",
      "They gave us 123456789",
      "They gave us 12345\u200b6789.",
    ]) {
      const call = () => close(by.hr.token, id, reason);
      await refused(call, NUMBER);
      const error = await call().catch((thrown: Error) => thrown);
      expect(`${error} ${JSON.stringify(error)}`).not.toMatch(/\d/);
      expect(await stored(), reason).toEqual(before);
      expect(await closings()).toEqual([]);
    }
    for (const reason of ["Order 12345678", "Call 5550101234"]) {
      await close(by.hr.token, await give(await make()), reason);
      expect((await closings()).at(-1)?.reason).toBe(reason);
    }
  });

  test("more ways to write a private number are refused as a reason and nothing is saved", async () => {
    const id = await give(await make());
    const before = await stored();
    for (const number of [
      "123456789\u00b2",
      "123-45-6789\u00b2",
      "123456789\u00bd",
      "12345\u00016789",
      "123\u0001-45-6789",
      "123-45-678\u2079 5",
      "12345678\u2079 5",
      "123-45-6789\u00015",
      "123456789\u00015",
      "123-45-6789\u0663",
      "123456789\u0663",
      "\u0663123456789",
    ]) {
      const call = () => close(by.hr.token, id, `They gave us ${number}`);
      await refused(call, NUMBER);
      const error = await call().catch((thrown: Error) => thrown);
      expect(`${error} ${JSON.stringify(error)}`).not.toMatch(/\d/);
      expect(await stored(), number).toEqual(before);
    }
    expect(await closings()).toEqual([]);
    const reason = "The 5\u00bd x 6\u00bc in plate is done";
    await close(by.hr.token, id, reason);
    expect((await closings()).at(-1)?.reason).toBe(reason);
  });

  test("the person sees who closed it and when, never the reason, and no history shows it", async () => {
    const taskId = await make();
    const id = await give(taskId);
    await close(by.hr.token, id);
    const shown = await t.query(api.onboarding.mine, { token: worker.token });
    const row = await assignment(id);
    expect(shown.tasks).toEqual([
      {
        assignmentId: id,
        kind: "acknowledge",
        title: "Example acknowledge",
        required: true,
        state: "waived",
        givenAt: row?.assignedAt,
        closedAt: row?.ended?.at,
        closedBy: "hr",
        misfit: null,
        act: null,
        seconds: null,
        secondsLeft: null,
        askedAgain: null,
        sent: [],
      },
    ]);
    expect(JSON.stringify(shown)).not.toContain(REASON);

    const customerId = await t.run((ctx) =>
      ctx.db.insert("customers", {
        kind: "company",
        name: "Example Co",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const { token } = by.developer;
    const history = (record: { kind: "customer"; id: Id<"customers"> }) =>
      t.query(api.history.list, { token, record });
    expect(await history({ kind: "customer", id: customerId })).toEqual({
      rows: [],
      more: false,
    });
    // An assignment, a task or a person is no record that has a history.
    for (const other of [id, taskId, worker.id]) {
      const asked = other as string as Id<"customers">;
      await expect(history({ kind: "customer", id: asked })).rejects.toThrow();
    }
  });
});

describe("once it has ended", () => {
  test("it can't be closed again, or closed after they finished it", async () => {
    const taskId = await make();
    const closed = await give(taskId);
    await close(by.hr.token, closed);
    await refused(() => close(by.hr.token, closed), ENDED);
    await refused(() => close(by.owner.token, closed), ENDED);
    expect(await closings()).toHaveLength(1);

    const done = await give(taskId);
    await sign(done);
    await refused(() => close(by.hr.token, done), ENDED);
    expect(await closings()).toHaveLength(1);
  });

  test("a task that was closed can be given again", async () => {
    const taskId = await make("acknowledge");
    const id = await give(taskId);
    await close(by.hr.token, id);
    const old = await assignment(id);
    expect(
      await t.mutation(api.onboarding.assign, {
        token: by.hr.token,
        userId: worker.id,
        taskIds: [taskId],
      }),
    ).toEqual({ given: 1 });
    const { assignments } = await stored();
    expect(assignments).toHaveLength(2);
    expect(assignments[0]).toEqual(old);
    expect(assignments[1]).toMatchObject({ taskId, state: "open" });
  });

  test("a closed video takes no more progress", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const taskId = await make("video");
      const id = await giveVideo(taskId);
      const versionId = (await assignment(id))?.versionId;
      if (!versionId) throw new Error("No version");
      await t.run(async (ctx) => {
        const version = await ctx.db.get(versionId);
        await ctx.db.insert("onboardingFiles", {
          key: version?.file.key ?? "",
          state: "ready",
          etag: "0123456789abcdef",
          size: 1,
          lengthMs: 60_000,
        });
      });
      await patch(id, { startedAt: 1 });
      const own = { token: worker.token, assignmentId: id };
      const { play } = await t.mutation(api.onboardingVideos.start, own);
      const report = (n: number, positionMs: number) =>
        t.mutation(api.onboardingVideos.report, {
          ...own,
          play,
          report: n,
          positionMs,
        });
      vi.setSystemTime(Date.now() + 30_000);
      expect(await report(1, 30_000)).toMatchObject({ state: "saved" });
      await close(by.hr.token, id);

      const NOT_OPEN = "That task is not open for you.";
      vi.setSystemTime(Date.now() + 60_000);
      await refused(() => report(2, 60_000), NOT_OPEN);
      await refused(
        () => t.mutation(api.onboardingVideos.start, own),
        NOT_OPEN,
      );
      await refused(() => sign(id), NOT_OPEN);
    } finally {
      vi.useRealTimers();
    }
  });
});

import type { FunctionArgs } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { Audience, TaskKind } from "./lib/onboarding";
import { ARGS_REFUSED } from "./lib/server";
import * as paperGiving from "./paperGiving";
import {
  approvedConsent,
  argsOf,
  person,
  saveDocument,
  saveDocumentVersion,
  saveGiven,
  setup,
  type T,
} from "./testing.setup";

type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;
type Signed = { id: UserId; token: string };
type Person = Partial<Doc<"adminUsers">>;

const NOW = Date.UTC(2027, 0, 12, 15);
/** The test clock moves on by a millisecond for each thing saved. */
const NEARLY_NOW = expect.closeTo(NOW, -2);
const MADE = Date.UTC(2027, 0, 4, 9);
const PASSWORD = "a-long-enough-password";
const NO_ACCESS = "You do not have access to that.";
const NOT_THIS_PERSON =
  "This document can only go to an active account that's marked as a contractor.";
const NOT_NOW = "Example paper can't be given right now.";
const NOT_CLOSED = "Example paper can be given again only after it was closed.";
const OWNER_DECIDES = "Only the owner can give this one again.";
const IS_OPEN = "Example paper is already open for this person.";
const NOT_A_PAPER = "Only a document to sign is given this way.";

let t: T;
/** The two accounts that run signing. */
let owner: Signed;
let developer: Signed;
/** A contractor, as they have to be. */
let worker: UserId;
let paper: TaskId;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  t = setup();
  owner = await person(t, "owner");
  developer = await person(t, "developer");
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer.id);
  worker = await account({ name: "Pat Example", email: "pat@example.com" });
  paper = await make();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const account = (fields: Person = {}) =>
  t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      email: `someone-${Math.random()}@example.com`,
      status: "active",
      role: "employee",
      workType: "contractor",
      createdAt: MADE,
      ...fields,
    }),
  );
const change = (id: UserId, fields: Person) =>
  t.run((ctx) => ctx.db.patch(id, fields));

const filesWith = (digit: string) => ({
  bucket: "signing" as const,
  file: { key: "secret/doc", sha256: digit.repeat(64), bytes: 1 },
});
type Version = Id<"onboardingVersions">;
/** What a version needs before anybody can sign it. */
const addSignVersion = (versionId: Version) =>
  t.run(async (ctx) => {
    await ctx.db.insert("signVersions", {
      ...{ versionId, act: "received", statement: "I received the example." },
      ...{ editionLabel: "1.0", editionDate: MADE, pages: 1 },
      ...(await approvedConsent()),
    });
  });
const versionOf = (taskId: TaskId) =>
  t.run(async (ctx) => {
    const id = (await ctx.db.get(taskId))?.currentVersion;
    if (!id) throw new Error("no version");
    return id;
  });
async function make(
  title = "Example paper",
  audience: Audience = "contractor",
  kind: "sign" | "acknowledge" = "sign",
): Promise<TaskId> {
  const document = { title, kind, audience, files: filesWith("a") };
  const id = await t.run((ctx) => saveDocument(ctx, owner.id, document));
  if (kind === "sign") await addSignVersion(await versionOf(id));
  return id;
}
type Sent = Partial<FunctionArgs<typeof api.paperGiving.give>>;
const give = (sent: Sent = {}) =>
  t.mutation(api.paperGiving.give, {
    ...{ token: owner.token, userId: worker, taskId: paper },
    ...{ password: PASSWORD, ...sent },
  });

const assignments = () =>
  t.run((ctx) => ctx.db.query("onboardingAssignments").collect());
const givenRows = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("auditLog").collect()).filter(
      ({ action }) => action === "onboarding.assigned",
    ),
  );
/** How often each of the two accounts can still give its password. */
const triesLeft = () =>
  t.run(async (ctx) => {
    const { getValue } = components.rateLimiter.lib;
    const config = {
      kind: "fixed window",
      rate: 20,
      period: 15 * 60_000,
    } as const;
    const left: number[] = [];
    for (const key of [owner.id, developer.id]) {
      const total = { name: "passwordRecheckTotal", key, config };
      left.push((await ctx.runQuery(getValue, total)).value);
    }
    return left;
  });
/** Everything giving can write, the counts of password tries too. */
const written = async () => ({
  assignments: await assignments(),
  accounts: await t.run((ctx) => ctx.db.query("adminUsers").collect()),
  audit: await t.run((ctx) => ctx.db.query("auditLog").collect()),
  tries: await triesLeft(),
});

/** Refused with exactly this, nothing is written and no try is used up. A
 * wrong password gets the same: it isn't looked at yet. */
async function refused(message: string, sent: Sent = {}) {
  const before = await written();
  const compare = vi.spyOn(crypto.subtle, "deriveBits");
  for (const password of [PASSWORD, "not-the-right-one"]) {
    await expect(give({ password, ...sent })).rejects.toMatchObject({
      data: message,
    });
  }
  expect(compare).not.toHaveBeenCalled();
  compare.mockRestore();
  expect(await written()).toEqual(before);
}

/** The newest assignment. */
async function latest() {
  const row = (await assignments()).at(-1);
  if (!row) throw new Error("nothing was given");
  return row;
}
/** Ends or changes the newest one by hand. */
const patchLatest = async (fields: Partial<Doc<"onboardingAssignments">>) => {
  const { _id } = await latest();
  await t.run((ctx) => ctx.db.patch(_id, fields));
};
const waive = () =>
  patchLatest({
    state: "waived",
    ended: { by: owner.id, at: NOW, reason: "Example" },
  });

describe("giving the document", () => {
  test.each([
    ["the owner account", "signingOwner", "owner"],
    ["the second account", "signingDeveloper", "developer"],
  ] as const)("%s can: what is saved and returned", async (_, right, role) => {
    const by = role === "owner" ? owner : developer;
    expect(await give({ token: by.token })).toEqual({
      ...{ result: "given", name: "Pat Example", email: "pat@example.com" },
      ...{ createdAt: MADE, invitedBy: "notKnown" },
    });
    const versionId = await versionOf(paper);
    const row = { _id: expect.any(String), _creationTime: expect.any(Number) };
    const saved = await assignments();
    expect(saved).toEqual([
      {
        ...{ ...row, userId: worker, taskId: paper, versionId, kind: "sign" },
        ...{
          order: 1,
          assignedBy: by.id,
          assignedAt: NEARLY_NOW,
          state: "open",
        },
      },
    ]);
    const assignmentId = saved[0]?._id;
    expect(await givenRows()).toEqual([
      {
        ...{ ...row, at: NEARLY_NOW, actorId: by.id, targetId: worker },
        action: "onboarding.assigned",
        after: {
          ...{ assignmentId, taskId: paper, versionId, role, right },
          ...{ email: "pat@example.com", accountCreatedAt: MADE },
          invitedBy: "notKnown",
        },
      },
    ]);
    // The right password was counted as one try, of the caller only.
    expect(await triesLeft()).toEqual(role === "owner" ? [19, 20] : [20, 19]);
  });

  test("the current version, after the person's other tasks", async () => {
    const page = await make("Page", "both", "acknowledge");
    await t.run((ctx) => saveGiven(ctx, owner.id, worker, page));
    const versionId = await t.run((ctx) =>
      saveDocumentVersion(ctx, owner.id, paper, {
        ...{ title: "Example paper", files: filesWith("b") },
      }),
    );
    await addSignVersion(versionId);
    await give();
    expect(await latest()).toMatchObject({ order: 2, versionId });
  });

  test.each(["employee", "manager", "hr", "owner", "developer"] as const)(
    "a contractor whose role is %s can have it, from either account",
    async (role) => {
      await change(worker, { role });
      const other = await account({ role });
      expect(await give()).toMatchObject({ result: "given" });
      expect(
        await give({ token: developer.token, userId: other }),
      ).toMatchObject({ result: "given" });
    },
  );

  test("`give`, `people` and `person` are the module's only functions, and `give` says no to other arguments", async () => {
    expect(Object.keys(paperGiving).sort()).toEqual([
      ...["give", "people", "person"],
    ]);
    const { value } = JSON.parse(argsOf(paperGiving.give as never));
    expect(Object.keys(value).sort()).toEqual([
      ...["password", "taskId", "token", "userId"],
    ]);
    const before = await written();
    for (const wrong of [
      { password: undefined },
      { password: 5 },
      { right: "signingOwner" },
      { userId: "nobody" },
    ]) {
      await expect(give(wrong as never)).rejects.toMatchObject({
        data: ARGS_REFUSED,
      });
    }
    expect(await written()).toEqual(before);
  });
});

async function denyAnyone(id: UserId) {
  await t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      userId: id,
      permission: "onboarding.give.anyone",
      effect: "deny",
      grantedBy: developer.id,
      createdAt: NOW,
      reason: "Example",
    }),
  );
}

describe("who can give it", () => {
  test("another owner gives a document with their own right", async () => {
    const by = await person(t, "hr");
    await change(by.id, { role: "owner" });
    await give({ token: by.token });
    expect(await latest()).toMatchObject({ userId: worker, assignedBy: by.id });
    expect(await givenRows()).toMatchObject([
      { actorId: by.id, after: { right: "giveAnyone" } },
    ]);
  });

  test("HR cannot pass on a permission they lack, but can use an owner's grant", async () => {
    const hr = await person(t, "hr");
    const grant = (token: string, userId: UserId) =>
      t.mutation(api.people.setOverride, {
        token,
        userId,
        permission: "onboarding.give.anyone",
        effect: "grant",
        reason: "Example",
      });
    await refused(NO_ACCESS, { token: hr.token });
    await expect(grant(hr.token, worker)).rejects.toThrow("You do not have");
    await expect(grant(hr.token, hr.id)).rejects.toThrow();
    await grant(owner.token, hr.id);
    expect(await give({ token: hr.token })).toMatchObject({ result: "given" });
  });

  /** An account signed in for real, whose role is then set by hand. */
  const signedIn = async (role: Doc<"adminUsers">["role"]) => {
    const { id, token } = await person(t, "hr");
    await change(id, { role });
    if (role === "owner" || role === "developer") await denyAnyone(id);
    return token;
  };

  test.each(["employee", "manager", "hr", "owner", "developer"] as const)(
    "another account whose role is %s gets the same answer whatever there is to say",
    async (role) => {
      const token = await signedIn(role);
      const page = await make("Page", "both", "acknowledge");
      await refused(NO_ACCESS, { token });
      await refused(NO_ACCESS, { token, taskId: page });
      await refused(NO_ACCESS, { token, userId: owner.id });
      await give();
      await refused(NO_ACCESS, { token });
      await patchLatest({
        refusal: {
          ...{ by: owner.id, at: NOW, givenOn: NOW, how: "paper" },
          witness: { name: "Wanda Witness" },
        },
      });
      await waive();
      await refused(NO_ACCESS, { token });
      await refused(NO_ACCESS, { token, userId: await account() });
    },
  );

  test.each<[string, () => unknown]>([
    ["isn't set", () => vi.stubEnv("ADMIN_OWNER_ID", undefined)],
    ["is empty", () => vi.stubEnv("ADMIN_OWNER_ID", "")],
    ["is nobody", () => vi.stubEnv("ADMIN_OWNER_ID", "nobody")],
    ["is off", () => change(owner.id, { status: "deactivated" })],
    ["isn't an owner now", () => change(owner.id, { role: "hr" })],
  ])("the developer can give while the first %s", async (_, wrong) => {
    await wrong();
    expect(
      await give({ token: developer.token, userId: await account() }),
    ).toMatchObject({ result: "given" });
  });

  test("giving follows permission, not the signing settings", async () => {
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", undefined);
    expect(
      await give({ token: developer.token, userId: await account() }),
    ).toMatchObject({ result: "given" });
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer.id);
    await change(developer.id, { role: "owner" });
    expect(
      await give({ token: developer.token, userId: await account() }),
    ).toMatchObject({ result: "given" });
    await change(owner.id, { role: "manager" });
    await refused(NO_ACCESS);
  });

  test("not without being signed in", async () => {
    await refused("Not signed in.", { token: "nobody" });
  });
});

describe("who can have it", () => {
  test.each<[string, Person]>([
    ["was invited and never signed in", { status: "invited" }],
    ["has no role", { role: undefined }],
    ["is marked an employee", { workType: "employee" }],
    ["has no work type saved", { workType: undefined }],
    ["is an owner without a work type", { role: "owner", workType: undefined }],
    ["has an account that is off", { status: "deactivated" }],
  ])("nobody who %s", async (_, fields) => {
    await change(worker, fields);
    await refused(NOT_THIS_PERSON);
    await refused(NOT_THIS_PERSON, { token: developer.token });
  });

  test("both signing accounts must be contractors, even when giving to themselves", async () => {
    const both = [
      [owner, developer],
      [developer, owner],
    ] as const;
    for (const [by, other] of both) {
      const { token } = by;
      await refused(NOT_THIS_PERSON, { token, userId: by.id });
      await refused(NOT_THIS_PERSON, { token, userId: other.id });
    }
    for (const { id } of [owner, developer]) {
      await change(id, { workType: "contractor" });
    }
    for (const [{ id: userId, token }, other] of both) {
      expect(await give({ token, userId })).toMatchObject({ result: "given" });
      await waive();
      const sent = { token: other.token, userId };
      expect(await give(sent)).toMatchObject({ result: "given" });
      expect(await latest()).toMatchObject({ userId, assignedBy: other.id });
    }
  });

  test("nobody at all", async () => {
    const gone = await account();
    await t.run((ctx) => ctx.db.delete(gone));
    await refused(NO_ACCESS, { userId: gone });
  });
});

describe("when it can be given", () => {
  test("without any row for a switch", async () => {
    expect(await give()).toMatchObject({ result: "given" });
    const switches = await t.run((ctx) =>
      ctx.db.query("signSettings").collect(),
    );
    expect(switches).toEqual([]);
  });

  test("more than one document, also to the same person", async () => {
    const other = await make("Other paper");
    await give();
    expect(await give({ taskId: other })).toMatchObject({ result: "given" });
    expect(await assignments()).toMatchObject([
      { taskId: paper, state: "open", order: 1 },
      { taskId: other, state: "open", order: 2 },
    ]);
  });

  test("only with one saved statement for its current version", async () => {
    await addSignVersion(await versionOf(paper));
    await refused(NOT_NOW);
    await t.run((ctx) =>
      saveDocumentVersion(ctx, owner.id, paper, {
        ...{ title: "Example paper", files: filesWith("b") },
      }),
    );
    await refused(NOT_NOW);
    await addSignVersion(await versionOf(paper));
    expect(await give()).toMatchObject({ result: "given" });
  });

  test("only while the consent wording it was approved with is the current one", async () => {
    const approve = (consent: Partial<Doc<"signVersions">>) =>
      t.run(async (ctx) => {
        const row = await ctx.db.query("signVersions").first();
        if (row) await ctx.db.patch(row._id, consent);
      });
    const current = await approvedConsent();
    await approve({ consentVersion: "0" });
    await refused(NOT_NOW);
    await approve({ ...current, consentSha256: "a".repeat(64) });
    await refused(NOT_NOW);
    await approve(current);
    expect(await give()).toMatchObject({ result: "given" });
  });

  test("not once it is out of use or withdrawn", async () => {
    const sent = { token: owner.token, taskId: paper };
    await t.mutation(api.onboarding.retireTask, sent);
    await refused("Example paper is no longer in use.");
    await t.mutation(api.onboarding.unretireTask, sent);
    await t.run((ctx) =>
      ctx.db.insert("signWithdrawals", {
        ...{ sha256: "a".repeat(64), ownerId: owner.id, at: NOW },
      }),
    );
    await refused("Example paper was withdrawn.");
  });

  test("not when it is for employees, or doesn't say who it is for", async () => {
    await t.run((ctx) => ctx.db.patch(paper, { audience: "employee" }));
    await refused("Example paper is for employees only.");
    await t.run((ctx) => ctx.db.patch(paper, { audience: undefined }));
    await refused("Example paper doesn't say who it is for.");
  });

  test.each<TaskKind>(["acknowledge", "taxform", "video"])(
    "never a task of kind %s",
    async (kind) => {
      const taskId = await make("Page", "both", "acknowledge");
      await t.run((ctx) => ctx.db.patch(taskId, { kind }));
      await refused(NOT_A_PAPER, { taskId });
    },
  );

  test("a video they can't see is refused like one that is gone or was never there", async () => {
    const video = async () => {
      const taskId = await make("Example video", "both", "acknowledge");
      const resourceId = await t.run((ctx) =>
        ctx.db.insert("resources", {
          ...{ kind: "video", name: "Example video", description: "" },
          ...{ topic: "Time clock", credit: "", roles: [], people: [] },
          ...{ createdBy: owner.id, updatedAt: NOW },
        }),
      );
      await t.run((ctx) => ctx.db.patch(taskId, { kind: "video", resourceId }));
      return { taskId, resourceId };
    };
    const [seen, gone, never] = [await video(), await video(), await video()];
    await t.run((ctx) => ctx.db.delete(gone.resourceId));
    await t.run((ctx) => ctx.db.delete(never.taskId));
    await refused(NOT_A_PAPER, { taskId: seen.taskId });
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        ...{ userId: owner.id, permission: "resources.manage" },
        ...{ effect: "deny", reason: "test", grantedBy: developer.id },
        createdAt: NOW,
      }),
    );
    for (const { taskId } of [seen, gone, never]) {
      await refused("That task doesn't exist.", { taskId });
    }
  });
});

describe("more than one time", () => {
  test("several people have it at once, and what happens to one changes no other", async () => {
    const second = await account({ name: "Sam Example" });
    const third = await account({ role: "owner" });
    await give();
    await give({ userId: second });
    await give({ token: developer.token, userId: third });
    const [first, ...others] = await assignments();
    if (!first) throw new Error("nothing was given");
    expect(others).toMatchObject([
      { userId: second, state: "open" },
      { userId: third, state: "open" },
    ]);
    await t.mutation(api.onboarding.closeTask, {
      ...{ token: owner.token, assignmentId: first._id, reason: "Example" },
    });
    expect((await assignments()).slice(1)).toEqual(others);
    // Whether it can be given again is asked for each of them alone.
    await patchLatest({ state: "done", finishedAt: NOW });
    await refused(NOT_CLOSED, { userId: third });
    await refused(IS_OPEN, { userId: second });
    expect(await give()).toMatchObject({ result: "given" });
  });

  test("the same person again, only after it was closed", async () => {
    await give();
    await refused(IS_OPEN);
    await patchLatest({ state: "done", finishedAt: NOW });
    await refused(NOT_CLOSED);
    await patchLatest({ state: "paper" });
    await refused(NOT_CLOSED);
    await waive();

    // What was saved the first time stays, also when the account changed.
    vi.setSystemTime(NOW + 60_000);
    await change(worker, { email: "new@example.com" });
    expect(await give({ token: developer.token })).toMatchObject({
      ...{ result: "given", email: "new@example.com" },
    });
    const states = (await assignments()).map(({ state }) => state);
    expect(states).toEqual(["waived", "open"]);
    expect((await givenRows()).map(({ after }) => after)).toMatchObject([
      { right: "signingOwner", email: "pat@example.com" },
      { right: "signingDeveloper", email: "new@example.com" },
    ]);

    // The closed one before it doesn't count once the later one is signed.
    await patchLatest({ state: "done", finishedAt: NOW });
    await refused(NOT_CLOSED);
  });

  test("never again once it was signed, also when a later one was closed", async () => {
    await give();
    await patchLatest({ state: "done", finishedAt: NOW });
    await t.run((ctx) => saveGiven(ctx, owner.id, worker, paper));
    await waive();
    await refused(NOT_CLOSED);
  });
});

describe("again after they said no", () => {
  const refuse = () =>
    patchLatest({
      refusal: {
        ...{ by: owner.id, at: NOW, givenOn: NOW, how: "paper" },
        witness: { name: "Wanda Witness" },
      },
    });
  const say = async (kind: "wontSign" | "question", isHandled = false) => {
    const { _id: assignmentId, userId } = await latest();
    const handled = { handledAt: NOW, handledBy: owner.id };
    await t.run(async (ctx) => {
      await ctx.db.insert("onboardingMessages", {
        ...{ userId, assignmentId, kind, text: "Example", at: NOW },
        ...(isHandled ? handled : {}),
      });
    });
  };
  const again = async () => {
    await waive();
    await give();
  };

  test.each<[string, () => Promise<void>]>([
    ["it was refused", refuse],
    [
      "an earlier one was refused",
      async () => {
        await refuse();
        await again();
      },
    ],
    ["they said they don't want to sign", () => say("wontSign")],
    ["they said so and it was handled", () => say("wontSign", true)],
    [
      "they said so about an earlier one, handled",
      async () => {
        await say("wontSign", true);
        await again();
      },
    ],
  ])("only the first account gives it once %s", async (_, no) => {
    await give();
    await no();
    await waive();
    await refused(OWNER_DECIDES, { token: developer.token });
    expect(await give()).toMatchObject({ result: "given" });
  });

  test.each<[string, () => Promise<void>]>([
    ["it was refused", refuse],
    ["they said they don't want to sign", () => say("wontSign")],
  ])(
    "one of the two accounts gets it again only from the other once %s",
    async (_, no) => {
      for (const [by, other] of [
        [owner, developer],
        [developer, owner],
      ] as const) {
        await change(by.id, { workType: "contractor" });
        const sent = { token: other.token, userId: by.id };
        await give(sent);
        await no();
        await waive();
        await refused(OWNER_DECIDES, { token: by.token, userId: by.id });
        expect(await give(sent)).toMatchObject({ result: "given" });
      }
    },
  );

  test("a question isn't a no", async () => {
    await give();
    await say("question");
    await waive();
    expect(await give({ token: developer.token })).toMatchObject({
      result: "given",
    });
  });
});

describe("the password", () => {
  /** Nothing but the count of tries changed. */
  const gaveNothing = async () => {
    expect(await assignments()).toEqual([]);
    expect(await givenRows()).toEqual([]);
  };

  test("a wrong one is an answer and is counted, up to the limit", async () => {
    for (let i = 0; i < 5; i++) {
      expect(await give({ password: "not-the-right-one" })).toEqual({
        result: "wrong",
      });
    }
    // The right one doesn't help any more, and the answer says when to try.
    const limited = await give();
    expect(limited).toEqual({ result: "limited", retryAt: expect.any(Number) });
    await gaveNothing();
    // Each account has its own tries.
    expect(await give({ token: developer.token })).toMatchObject({
      result: "given",
    });
  });

  test("works again after the limit", async () => {
    for (let i = 0; i < 5; i++) await give({ password: "" });
    const answer = await give();
    if (answer.result !== "limited") throw new Error("not limited");
    vi.setSystemTime(answer.retryAt);
    expect(await give()).toMatchObject({ result: "given" });
  });

  test("it is the caller's own, not the person's or the other account's", async () => {
    // Every account here was made with the same one.
    await t.run(async (ctx) => {
      const other = await ctx.db.get(owner.id);
      await ctx.db.patch(worker, {
        passwordHash: other?.passwordHash,
        passwordSalt: other?.passwordSalt,
        passwordSetAt: NOW,
      });
      await ctx.db.patch(owner.id, { passwordHash: "0".repeat(64) });
    });
    expect(await give()).toEqual({ result: "wrong" });
    await gaveNothing();
  });
});

describe("who made the account", () => {
  const audit = (action: string, actorId?: UserId) =>
    t.run((ctx) =>
      ctx.db.insert("auditLog", { action, actorId, targetId: worker, at: 1 }),
    );
  const invitedBy = async () => {
    const answer = await give();
    if (answer.result !== "given") throw new Error(answer.result);
    return [answer.invitedBy, (await givenRows())[0]?.after.invitedBy];
  };

  test("the person who invited them", async () => {
    const userId = await account({ name: "Hana Example", role: "hr" });
    await audit("user.invite", userId);
    await audit("user.role", owner.id);
    expect(await invitedBy()).toEqual([{ name: "Hana Example" }, { userId }]);
  });

  test("one whose account is gone isn't known by name", async () => {
    const userId = await account({ role: "hr" });
    await audit("user.invite", userId);
    await t.run((ctx) => ctx.db.delete(userId));
    expect(await invitedBy()).toEqual(["notKnown", { userId }]);
  });

  test("the command line", async () => {
    await audit("user.create");
    expect(await invitedBy()).toEqual(["commandLine", "commandLine"]);
  });

  test.each<[string, () => Promise<unknown>]>([
    ["no row", async () => undefined],
    ["an invite by nobody", () => audit("user.invite")],
    ["one made by somebody", () => audit("user.create", owner.id)],
    [
      "two invites",
      async () => {
        await audit("user.invite", owner.id);
        await audit("user.invite", owner.id);
      },
    ],
    [
      "an invite and the command line",
      async () => {
        await audit("user.invite", owner.id);
        await audit("user.create");
      },
    ],
  ])("not known with %s", async (_, rows) => {
    await rows();
    expect(await invitedBy()).toEqual(["notKnown", "notKnown"]);
  });
});

describe("the list of who can have it", () => {
  const list = (token = owner.token, taskId: string = paper) =>
    t.query(api.paperGiving.people, { token, taskId });
  const pat = () => ({
    ...{ userId: worker, name: "Pat Example", email: "pat@example.com" },
  });

  test("both accounts see name and email of everybody who can, by name", async () => {
    const second = await account({
      name: "Ana Example",
      email: "ana@example.com",
    });
    for (const { token } of [owner, developer]) {
      expect(await list(token)).toEqual([
        {
          ...{ userId: second, name: "Ana Example", email: "ana@example.com" },
          had: null,
        },
        { ...pat(), had: null },
      ]);
    }
  });

  test("it has whoever `person` shows, whatever their role, including the caller", async () => {
    const contractor = { workType: "contractor" } as const;
    await change(owner.id, contractor);
    await change(developer.id, contractor);
    const others = [
      await account({ role: "owner" }),
      await account({ role: "developer" }),
    ];
    for (const [{ token, id }, other] of [
      [owner, developer.id],
      [developer, owner.id],
    ] as const) {
      const ids = (await list(token)).map(({ userId }) => userId);
      expect(ids.sort()).toEqual([worker, ...others, other, id].sort());
      for (const userId of ids) {
        await t.query(api.paperGiving.person, { token, userId });
      }
    }
    // Also once they have it themselves.
    await give({ token: developer.token, userId: owner.id });
    expect((await list()).find((row) => row.userId === owner.id)).toMatchObject(
      { you: true, had: "hasIt" },
    );
  });

  test("it leaves out whoever `person` refuses", async () => {
    for (const fields of [
      { status: "deactivated" },
      { status: "invited" },
      { role: undefined },
      { workType: "employee" },
      { workType: undefined },
    ] as Person[]) {
      await account(fields);
    }
    expect((await list()).map(({ userId }) => userId)).toEqual([worker]);
  });

  test("it says who has it already, and who had it until it was closed", async () => {
    await give();
    expect(await list()).toEqual([{ ...pat(), had: "hasIt" }]);
    await patchLatest({ state: "done" });
    expect(await list()).toEqual([{ ...pat(), had: "hasIt" }]);
    await waive();
    expect(await list()).toEqual([{ ...pat(), had: "closed" }]);
    await give();
    expect(await list()).toEqual([{ ...pat(), had: "hasIt" }]);
  });

  test("everybody in it can be given it, one after the other", async () => {
    const second = await account({ name: "Ana Example" });
    for (const { userId, had } of await list()) {
      expect(had).toBeNull();
      expect(await give({ userId })).toMatchObject({ result: "given" });
    }
    expect((await list()).map(({ userId, had }) => [userId, had])).toEqual([
      [second, "hasIt"],
      [worker, "hasIt"],
    ]);
  });

  test("somebody it can't be given to again isn't in it", async () => {
    await give();
    await waive();
    await patchLatest({
      refusal: {
        ...{ by: owner.id, at: NOW, givenOn: NOW, how: "paper" },
        witness: { name: "Wanda Witness" },
      },
    });
    expect(await list(owner.token)).toHaveLength(1);
    expect(await list(developer.token)).toEqual([]);
  });

  test("any other ID has nobody", async () => {
    const reading = await make("Example reading", "both", "acknowledge");
    for (const id of [reading, worker, "nonsense", ""]) {
      expect(await list(owner.token, id)).toEqual([]);
    }
  });

  test.each(["employee", "manager", "hr", "owner", "developer"] as const)(
    "another account whose role is %s has no access",
    async (role) => {
      const { id, token } = await person(t, "hr");
      await change(id, { role });
      if (role === "owner" || role === "developer") await denyAnyone(id);
      for (const asked of [paper, "nonsense"]) {
        await expect(list(token, asked)).rejects.toMatchObject({
          data: NO_ACCESS,
        });
      }
    },
  );

  test("not without being signed in", async () => {
    await expect(list("nobody")).rejects.toMatchObject({
      data: "Not signed in.",
    });
  });
});

describe("looking at the person before giving", () => {
  const look = (userId: UserId = worker, token = owner.token) =>
    t.query(api.paperGiving.person, { token, userId });
  const lookRefused = async (
    message: string,
    userId?: UserId,
    token?: string,
  ) => {
    await expect(look(userId, token)).rejects.toMatchObject({ data: message });
  };
  const invite = (actorId?: UserId) =>
    t.run((ctx) =>
      ctx.db.insert("auditLog", {
        ...{ action: "user.invite", actorId, targetId: worker, at: 1 },
      }),
    );
  /** An id that was somebody's. */
  const nobody = async () => {
    const gone = await account();
    await t.run((ctx) => ctx.db.delete(gone));
    return gone;
  };

  test("both accounts see name, email, account age and inviter, and nothing else", async () => {
    await invite(await account({ name: "Hana Example", role: "hr" }));
    const before = await written();
    const seen = {
      ...{ name: "Pat Example", email: "pat@example.com", createdAt: MADE },
      invitedBy: { name: "Hana Example" },
    };
    expect(await look()).toEqual(seen);
    expect(await look(worker, developer.token)).toEqual(seen);
    expect(await written()).toEqual(before);
    expect(await give()).toEqual({ result: "given", ...seen });
    expect(await look()).toEqual(seen);
  });

  test("a missing inviter is not known", async () => {
    expect((await look()).invitedBy).toBe("notKnown");
    const hr = await account({ role: "hr" });
    await invite(hr);
    await t.run((ctx) => ctx.db.delete(hr));
    expect((await look()).invitedBy).toBe("notKnown");
  });

  test.each(["employee", "manager", "hr", "owner", "developer"] as const)(
    "another account whose role is %s gets one answer about anybody, known or not",
    async (role) => {
      const { id, token } = await person(t, "hr");
      await change(id, { role, workType: "contractor" });
      if (role === "owner" || role === "developer") await denyAnyone(id);
      const off = await account({ status: "deactivated" });
      // Somebody who can have one, the caller, an account that is off, nobody.
      for (const about of [worker, id, owner.id, off, await nobody()]) {
        await lookRefused(NO_ACCESS, about, token);
      }
    },
  );

  test("not without being signed in, or once the caller's account is off", async () => {
    await lookRefused("Not signed in.", worker, "nobody");
    await change(owner.id, { status: "deactivated" });
    await expect(look()).rejects.toThrow();
    expect(await look(worker, developer.token)).toMatchObject({
      email: "pat@example.com",
    });
  });

  test("nothing about somebody who can't have it, with the answer of giving", async () => {
    const off = await account({ status: "deactivated" });
    const employee = await account({ workType: "employee" });
    for (const [message, userId] of [
      [NOT_THIS_PERSON, off],
      [NOT_THIS_PERSON, employee],
      [NOT_THIS_PERSON, owner.id],
      [NO_ACCESS, await nobody()],
    ] as const) {
      await lookRefused(message, userId);
      await refused(message, { userId });
    }
  });

  test("giving checks the person again after the look", async () => {
    await look();
    await change(worker, { workType: "employee" });
    await refused(NOT_THIS_PERSON);
    await lookRefused(NOT_THIS_PERSON);
  });

  test("it takes the token and the person only", async () => {
    const { value } = JSON.parse(argsOf(paperGiving.person as never));
    expect(Object.keys(value).sort()).toEqual(["token", "userId"]);
    await lookRefused(ARGS_REFUSED, "nobody" as UserId);
  });
});

describe("the code", () => {
  const sources = import.meta.glob<string>(
    ["./**/*.ts", "!./**/*.test.ts", "!./**/*.setup.ts", "!./_generated/**"],
    { query: "?raw", import: "default", eager: true },
  );
  /** The files that match, with how often. */
  const matches = (pattern: RegExp) =>
    Object.entries(sources).flatMap(([file, text]) => {
      const count = text.match(pattern)?.length ?? 0;
      return count ? [[file, count]] : [];
    });

  test("one place makes an assignment, and nothing uses the two old tables", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    const insertInto = (table: string) =>
      matches(new RegExp(`insert\\(\\s*"${table}"`, "g"));
    const assign = ["./lib/onboardingAssign.ts", 1];
    expect(insertInto("onboardingAssignments")).toEqual([assign]);
    // Only the schema names them: nothing reads them or adds a row.
    expect(matches(/signTrial(People|Papers)/g).map(([file]) => file)).toEqual([
      "./schema.ts",
    ]);
  });

  test("the rules only read, and only `give` uses them to give one", () => {
    const rules = sources["./lib/paperTrial.ts"] ?? "";
    expect(rules).toContain("requireTrial");
    expect(rules).not.toMatch(/\.(insert|patch|replace|delete)\(/);
    expect(matches(/\bassignPaper\(/g)).toEqual([
      ["./lib/onboardingAssign.ts", 1],
      ["./paperGiving.ts", 1],
    ]);
  });
});

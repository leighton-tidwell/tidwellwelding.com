import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { Permission } from "./lib/permissions";
import { ARGS_REFUSED } from "./lib/server";
import { TURN_LASTS } from "./paperTurn";
import { MAX_TRIES } from "./signedCopies";
import {
  approvedConsent,
  person,
  saveDocument,
  setup,
  type T,
} from "./testing.setup";

type UserId = Id<"adminUsers">;
type Signed = { id: UserId; token: string };
type Assignment = Doc<"onboardingAssignments">;

const NOW = Date.UTC(2027, 0, 12, 15);
/** The test clock moves on by a millisecond for each thing saved. */
const NEARLY_NOW = expect.closeTo(NOW, -3);
const MADE = Date.UTC(2027, 0, 2, 12);
const GIVEN = Date.UTC(2027, 0, 6, 9);
const LATER = Date.UTC(2027, 0, 7, 9);
const SHA = "a".repeat(64);
const PASSWORD = "a-long-enough-password";
const NO_ACCESS = "You do not have access to that.";
const TEXT = "I would like to talk about it first.";
const REASON = "Wrong start date";

let t: T;
/** The two accounts that run signing. */
let owner: Signed;
let developer: Signed;
/** Everybody else who can open the pages. */
let otherOwner: Signed;
let otherDeveloper: Signed;
let hr: Signed;
let worker: UserId;
let paper: Id<"onboardingTasks">;

/** A second account of a role, beside the one named for signing. */
async function another(role: "owner" | "developer", first: Signed) {
  const email = `first-${role}@example.com`;
  await change(first.id, { email });
  const second = await person(t, role);
  await change(second.id, { name: `other ${role}` });
  return second;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  t = setup();
  owner = await person(t, "owner");
  otherOwner = await another("owner", owner);
  developer = await person(t, "developer");
  otherDeveloper = await another("developer", developer);
  hr = await person(t, "hr");
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer.id);
  worker = await t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      ...{ name: "Pat Example", email: "pat@example.com", status: "active" },
      ...{ role: "employee", workType: "contractor", createdAt: MADE },
    }),
  );
  paper = await publish();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const change = (id: UserId, fields: Partial<Doc<"adminUsers">>) =>
  t.run((ctx) => ctx.db.patch(id, fields));
const permit = (id: UserId, permission: Permission, effect: "grant" | "deny") =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      ...{ userId: id, permission, effect, reason: "Example" },
      ...{ grantedBy: owner.id, createdAt: NOW },
    }),
  );
const publish = (title = "Example paper", by = hr.id, sha256 = SHA) =>
  t.run(async (ctx) => {
    const file = { key: "secret/doc", sha256, bytes: 1 };
    const id = await saveDocument(ctx, by, {
      ...{ title, kind: "sign", audience: "contractor" },
      files: { bucket: "signing", file },
    });
    const versionId = (await ctx.db.get(id))?.currentVersion;
    if (!versionId) throw new Error("no version");
    await ctx.db.insert("signVersions", {
      ...{ versionId, act: "agreed", statement: "I agree to the example." },
      ...{ editionLabel: "1.0", editionDate: MADE, pages: 2 },
      ...(await approvedConsent()),
    });
    return id;
  });

/** Saves it as given, in any state. */
const given = (fields: Partial<Assignment> = {}) =>
  t.run(async (ctx) => {
    const versionId = (await ctx.db.get(paper))?.currentVersion;
    if (!versionId) throw new Error("no version");
    return ctx.db.insert("onboardingAssignments", {
      ...{ userId: worker, taskId: paper, versionId, kind: "sign", order: 1 },
      ...{ assignedBy: owner.id, assignedAt: GIVEN, state: "open" },
      ...fields,
    });
  });
const closed = () => ({
  state: "waived" as const,
  ended: { by: developer.id, at: LATER, reason: REASON },
});
/** They say they don't want to sign. */
const refuse = (
  assignmentId: Id<"onboardingAssignments">,
  at = LATER,
  userId = worker,
) =>
  t.run((ctx) =>
    ctx.db.insert("onboardingMessages", {
      ...{ userId, assignmentId, kind: "wontSign", text: TEXT, at },
    }),
  );

/** A signature, and its finished copy. */
async function sign(copy = true, userId = worker) {
  const done = { state: "done", finishedAt: LATER } as const;
  const assignmentId = await given({ ...done, userId });
  return await t.run(async (ctx) => {
    const row = await ctx.db.get(assignmentId);
    const session = await ctx.db.query("adminSessions").first();
    if (!row || !session) throw new Error("nothing to sign");
    const recordId = await ctx.db.insert("signRecords", {
      ...{ userId, assignmentId, versionId: row.versionId },
      ...{ sessionId: session._id, signedAt: LATER, schemaVersion: 1 },
      ...{ accountEmail: "pat@example.com", typedName: "Pat Example" },
      ...{ sha256: SHA, act: "agreed", statement: "I agree to the example." },
      ...{ consentVersion: "v1", consentWording: "TEST consent" },
      ...{ releasedAt: LATER, passwordCheckedAt: LATER },
      ...{ sessionStartedAt: LATER, passwordSetAt: LATER },
      ...{ passwordSetFrom: null, linkSent: null, nameChanged: false },
      ...{ earlierPasswordOnRecord: false, nameDiffers: false },
    });
    if (copy) {
      const storageId = await ctx.storage.store(new Blob(["signed"]));
      await ctx.db.insert("signFiles", {
        ...{ recordId, storageId, sha256: SHA, bytes: 6, madeAt: LATER },
      });
    }
    return { assignmentId, recordId };
  });
}
/** A line that says somebody opened a signed copy. */
const opened = (by: UserId, recordId: string, at: number, whose = worker) =>
  t.run(async (ctx) => {
    await ctx.db.insert("auditLog", {
      ...{ at, actorId: by, action: "onboarding.signedCopyOpened" },
      ...{ targetId: whose, after: { recordId } },
    });
  });

const read = (by: Signed, taskId: string = paper) =>
  t.query(api.paperState.document, { token: by.token, taskId });
const list = (by: Signed) => t.query(api.paperState.list, { token: by.token });
const openedBy = (by: Signed, taskId: string = paper) =>
  t.query(api.paperState.openedBy, { token: by.token, taskId });
const openedCopy = (by: Signed, assignmentId: string = "nonsense") =>
  t.query(api.paperState.openedCopy, { token: by.token, assignmentId });
/** A second person who can have it. */
const colleague = () =>
  t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      ...{ name: "Sam Sample", email: "sam@example.com", status: "active" },
      ...{ role: "employee", workType: "contractor", createdAt: MADE },
    }),
  );
/** The person in one account's answer. */
const holder = async (by: Signed) => (await read(by))?.holder;

const everybody = () => ({ owner, developer, ...others() });
const others = () => ({ otherOwner, otherDeveloper, hr });

/** What everybody is told about it while nobody has it. */
const document = () => ({
  ...{ taskId: paper, title: "Example paper", audience: "contractor" },
  ...{ editionLabel: "1.0", editionDate: MADE, pages: 2 },
  ...{ act: "agreed", statement: "I agree to the example." },
  published: { by: "hr", at: NEARLY_NOW },
  ...{ sha256: SHA, active: true, stopped: null, withdrawnAt: null },
  ...{ runsSigning: "no", change: "stop" },
  ...{ mayGive: false, mayGiveAnyone: false, holder: null, holders: [] },
});
/** What everybody is told about who has it. */
const shown = (assignmentId: string) => ({
  ...{ assignmentId, name: "Pat Example", state: "toDo", givenAt: GIVEN },
  ...{ closed: null, signedAt: null, problem: null, copy: null },
});

describe("one published document", () => {
  test("nobody has it: all may look and stop it, owners and developers may give it", async () => {
    const run = {
      ...{ ...document(), runsSigning: "yes" },
      ...{ mayGive: true, mayGiveAnyone: true },
    };
    expect(await read(owner)).toEqual(run);
    expect(await read(developer)).toEqual(run);
    for (const by of Object.values(others())) {
      expect(await read(by)).toEqual({
        ...document(),
        mayGive: by !== hr,
        mayGiveAnyone: by !== hr,
      });
    }
  });

  test("somebody has it: only the two accounts get the email and may close it", async () => {
    const id = await given();
    const had = { ...document(), sha256: null };
    const run = {
      ...shown(id),
      userId: worker,
      email: "pat@example.com",
      mayClose: true,
    };
    for (const by of [owner, developer]) {
      expect(await read(by)).toEqual({
        ...{ ...had, runsSigning: "yes", mayGiveAnyone: true, holder: run },
        holders: [{ ...run, mayGive: false }],
      });
    }
    for (const by of Object.values(others())) {
      expect(await read(by)).toEqual({
        ...{ ...had, mayGiveAnyone: by !== hr, holder: shown(id) },
        holders: [{ ...shown(id), mayGive: false }],
      });
    }
  });

  test("a refusal: the owner account gets the text, the second account that there is one, others nothing", async () => {
    const id = await given();
    const messageId = await refuse(id);
    const run = {
      ...{ ...shown(id), userId: worker, email: "pat@example.com" },
      refused: { said: "wontSign", earlier: false, at: LATER },
    };
    const message = {
      ...{ messageId, text: TEXT, textRemoved: false },
      ...{ at: LATER, handled: null },
    };
    expect(await holder(owner)).toEqual({ ...run, mayClose: true, message });
    expect(await holder(developer)).toEqual({
      ...run,
      mayClose: false,
      otherDecides: true,
    });
    for (const by of Object.values(others())) {
      expect(await holder(by)).toEqual(shown(id));
    }
  });

  test("a refusal of the owner account: the second account gets the text and decides", async () => {
    worker = owner.id;
    await change(worker, { workType: "contractor" });
    const messageId = await refuse(await given());
    const refused = { said: "wontSign", earlier: false, at: LATER };
    expect(await holder(developer)).toMatchObject({
      ...{ refused, mayClose: true, message: { messageId, text: TEXT } },
    });
    expect(await holder(owner)).toMatchObject({ refused, mayClose: false });
    for (const by of [owner, ...Object.values(others())]) {
      expect(await holder(by)).not.toHaveProperty("message");
    }
  });

  test("a refusal that was dealt with says by whom, only to the owner account", async () => {
    const messageId = await refuse(await given());
    // The list of messages has it for that account alone too.
    const listed = async ({ token }: Signed) =>
      (await t.query(api.onboardingMessages.list, { token })).messages.length;
    expect(await listed(owner)).toBe(1);
    for (const by of [developer, ...Object.values(others())]) {
      expect(await listed(by)).toBe(0);
      const mark = t.mutation(api.onboardingMessages.markHandled, {
        ...{ token: by.token, messageId },
      });
      await expect(mark).rejects.toThrow(NO_ACCESS);
    }
    await t.mutation(api.onboardingMessages.markHandled, {
      ...{ token: owner.token, messageId },
    });
    expect((await holder(owner))?.message).toMatchObject({
      handled: { by: "owner", at: NEARLY_NOW },
    });
    expect(await holder(developer)).not.toHaveProperty("message");
  });

  test("a refusal sent without a text: the owner account gets the rest, others what they always get", async () => {
    const own = await person(t, "employee");
    worker = own.id;
    await change(worker, {
      ...{ name: "Pat Example", email: "pat@example.com" },
      ...{ workType: "contractor", createdAt: MADE },
    });
    const id = await given();
    await t.mutation(api.onboardingMessages.send, {
      ...{ token: own.token, assignmentId: id, kind: "wontSign" },
    });
    const refused = { earlier: false, at: NEARLY_NOW };
    const message = {
      ...{ text: null, textRemoved: false },
      ...{ at: NEARLY_NOW, handled: null },
    };
    expect(await holder(owner)).toMatchObject({
      ...{ ...shown(id), email: "pat@example.com" },
      ...{ refused, mayClose: true, message },
    });
    expect(await holder(developer)).toMatchObject({ refused, mayClose: false });
    expect(await holder(developer)).not.toHaveProperty("message");
    for (const by of Object.values(others())) {
      expect(await holder(by)).toEqual(shown(id));
    }
  });

  test("a refusal whose text was removed says so to the owner account, and nothing changes for others", async () => {
    const id = await given();
    const messageId = await refuse(id);
    await t.mutation(api.onboardingMessages.markHandled, {
      ...{ token: owner.token, messageId },
    });
    const everybodyElse = [developer, ...Object.values(others())];
    const before = await Promise.all(everybodyElse.map((by) => read(by)));
    await t.mutation(api.onboardingMessages.removeText, {
      ...{ token: owner.token, messageId },
    });
    const handled = { by: "owner", at: NEARLY_NOW };
    expect((await holder(owner))?.message).toEqual({
      ...{ messageId, text: null, textRemoved: true, at: LATER, handled },
    });
    expect(await Promise.all(everybodyElse.map((by) => read(by)))).toEqual(
      before,
    );
    expect(JSON.stringify(before)).not.toMatch(/textRemoved|"message"/);
  });

  test("a refusal of an earlier time still counts, and only the owner account decides", async () => {
    const before = await given(closed());
    await refuse(before);
    const id = await given({ assignedAt: LATER });
    const refused = { said: "wontSign", earlier: true, at: LATER };
    const { text } = (await holder(owner))?.message ?? {};
    expect(text).toBe(TEXT);
    expect(await holder(owner)).toMatchObject({ refused, mayClose: true });
    expect(await holder(owner)).not.toHaveProperty("otherDecides");
    expect(await holder(developer)).toMatchObject({
      ...{ refused, mayClose: false, otherDecides: true },
    });
    for (const by of Object.values(others())) {
      expect(await holder(by)).toEqual({ ...shown(id), givenAt: LATER });
    }
  });

  test("a refusal somebody wrote down is told as refused, only to the two accounts", async () => {
    // Put in by hand: no public function records one.
    const id = await given({
      refusal: {
        ...{ by: hr.id, at: LATER, givenOn: GIVEN, how: "paper" },
        witness: { name: "Sam Example" },
      },
    });
    const refused = { said: "refused", earlier: false, at: LATER };
    for (const by of [owner, developer]) {
      expect(await holder(by)).toMatchObject({ refused });
    }
    for (const by of Object.values(others())) {
      expect(await holder(by)).toEqual(shown(id));
    }
  });

  test("closed: everybody sees by whom and when, only the two accounts why", async () => {
    const id = await given(closed());
    const told = {
      ...{ ...shown(id), state: "closed" },
      closed: { by: "developer", at: LATER },
    };
    const run = {
      ...told,
      userId: worker,
      email: "pat@example.com",
      reason: REASON,
    };
    for (const by of [owner, developer]) {
      expect(await read(by)).toMatchObject({ mayGive: true });
      expect(await holder(by)).toEqual({ ...run, mayClose: false });
    }
    for (const by of Object.values(others())) {
      expect(await read(by)).toMatchObject({ mayGive: false });
      expect(await holder(by)).toEqual(told);
    }
  });

  test.each(["owner", "developer"] as const)(
    "closed, and it was the %s account's own: only the other one is told why",
    async (own) => {
      const [me, other] =
        own === "owner" ? [owner, developer] : [developer, owner];
      worker = me.id;
      await given({ ...closed(), assignedBy: other.id });
      const mine = await holder(me);
      expect(mine).toMatchObject({ state: "closed", closed: { at: LATER } });
      expect(mine).not.toHaveProperty("reason");
      expect(mine).not.toHaveProperty("userId");
      expect(await holder(other)).toMatchObject({
        ...{ reason: REASON, userId: me.id },
      });
    },
  );

  test("closed after a refusal: only the owner account may give it again", async () => {
    const id = await given(closed());
    const closedTask = { mayGive: false, holders: [{ mayGive: false }] };
    expect(await read(otherOwner)).toMatchObject(closedTask);
    await refuse(id);
    expect(await read(otherOwner)).toMatchObject(closedTask);
    await expect(
      t.mutation(api.paperGiving.give, {
        token: otherOwner.token,
        taskId: paper,
        userId: worker,
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({
      data: "Example paper can't be given right now.",
    });
    expect(await read(owner)).toMatchObject({ mayGive: true });
    expect(await read(developer)).toMatchObject({ mayGive: false });
  });

  test("signed: the copy by its own permission, the openings for owners and the second account", async () => {
    const { assignmentId } = await sign();
    const told = { ...shown(assignmentId), state: "signed", signedAt: LATER };
    const may = Object.entries(everybody()).map(async ([who, by]) => {
      const { holder, mayReadOpenings, mayGive } = (await read(by)) ?? {};
      expect(holder).toMatchObject({ ...told, copy: "ready" });
      return [who, mayReadOpenings, mayGive];
    });
    expect(await Promise.all(may)).toEqual([
      ["owner", true, false],
      ["developer", true, false],
      ["otherOwner", true, false],
      ["otherDeveloper", undefined, false],
      ["hr", undefined, false],
    ]);
    expect(await read(hr)).not.toHaveProperty("mayReadOpenings");
    expect(await read(otherDeveloper)).not.toHaveProperty("mayReadOpenings");
  });

  test("a copy that isn't made yet says so, but not to somebody who can't open it", async () => {
    await sign(false);
    expect(await holder(hr)).toMatchObject({ copy: "making" });
    await permit(hr.id, "signedpapers.read", "deny");
    expect(await holder(hr)).toMatchObject({ copy: "no" });
  });

  describe("a copy that has stopped", () => {
    const HAD_ALL = { tries: MAX_TRIES, problem: "not made" } as const;
    /** A signature without a copy, and the job that makes it. */
    async function late(fields: Partial<Doc<"signCopyJobs">>) {
      const { recordId } = await sign(false);
      const jobId = await t.run((ctx) =>
        ctx.db.insert("signCopyJobs", {
          ...{ recordId, queuedAt: LATER, startedAt: LATER, tries: 1 },
          ...fields,
        }),
      );
      return { recordId, jobId };
    }
    const copy = async (by = hr) => (await holder(by))?.copy;

    test("is told apart from one the site still tries", async () => {
      const { jobId } = await late({ ...HAD_ALL, tries: MAX_TRIES - 1 });
      expect(await copy()).toBe("making");
      await t.run((ctx) => ctx.db.patch(jobId, HAD_ALL));
      const all = Object.values(everybody()).map((by) => copy(by));
      expect(new Set(await Promise.all(all))).toEqual(new Set(["stopped"]));
      // Nothing else in the answer says more about it.
      const told = JSON.stringify(await read(hr));
      expect(told).not.toContain(jobId);
      expect(told).not.toContain(HAD_ALL.problem);
    });

    test("by the server's clock, once its last try has had its time", async () => {
      await late({ tries: MAX_TRIES, startedAt: NOW });
      vi.setSystemTime(NOW + TURN_LASTS - 1);
      expect(await copy()).toBe("making");
      vi.setSystemTime(NOW + TURN_LASTS);
      expect(await copy()).toBe("stopped");
    });

    test("is being made again once somebody started it, then ready", async () => {
      // The try it plans never runs here.
      vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
      vi.setSystemTime(NOW);
      const { recordId, jobId } = await late(HAD_ALL);
      expect(await copy()).toBe("stopped");
      const { token } = hr;
      await t.mutation(api.signedCopyOpens.startAgain, { token, jobId });
      expect(await copy()).toBe("making");
      await t.run(async (ctx) => {
        await ctx.db.patch(jobId, HAD_ALL);
        const storageId = await ctx.storage.store(new Blob(["signed"]));
        await ctx.db.insert("signFiles", {
          ...{ recordId, storageId, sha256: SHA, bytes: 6, madeAt: NOW },
        });
      });
      expect(await copy()).toBe("ready");
    });

    test("isn't told to somebody who can't open it", async () => {
      await late(HAD_ALL);
      await permit(hr.id, "signedpapers.read", "deny");
      expect(await copy()).toBe("no");
      expect(await copy(owner)).toBe("stopped");
    });
  });

  test("without the permission to open copies it says no more than that, once it is ready too", async () => {
    await sign();
    await permit(hr.id, "signedpapers.read", "deny");
    expect(await holder(hr)).toMatchObject({ copy: "no" });
  });

  test("their own copy needs no permission", async () => {
    worker = hr.id;
    await sign();
    await permit(hr.id, "signedpapers.read", "deny");
    expect(await holder(hr)).toMatchObject({ copy: "ready" });
  });

  test("says when they can't sign it any more, from their account", async () => {
    await given();
    const problem = async (fields: Partial<Doc<"adminUsers">>) => {
      await change(worker, fields);
      return (await holder(hr))?.problem;
    };
    expect(await problem({ status: "deactivated" })).toBe("accountOff");
    expect(await problem({ status: "active", workType: "employee" })).toBe(
      "noLongerFits",
    );
    expect(await problem({ workType: "contractor" })).toBeNull();
    // The role doesn't matter, as long as there is one.
    expect(await problem({ role: "owner" })).toBeNull();
    expect(await problem({ role: undefined })).toBe("noLongerFits");
  });

  test("says when it has to be approved again, only while they have it open", async () => {
    const assignmentId = await given();
    await t.run(async (ctx) => {
      const words = await ctx.db.query("signVersions").first();
      if (!words) throw new Error("no words");
      await ctx.db.patch(words._id, { consentSha256: "b".repeat(64) });
    });
    for (const by of Object.values(everybody())) {
      expect(await read(by)).toMatchObject({
        ...{ mayGive: false, holder: { problem: "approveAgain" } },
      });
    }
    await t.run((ctx) => ctx.db.patch(assignmentId, closed()));
    expect((await holder(hr))?.problem).toBeNull();
  });

  test("stopped: by whom and when, and only the two accounts can bring it back", async () => {
    const args = { token: hr.token, taskId: paper };
    const withoutAccess = [
      await person(t, "employee"),
      await person(t, "manager"),
    ];
    for (const { token } of withoutAccess) {
      await expect(
        t.mutation(api.onboarding.retireTask, { ...args, token }),
      ).rejects.toMatchObject({ data: NO_ACCESS });
    }
    await t.mutation(api.onboarding.retireTask, args);
    for (const { token } of withoutAccess) {
      await expect(
        t.mutation(api.onboarding.unretireTask, { ...args, token }),
      ).rejects.toMatchObject({ data: NO_ACCESS });
    }
    const stopped = { by: "hr", at: NEARLY_NOW };
    const now = { active: false, stopped, mayGive: false };
    for (const by of [owner, developer]) {
      expect(await read(by)).toMatchObject({ ...now, change: "bringBack" });
    }
    for (const by of Object.values(others())) {
      expect(await read(by)).toMatchObject({ ...now, change: null });
      await expect(
        t.mutation(api.onboarding.unretireTask, { ...args, token: by.token }),
      ).rejects.toMatchObject({
        data: "Only an account that runs signing can bring this document back.",
      });
    }
    await t.mutation(api.onboarding.unretireTask, {
      ...args,
      token: developer.token,
    });
    expect(await read(owner)).toMatchObject({
      ...{ active: true, stopped: null, change: "stop", mayGive: true },
    });
  });

  test("withdrawn: when, and nobody can give it, stop it or bring it back", async () => {
    await t.run((ctx) =>
      ctx.db.insert("signWithdrawals", {
        ...{ sha256: SHA, ownerId: owner.id, at: LATER },
      }),
    );
    for (const by of Object.values(everybody())) {
      expect(await read(by)).toMatchObject({
        ...{ withdrawnAt: LATER, change: null, mayGive: false },
      });
    }
  });

  test("a starter task: nobody can stop it, but a stopped one can be brought back", async () => {
    await t.run((ctx) =>
      ctx.db.insert("onboardingStarterTasks", {
        ...{ key: "pay", taskId: paper, updatedAt: MADE },
      }),
    );
    const args = { token: hr.token, taskId: paper };
    await expect(
      t.mutation(api.onboarding.retireTask, args),
    ).rejects.toMatchObject({ data: "This is a starter task. Ask the owner." });
    for (const by of Object.values(everybody())) {
      expect(await read(by)).toMatchObject({ active: true, change: null });
    }
    await t.run((ctx) => ctx.db.patch(paper, { active: false }));
    expect(await read(owner)).toMatchObject({ change: "bringBack" });
    await t.mutation(api.onboarding.unretireTask, {
      ...args,
      token: owner.token,
    });
    expect(await read(owner)).toMatchObject({ active: true, change: null });
  });

  test("replaced by another one: it can't be brought back", async () => {
    const replacedBy = await publish("Next paper");
    await t.run((ctx) => ctx.db.patch(paper, { active: false, replacedBy }));
    expect(await read(owner)).toMatchObject({ change: null, mayGive: false });
  });

  test("without a valid owner account nobody runs signing, which only owners and developers are told", async () => {
    await given();
    await change(owner.id, { status: "deactivated" });
    const told: unknown[] = [];
    for (const by of [developer, otherOwner, otherDeveloper, hr]) {
      const answer = await read(by);
      told.push(answer?.runsSigning);
      expect(answer?.holder).not.toHaveProperty("email");
      expect(answer?.holder).not.toHaveProperty("mayClose");
    }
    expect(told).toEqual(["nobody", "nobody", "nobody", "no"]);
  });

  test("says it can be given exactly when giving works", async () => {
    const give = { userId: worker, taskId: paper, password: PASSWORD };
    const tried = async (by: Signed) => {
      const answer = await read(by);
      const says = answer?.mayGive;
      const person = answer?.holders[0];
      if (person) expect(person.mayGive).toBe(says);
      const gives = await t
        .mutation(api.paperGiving.give, { token: by.token, ...give })
        .then(
          (answer) => answer.result === "given",
          () => false,
        );
      expect(says).toBe(gives);
      return says;
    };
    expect(await tried(hr)).toBe(false);
    expect(await tried(otherOwner)).toBe(true);
    const first = (await read(otherOwner))?.holders[0];
    expect(first?.userId).toBe(worker);
    expect(first).not.toHaveProperty("email");
    expect(await tried(developer)).toBe(false);
    expect(await tried(owner)).toBe(false);
    const [row] = await t.run((ctx) =>
      ctx.db.query("onboardingAssignments").collect(),
    );
    if (!row) throw new Error("nobody has it");
    await t.run((ctx) => ctx.db.patch(row._id, closed()));
    expect(await tried(hr)).toBe(false);
    expect(await tried(owner)).toBe(true);
  });

  test("any other ID gets the same answer as one that isn't there", async () => {
    const file = { key: "some-key" };
    const other = await t.run((ctx) =>
      saveDocument(ctx, owner.id, {
        ...{ title: "Example reading", kind: "acknowledge", audience: "both" },
        files: { bucket: "resources", file },
      }),
    );
    for (const id of [other, worker, "nonsense", ""]) {
      expect(await read(owner, id)).toBeNull();
      expect(await openedBy(owner, id)).toEqual({ rows: [], more: false });
    }
  });
});

describe("several people", () => {
  test("each stands there once, by their last time, whoever got it last first", async () => {
    const sam = await colleague();
    await given(closed());
    const first = await given({ userId: sam });
    const again = await given();
    const { holders, holder } = (await read(hr)) ?? {};
    expect(holders).toEqual([
      { ...shown(again), mayGive: false },
      { ...shown(first), name: "Sam Sample", mayGive: false },
    ]);
    expect(holder).toEqual(shown(again));
  });

  test("a signature, a refusal and an open task all stay when somebody else gets it", async () => {
    const [sam, kim] = [await colleague(), await colleague()];
    const { assignmentId: signed } = await sign();
    const refused = await given({ userId: sam });
    await refuse(refused, LATER, sam);
    const open = await given({ userId: kim });
    expect((await read(owner))?.holders).toMatchObject([
      { assignmentId: open, state: "toDo", mayClose: true },
      {
        ...{ assignmentId: refused, state: "toDo", mayClose: true },
        ...{ refused: { said: "wontSign" }, message: { text: TEXT } },
      },
      { assignmentId: signed, state: "signed", copy: "ready" },
    ]);
    const [, second, last] = (await read(developer))?.holders ?? [];
    expect(second).toMatchObject({ refused: { at: LATER }, mayClose: false });
    expect(second).not.toHaveProperty("message");
    expect(last).toMatchObject({ mayReadOpenings: true });
  });

  test("nobody is told more about one of them than about a single person", async () => {
    const sam = await colleague();
    const { assignmentId: signed } = await sign();
    const refused = await given({ userId: sam });
    await refuse(refused, LATER, sam);
    const told = { state: "signed", signedAt: LATER, copy: "ready" };
    for (const by of [otherDeveloper, hr]) {
      expect((await read(by))?.holders).toEqual([
        { ...shown(refused), name: "Sam Sample", mayGive: false },
        { ...shown(signed), ...told, mayGive: false },
      ]);
    }
  });

  test("why one was closed is told to both accounts, but not about their own", async () => {
    const own = await given({ ...closed(), userId: owner.id });
    const sams = await given({ ...closed(), userId: await colleague() });
    const told = async (by: Signed) =>
      (await read(by))?.holders.map(({ assignmentId, reason }) => [
        assignmentId,
        reason,
      ]);
    expect(await told(owner)).toEqual([
      [sams, REASON],
      [own, undefined],
    ]);
    expect(await told(developer)).toEqual([
      [sams, REASON],
      [own, REASON],
    ]);
  });

  test("who decides about a no goes by each person's own task", async () => {
    const sam = await colleague();
    const own = await given({ userId: owner.id });
    await refuse(own, LATER, owner.id);
    const sams = await given({ userId: sam });
    await refuse(sams, LATER, sam);
    const told = async (by: Signed) =>
      (await read(by))?.holders.map(({ assignmentId, mayClose, message }) => [
        assignmentId,
        mayClose,
        message?.text,
      ]);
    expect(await told(owner)).toEqual([
      [sams, true, TEXT],
      [own, false, undefined],
    ]);
    expect(await told(developer)).toEqual([
      [sams, false, undefined],
      [own, true, TEXT],
    ]);
    expect(await told(hr)).toEqual([
      [sams, undefined, undefined],
      [own, undefined, undefined],
    ]);
  });

  test("the openings go by who signed, not by who got it last", async () => {
    const sam = await colleague();
    const { assignmentId, recordId } = await sign();
    const other = await sign(true, sam);
    await given({ userId: await colleague() });
    await opened(hr.id, recordId, LATER);
    await opened(developer.id, other.recordId, LATER + 1, sam);
    const may = (await read(otherOwner))?.holders.map(
      (each) => each.mayReadOpenings,
    );
    expect(may).toEqual([undefined, true, true]);
    expect(await openedCopy(otherOwner, assignmentId)).toEqual({
      ...{ rows: [{ by: "hr", at: LATER }], more: false },
    });
    expect(await openedCopy(otherOwner, other.assignmentId)).toEqual({
      ...{ rows: [{ by: "developer", at: LATER + 1 }], more: false },
    });
  });

  test("the list has all of them with how it stands", async () => {
    await sign();
    await given({ userId: await colleague() });
    const holders = [
      { name: "Sam Sample", state: "toDo" },
      { name: "Pat Example", state: "signed" },
    ];
    for (const by of [owner, hr]) {
      expect((await list(by))[0]).toMatchObject({
        ...{ holders, holder: holders[0] },
      });
    }
  });
});

describe("the list", () => {
  test("has each document with who has it, the newest first, the same for everybody", async () => {
    await given(closed());
    const next = await publish("Next paper", owner.id);
    const edition = { editionLabel: "1.0", editionDate: MADE, act: "agreed" };
    const row = {
      ...{ ...edition, publishedAt: NEARLY_NOW, active: true },
      withdrawn: false,
    };
    const holder = { name: "Pat Example", state: "closed" };
    for (const by of Object.values(everybody())) {
      expect(await list(by)).toEqual([
        {
          ...{ ...row, taskId: next, title: "Next paper" },
          ...{ holder: null, holders: [] },
        },
        {
          ...{ ...row, taskId: paper, title: "Example paper" },
          ...{ holder, holders: [holder] },
        },
      ]);
    }
  });

  test("says which one was withdrawn, also when it is no longer in use", async () => {
    await publish("Next paper", owner.id, "d".repeat(64));
    await t.run(async (ctx) => {
      await ctx.db.insert("signWithdrawals", {
        ...{ sha256: SHA, ownerId: owner.id, at: LATER },
      });
      await ctx.db.patch(paper, { active: false });
    });
    for (const by of Object.values(everybody())) {
      expect(await list(by)).toMatchObject([
        { title: "Next paper", active: true, withdrawn: false },
        { title: "Example paper", active: false, withdrawn: true },
      ]);
    }
  });

  test("shows a refusal as to do, also to the owner account", async () => {
    await refuse(await given());
    for (const by of [owner, hr]) {
      expect((await list(by))[0]?.holder).toEqual({
        ...{ name: "Pat Example", state: "toDo" },
      });
    }
  });

  test("shows how it stands since it was given again", async () => {
    await given(closed());
    await sign();
    expect((await list(hr))[0]?.holder).toMatchObject({ state: "signed" });
  });
});

describe("who opened the signed copy", () => {
  test("the newest 10, newest first, and whether there are more", async () => {
    const { recordId } = await sign();
    for (let n = 1; n <= 10; n++) {
      await opened(n % 2 ? hr.id : owner.id, recordId, LATER + n);
    }
    const { rows, more } = await openedBy(owner);
    expect(more).toBe(false);
    expect(rows).toHaveLength(10);
    expect(rows[0]).toEqual({ by: "owner", at: LATER + 10 });
    await opened(hr.id, recordId, LATER + 11);
    const next = await openedBy(developer);
    expect(next.more).toBe(true);
    expect(next.rows).toHaveLength(10);
    expect(next.rows[0]).toEqual({ by: "hr", at: LATER + 11 });
  });

  test("has nothing of another signature by the same person", async () => {
    await sign();
    const other = await sign();
    const [first] = await t.run((ctx) => ctx.db.query("signRecords").collect());
    if (!first || first._id === other.recordId) throw new Error("no other");
    await opened(hr.id, first._id, LATER);
    expect(await openedBy(owner)).toEqual({ rows: [], more: false });
  });

  test("is for owners and the second account, by the same refusal whatever the ID", async () => {
    const { assignmentId, recordId } = await sign();
    await opened(hr.id, recordId, LATER);
    const rows = [{ by: "hr", at: LATER }];
    for (const by of [owner, developer, otherOwner]) {
      expect(await openedBy(by)).toEqual({ rows, more: false });
      expect(await openedCopy(by, assignmentId)).toEqual({ rows, more: false });
    }
    const refused = { data: NO_ACCESS };
    for (const by of [otherDeveloper, hr]) {
      for (const id of [paper, assignmentId, "nonsense"]) {
        await expect(openedBy(by, id)).rejects.toMatchObject(refused);
        await expect(openedCopy(by, id)).rejects.toMatchObject(refused);
      }
    }
  });

  test("has nothing for a task that isn't signed, and for any other ID", async () => {
    const other = await given({ kind: "video" });
    for (const id of [await given(), other, paper, worker, "nonsense", ""]) {
      expect(await openedCopy(owner, id)).toEqual({ rows: [], more: false });
    }
  });
});

describe("who can ask", () => {
  const asks = [list, read, openedBy, openedCopy];

  test("only accounts that may manage onboarding, by the permission alone", async () => {
    const manager = await person(t, "manager");
    for (const ask of asks) {
      await expect(ask(manager)).rejects.toMatchObject({ data: NO_ACCESS });
    }
    await permit(manager.id, "onboarding.manage", "grant");
    expect(await list(manager)).toHaveLength(1);
    expect(await read(manager)).toEqual(document());
    for (const by of [developer, otherOwner]) {
      await permit(by.id, "onboarding.manage", "deny");
      for (const ask of asks) {
        await expect(ask(by)).rejects.toMatchObject({ data: NO_ACCESS });
      }
    }
  });

  test("nobody without a session, and nothing but what is declared", async () => {
    const nobody = { ...hr, token: "nonsense" };
    for (const ask of asks) await expect(ask(nobody)).rejects.toThrow();
    const extra = { token: owner.token, taskId: paper, userId: worker };
    const refused = { data: ARGS_REFUSED };
    for (const fn of [api.paperState.document, api.paperState.openedBy]) {
      await expect(t.query(fn, extra)).rejects.toMatchObject(refused);
    }
    const more = { token: owner.token, assignmentId: "", taskId: paper };
    await expect(
      t.query(api.paperState.openedCopy, more),
    ).rejects.toMatchObject(refused);
    await expect(
      t.query(api.paperState.list, extra as { token: string }),
    ).rejects.toMatchObject(refused);
  });

  test("no answer has where a file is, an ID of one or of the signature, or a link", async () => {
    const { assignmentId, recordId } = await sign();
    await opened(hr.id, recordId, LATER);
    const file = await t.run((ctx) => ctx.db.query("signFiles").first());
    const hidden = [recordId, file?._id, file?.storageId, "secret/doc", "://"];
    const said = await Promise.all([
      ...Object.values(everybody()).map((by) => read(by)),
      ...[list(owner), openedBy(owner), list(hr)],
      openedCopy(owner, assignmentId),
    ]);
    for (const part of hidden) {
      expect(JSON.stringify(said)).not.toContain(part ?? "missing");
    }
  });
});

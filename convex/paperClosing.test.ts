import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  person,
  saveDocument,
  saveGiven,
  setup,
  type T,
} from "./testing.setup";

type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;
type AssignmentId = Id<"onboardingAssignments">;
type MessageId = Id<"onboardingMessages">;
type Signed = { id: UserId; token: string };

const NO_ACCESS = "You do not have access to that.";
const REFUSED =
  "Only the owner can close this one, because it was refused before.";
const WONT_SIGN =
  "Only the owner can close this one, because they said they don't want to sign it.";
const ENDED = "That task has already ended.";
const OWN = "You can't close your own task.";
const REASON = "Given by mistake";

let t: T;
/** The two accounts that run signing. */
let owner: Signed;
let developer: Signed;
/** Everybody else who may manage onboarding. */
let others: Signed[];
let worker: Signed;
let paper: TaskId;
let id: AssignmentId;
beforeEach(async () => {
  t = setup();
  owner = await person(t, "owner");
  developer = await person(t, "developer");
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer.id);
  others = [
    await person(t, "hr"),
    await second("owner"),
    await second("developer"),
  ];
  worker = await person(t, "employee");
  await change(worker.id, { workType: "contractor" });
  paper = await make("sign");
  id = await give(paper);
});
afterEach(() => vi.unstubAllEnvs());

/** A second owner or developer: signed in as a manager, then changed. */
async function second(role: "owner" | "developer"): Promise<Signed> {
  const signed = await person(t, "manager");
  await change(signed.id, { role, email: `second-${role}@example.com` });
  return signed;
}
const change = (userId: UserId, fields: Partial<Doc<"adminUsers">>) =>
  t.run((ctx) => ctx.db.patch(userId, fields));
const make = (kind: "sign" | "acknowledge") => {
  const file = { key: "secret/doc", sha256: "a".repeat(64), bytes: 1 };
  const document = {
    ...{ title: `Example ${kind}`, kind, audience: "both" as const },
    files: { bucket: "signing" as const, file },
  };
  return t.run((ctx) => saveDocument(ctx, owner.id, document));
};
const give = (taskId: TaskId, userId = worker.id): Promise<AssignmentId> =>
  t.run((ctx) => saveGiven(ctx, owner.id, userId, taskId));

const close = ({ token }: Signed, assignmentId = id, reason = REASON) =>
  t.mutation(api.onboarding.closeTask, { token, assignmentId, reason });
const patch = (fields: Partial<Doc<"onboardingAssignments">>, of = id) =>
  t.run((ctx) => ctx.db.patch(of, fields));
/** By hand: no public function records a refusal. */
const refuse = (of = id) => {
  const by = { by: worker.id, at: 5, givenOn: 4, how: "paper" as const };
  return patch({ refusal: { ...by, witness: { name: "Sam Example" } } }, of);
};
const say = (
  assignmentId = id,
  kind: Doc<"onboardingMessages">["kind"] = "wontSign",
) =>
  t.run(async (ctx): Promise<MessageId> => {
    const assignment = await ctx.db.get(assignmentId);
    if (!assignment) throw new Error("no assignment");
    const { userId } = assignment;
    return ctx.db.insert("onboardingMessages", {
      ...{ userId, assignmentId, kind, at: 5, text: "Not like this" },
    });
  });
const handle = ({ token }: Signed, messageId: MessageId) =>
  t.mutation(api.onboardingMessages.markHandled, { token, messageId });
const removeText = ({ token }: Signed, messageId: MessageId) =>
  t.mutation(api.onboardingMessages.removeText, { token, messageId });
const list = ({ token }: Signed) =>
  t.query(api.onboardingMessages.list, { token });
const listed = async (viewer: Signed) =>
  (await list(viewer)).messages.map(({ messageId }) => messageId);

const stored = () =>
  t.run(async (ctx) => ({
    people: await ctx.db.query("adminUsers").collect(),
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    messages: await ctx.db.query("onboardingMessages").collect(),
    audit: await ctx.db.query("auditLog").collect(),
  }));
/** Refused with exactly this, and nothing at all is different after it. */
async function refused(call: () => Promise<unknown>, message: string) {
  const before = await stored();
  await expect(call()).rejects.toMatchObject({ data: message });
  expect(await stored()).toEqual(before);
}

describe("closing a document to sign", () => {
  test.each([
    ["owner", "signingOwner"],
    ["developer", "signingDeveloper"],
  ] as const)("the %s that runs signing can", async (role, right) => {
    const by = role === "owner" ? owner : developer;
    expect(await close(by)).toBeNull();
    const { assignments, audit } = await stored();
    expect(assignments).toMatchObject([
      { state: "waived", ended: { by: by.id, reason: REASON } },
    ]);
    const row = assignments[0];
    // Field for field: another field would show here too.
    expect(
      audit.filter(({ action }) => action === "onboarding.waived"),
    ).toEqual([
      {
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        at: expect.any(Number),
        actorId: by.id,
        action: "onboarding.waived",
        targetId: worker.id,
        reason: REASON,
        after: {
          assignmentId: id,
          taskId: paper,
          versionId: row?.versionId,
          role,
          right,
        },
      },
    ]);
    await refused(() => close(by), ENDED);
  });

  test("nobody else can, and whatever happened they get one and the same answer", async () => {
    const state = async () => {
      for (const viewer of [...others, worker]) {
        for (const reason of [REASON, "", "123-45-6789"]) {
          await refused(() => close(viewer, id, reason), NO_ACCESS);
        }
      }
    };
    await state();
    await say();
    await state();
    await refuse();
    await state();
    await patch({ state: "waived" });
    await state();
  });

  test.each([
    ["missing", undefined],
    ["empty", ""],
    ["somebody who isn't an owner", "worker"],
  ])("nobody can while the owner account is %s", async (_, value) => {
    vi.stubEnv("ADMIN_OWNER_ID", value === "worker" ? worker.id : value);
    for (const viewer of [owner, developer, ...others]) {
      await refused(() => close(viewer), NO_ACCESS);
    }
  });

  test("nobody can close their own, and only those two are told why", async () => {
    for (const viewer of others) {
      const own = await give(paper, viewer.id);
      await refused(() => close(viewer, own), NO_ACCESS);
    }
    for (const viewer of [owner, developer]) {
      const own = await give(paper, viewer.id);
      await refused(() => close(viewer, own), OWN);
    }
  });

  test("the two accounts close each other's, nobody else can, and the same document of somebody else stays", async () => {
    const workers = () => t.run((ctx) => ctx.db.get(id));
    const before = await workers();
    for (const [by, holder] of [
      [owner, developer],
      [developer, owner],
    ] as const) {
      const theirs = await give(paper, holder.id);
      for (const viewer of others) {
        await refused(() => close(viewer, theirs), NO_ACCESS);
      }
      await close(by, theirs);
      expect(await t.run((ctx) => ctx.db.get(theirs))).toMatchObject({
        ...{ state: "waived", ended: { by: by.id } },
      });
    }
    expect(await workers()).toEqual(before);
    // Only this kind: for anything else the owner account's rank counts.
    const other = await give(await make("acknowledge"), developer.id);
    await refused(() => close(owner, other), NO_ACCESS);
  });

  test("only the owner can without a second account", async () => {
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", undefined);
    await refused(() => close(developer), NO_ACCESS);
    await close(owner);
  });

  test("somebody whose permission was taken away can't, and nobody does it for them", async () => {
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        ...{ userId: developer.id, permission: "onboarding.manage" },
        ...{ effect: "deny", reason: "test" },
        ...{ grantedBy: owner.id, createdAt: 1 },
      }),
    );
    for (const viewer of [developer, ...others]) {
      await refused(() => close(viewer), NO_ACCESS);
    }
  });

  test.each<[string, () => Promise<unknown>]>([
    ["it was recorded", refuse],
    ["they said they don't want to sign", say],
    ["that was handled", async () => handle(owner, await say())],
  ])("only the owner decides after a no: %s", async (what, no) => {
    await no();
    const message = what === "it was recorded" ? REFUSED : WONT_SIGN;
    await refused(() => close(developer), message);
    for (const viewer of others) await refused(() => close(viewer), NO_ACCESS);
    await close(owner);
    // Also the next time they have it.
    id = await give(paper);
    await refused(() => close(developer), message);
    await close(owner);
  });

  test.each<[string, (of: AssignmentId) => Promise<unknown>]>([
    [REFUSED, refuse],
    [WONT_SIGN, say],
  ])(
    "after a no of one of the two, the other one decides: %s",
    async (message, no) => {
      const theirs = await give(paper, developer.id);
      await no(theirs);
      await refused(() => close(developer, theirs), OWN);
      await close(owner, theirs);

      const owners = await give(paper, owner.id);
      await no(owners);
      await refused(() => close(owner, owners), OWN);
      for (const viewer of others) {
        await refused(() => close(viewer, owners), NO_ACCESS);
      }
      await close(developer, owners);
      // It decides about nobody else's.
      await no(id);
      await refused(() => close(developer), message);
    },
  );

  test.each<[string, () => Promise<unknown>]>([
    [
      "once it isn't in use",
      () => t.run((ctx) => ctx.db.patch(paper, { active: false })),
    ],
    [
      "of an account that is off",
      () => change(worker.id, { status: "deactivated" }),
    ],
    [
      "of somebody who became an employee",
      () => change(worker.id, { workType: "employee" }),
    ],
    [
      "of an account with another role",
      () => change(worker.id, { role: "hr" }),
    ],
  ])("works %s, for those two only", async (_, happened) => {
    await happened();
    for (const viewer of others) await refused(() => close(viewer), NO_ACCESS);
    await close(developer);
    expect((await stored()).assignments).toMatchObject([{ state: "waived" }]);
  });

  test("only this kind keeps the account's right, other tasks are closed as before", async () => {
    await close(developer);
    const other = await give(await make("acknowledge"));
    for (const viewer of [others[0] as Signed, developer]) {
      const one =
        viewer === developer ? await give(await make("acknowledge")) : other;
      await close(viewer, one);
    }
    const rows = (await stored()).audit.filter(
      ({ action }) => action === "onboarding.waived",
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]?.after).toMatchObject({ right: "signingDeveloper" });
    for (const { after } of rows.slice(1)) {
      expect(Object.keys(after as object).sort()).toEqual([
        "assignmentId",
        "taskId",
        "versionId",
      ]);
    }
  });
});

describe("I don't want to sign about a document to sign", () => {
  test("one of either account is for the other one alone", async () => {
    const no = await say(await give(paper, owner.id));
    for (const viewer of [owner, ...others]) {
      expect(await listed(viewer)).toEqual([]);
      await refused(() => handle(viewer, no), NO_ACCESS);
      await refused(() => removeText(viewer, no), NO_ACCESS);
    }
    expect((await list(developer)).messages).toMatchObject([
      { messageId: no, mayRemoveText: true },
    ]);
    await handle(developer, no);
    // Handled, it stays on that list and on no other.
    expect(await listed(developer)).toEqual([no]);
    expect(await listed(owner)).toEqual([]);
    await removeText(developer, no);
    const { messages } = await stored();
    expect(messages).toMatchObject([{ textRemovedAt: expect.any(Number) }]);

    const second = await say(await give(paper, developer.id));
    for (const viewer of [developer, ...others]) {
      expect(await listed(viewer)).not.toContain(second);
      await refused(() => handle(viewer, second), NO_ACCESS);
      await refused(() => removeText(viewer, second), NO_ACCESS);
    }
    expect(await listed(owner)).toEqual([second]);
    await handle(owner, second);
    await removeText(owner, second);
  });

  test("only the owner account sees it, and nobody else is told that there is more", async () => {
    const no = await say();
    const broken = await say(id, "broken");
    expect(await listed(owner)).toEqual([no, broken]);
    for (const viewer of [developer, ...others]) {
      expect(await list(viewer)).toMatchObject({ more: false });
      expect(await listed(viewer)).toEqual([broken]);
      expect(JSON.stringify(await list(viewer))).not.toContain("wontSign");
    }
  });

  test("it doesn't count towards what others can't be shown", async () => {
    for (let at = 0; at < 200; at++) await say(id, "broken");
    await say();
    expect(await list(developer)).toMatchObject({ more: false });
    expect(await list(owner)).toMatchObject({ more: true });
  });

  test("only the owner account marks it handled, and others get the answer for one that isn't there", async () => {
    const no = await say();
    for (const viewer of [developer, ...others]) {
      await refused(() => handle(viewer, no), NO_ACCESS);
    }
    await handle(owner, no);
    for (const viewer of [developer, ...others]) {
      await refused(() => handle(viewer, no), NO_ACCESS);
    }
  });

  test("HR reads and handles a question about the same document, and gets nothing about the no", async () => {
    const hr = others[0] as Signed;
    const [no, question] = [await say(), await say(id, "question")];
    expect(await listed(hr)).toEqual([question]);
    await handle(hr, question);
    await refused(() => handle(hr, no), NO_ACCESS);
    expect(await listed(hr)).toEqual([]);
    expect(await list(hr)).toMatchObject({ more: false });
    expect(await listed(owner)).toEqual([no]);
  });

  test("the owner account keeps seeing it once handled, after the open ones and before the rest", async () => {
    const [handled, broken] = [await say(), await say(id, "broken")];
    await handle(owner, handled);
    await handle(owner, await say(id, "broken"));
    const open = await say();
    expect(await listed(owner)).toEqual([open, handled, broken]);
    expect((await list(owner)).messages).toMatchObject([
      { handledAt: null },
      { handledAt: expect.any(Number) },
      { handledAt: null },
    ]);
    await close(owner);
    expect(await listed(owner)).toEqual([open, handled, broken]);
    for (const viewer of [developer, ...others]) {
      expect(await listed(viewer)).toEqual([broken]);
    }
  });

  test("about another task it is as before, next to one about this", async () => {
    const paperNo = await say();
    const no = await say(await give(await make("acknowledge")));
    expect(await listed(owner)).toEqual([paperNo, no]);
    for (const viewer of [developer, ...others]) {
      expect(await listed(viewer)).toEqual([no]);
    }
    await handle(others[0] as Signed, no);
    expect(await listed(owner)).toEqual([paperNo]);
  });
});

describe("a new role for somebody with a document to sign", () => {
  test.each(["owner", "developer"] as const)(
    "%s, also while it is open, and only those two can still close it",
    async (role) => {
      await t.mutation(api.people.setRole, {
        ...{ token: developer.token, userId: worker.id, role },
      });
      expect(await t.run((ctx) => ctx.db.get(worker.id))).toMatchObject({
        role,
      });
      expect((await stored()).assignments).toMatchObject([{ state: "open" }]);
      for (const viewer of others) {
        await refused(() => close(viewer), NO_ACCESS);
      }
      await close(developer);
      await close(owner, await give(paper));
      expect((await stored()).assignments).toMatchObject([
        { state: "waived" },
        { state: "waived" },
      ]);
    },
  );
});

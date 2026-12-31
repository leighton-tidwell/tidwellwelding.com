import type { FunctionArgs } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import type { MessageKind, TaskKind } from "./lib/onboarding";
import { makeTask, makeW9Task } from "./lib/onboardingCatalog";
import { ARGS_REFUSED } from "./lib/server";
import * as onboardingMessages from "./onboardingMessages";
import { argsOf, person, saveDocument, setup, type T } from "./testing.setup";

const NO_ACCESS = "You do not have access to that.";
const NOT_OPEN = "That task is not open for you.";
const NUMBER =
  "This looks like a Social Security, tax or card number. Take it out, then send again.";
const TEXT = "The sound stops halfway";
const KINDS = ["broken", "question", "wontSign"] as const;

type UserId = Id<"adminUsers">;
type AssignmentId = Id<"onboardingAssignments">;
type MessageId = Id<"onboardingMessages">;
type Signed = { id: UserId; token: string };

let t: T;
let hr: Signed;
let owner: Signed;
let developer: Signed;
let worker: Signed;
beforeEach(async () => {
  t = setup();
  hr = await person(t, "hr");
  owner = await person(t, "owner");
  developer = await person(t, "developer");
  worker = await person(t, "employee");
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

/** Its hash is the official form's: no other file makes the W-9 task. */
const BLANK_W9 = {
  key: "made-up/blank-w9",
  sha256: "2d420cbb4123dcf1fb82595b2359cfbb5d81f00b9df9d359fcc7af361d093f53",
  bytes: 1,
};

/** A new task of this kind on somebody's list, saved by hand. */
const give = (
  kind: TaskKind = "acknowledge",
  userId = worker.id,
): Promise<AssignmentId> =>
  t.run(async (ctx) => {
    const pin = (key: string) => ({ key, sha256: "a".repeat(64), bytes: 1 });
    const title = `Example ${kind}`;
    const make = async () => {
      if (kind === "taxform") {
        return (await makeW9Task(ctx, developer.id, BLANK_W9)).taskId;
      }
      if (kind === "video") {
        const access = await requireSession(ctx, developer.token);
        return makeTask(ctx, access, {
          kind,
          title,
          audience: undefined,
          files: { bucket: "resources", file: pin("video"), seconds: 60 },
        });
      }
      return saveDocument(ctx, developer.id, {
        kind,
        title,
        audience: "both",
        files: { bucket: "signing", file: pin("page") },
      });
    };
    const taskId = await make();
    const versionId = (await ctx.db.get(taskId))?.currentVersion;
    if (!versionId) throw new Error("No version");
    return ctx.db.insert("onboardingAssignments", {
      userId,
      taskId,
      versionId,
      kind,
      order: 1,
      assignedBy: developer.id,
      assignedAt: 1,
      state: "open",
    });
  });

const send = (
  assignmentId: AssignmentId,
  kind: MessageKind,
  text?: string,
  token = worker.token,
) =>
  t.mutation(api.onboardingMessages.send, { token, assignmentId, kind, text });
const list = (token: string) => t.query(api.onboardingMessages.list, { token });
const listed = async (token: string) =>
  (await list(token)).messages.map(({ messageId }) => messageId);
const handle = (token: string, messageId: MessageId) =>
  t.mutation(api.onboardingMessages.markHandled, { token, messageId });

/** A message saved by hand, with a time of its own. */
const put = (
  assignmentId: AssignmentId,
  at: number,
  fields: Partial<Doc<"onboardingMessages">> = {},
): Promise<MessageId> =>
  t.run((ctx) =>
    ctx.db.insert("onboardingMessages", {
      userId: worker.id,
      assignmentId,
      kind: "broken",
      at,
      ...fields,
    }),
  );

/** Everything a message could change. */
const stored = () =>
  t.run(async (ctx) => ({
    messages: await ctx.db.query("onboardingMessages").collect(),
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    audit: await ctx.db.query("auditLog").collect(),
  }));

/** Refused with exactly this, and nothing at all is different after it. */
async function refused(call: () => Promise<unknown>, message: string) {
  const before = await stored();
  await expect(call()).rejects.toMatchObject({ data: message });
  expect(await stored()).toEqual(before);
}

describe("sending a message", () => {
  test.each([
    ["video", "broken"],
    ["video", "question"],
    ["acknowledge", "broken"],
    ["acknowledge", "question"],
    ["acknowledge", "wontSign"],
    ["sign", "broken"],
    ["sign", "question"],
    ["sign", "wontSign"],
    ["taxform", "broken"],
    ["taxform", "question"],
  ] as const)("about a task of kind %s: %s", async (task, kind) => {
    const id = await give(task);
    const before = await stored();
    const from = Date.now();
    expect(await send(id, kind, `  ${TEXT}\n`)).toBeNull();

    const after = await stored();
    expect(after.assignments).toEqual(before.assignments);
    expect(after.messages).toEqual([
      {
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        userId: worker.id,
        assignmentId: id,
        kind,
        text: TEXT,
        at: expect.any(Number),
      },
    ]);
    expect(after.messages[0]?.at).toBeGreaterThanOrEqual(from);
    // Field for field: another field would show here too.
    expect(after.audit.slice(before.audit.length)).toEqual([
      {
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        at: expect.any(Number),
        actorId: worker.id,
        action: "onboarding.messageSent",
        targetId: worker.id,
        after: {
          messageId: after.messages[0]?._id,
          kind,
          assignmentId: id,
          taskId: before.assignments[0]?.taskId,
          versionId: before.assignments[0]?.versionId,
        },
      },
    ]);
  });

  test("somebody else's task, an ended one and one that is gone get the same refusal", async () => {
    const theirs = await give("sign", hr.id);
    const missing = await give();
    await t.run((ctx) => ctx.db.delete(missing));
    const ids = [theirs, missing];
    for (const state of ["done", "waived"] as const) {
      const ended = await give("video");
      await t.run((ctx) => ctx.db.patch(ended, { state }));
      ids.push(ended);
    }
    // Whatever else is wrong, only this refusal is given.
    for (const id of ids) {
      for (const text of [TEXT, "", "123-45-6789", "x".repeat(501)]) {
        await refused(() => send(id, "question", text), NOT_OPEN);
      }
      await refused(() => send(id, "wontSign"), NOT_OPEN);
    }
  });

  test("a video can't be answered with I don't want to sign", async () => {
    const id = await give("video");
    await refused(
      () => send(id, "wontSign", TEXT),
      "Videos have no signature. Choose another one.",
    );
  });

  test("the W-9 can't be answered with I don't want to sign", async () => {
    const id = await give("taxform");
    await refused(
      () => send(id, "wontSign", TEXT),
      "You can't send this about the W-9. Ask a question instead.",
    );
  });

  test("only a question needs text", async () => {
    const id = await give();
    // The last ones draw as nothing.
    for (const text of [undefined, "", " \n ", "?!", "\u200b", "\u3164"]) {
      await refused(() => send(id, "question", text), "Type your question.");
    }
    // Without anything to see it is no text, so the second one is the same.
    await send(id, "broken", "  ");
    await send(id, "broken", "\u200b \u2800");
    await send(id, "wontSign");
    const { messages } = await stored();
    expect(messages.map(({ kind }) => kind)).toEqual(["broken", "wontSign"]);
    for (const message of messages) expect(message).not.toHaveProperty("text");
  });

  test("500 characters are fine, and a longer text is refused, never cut", async () => {
    const id = await give();
    for (const kind of KINDS) {
      await refused(
        () => send(id, kind, "x".repeat(501)),
        "Keep the message to 500 characters or fewer.",
      );
    }
    // The length goes first, also with a number in the text.
    await refused(
      () => send(id, "question", `123-45-6789 ${"x".repeat(500)}`),
      "Keep the message to 500 characters or fewer.",
    );
    await send(id, "question", ` ${"x".repeat(500)} `);
    expect((await stored()).messages[0]?.text).toBe("x".repeat(500));
  });

  test("a Social Security, tax or card number is refused and never repeated", async () => {
    const logs = (["log", "warn", "error"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    );
    const id = await give();
    for (const number of [
      "123-45-6789",
      "12-3456789",
      "123456789",
      "4111 1111 1111 1111",
    ]) {
      for (const kind of KINDS) {
        const call = () => send(id, kind, `Mine is ${number}, right?`);
        await refused(call, NUMBER);
        const error = await call().catch((thrown: Error) => thrown);
        expect(`${error} ${JSON.stringify(error)}`).not.toContain(number);
      }
      expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(
        number,
      );
    }
    for (const log of logs) log.mockRestore();
    for (const text of ["123456789", "123456789 is it", "It is 123456789"]) {
      await refused(() => send(id, "question", text), NUMBER);
    }
    expect((await stored()).messages).toEqual([]);
    await send(id, "question", "Order 12345678, call 5550101234?");
    expect((await stored()).messages).toHaveLength(1);
  });

  test("more ways to write a private number are refused in a message and nothing is saved", async () => {
    const id = await give();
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
      for (const kind of KINDS) {
        const call = () => send(id, kind, `Mine is ${number}, right?`);
        await refused(call, NUMBER);
        const error = await call().catch((thrown: Error) => thrown);
        expect(`${error} ${JSON.stringify(error)}`).not.toMatch(/\d/);
      }
    }
    expect((await stored()).messages).toEqual([]);
    await send(id, "question", "Is it 5\u00bd x 6\u00bc in?");
    expect((await stored()).messages).toHaveLength(1);
  });

  test("the audit rows and the errors never hold the text", async () => {
    const id = await give();
    await send(id, "question", TEXT);
    const { audit } = await stored();
    expect(audit.at(-1)?.action).toBe("onboarding.messageSent");
    expect(JSON.stringify(audit)).not.toContain(TEXT);
    const error = await send(id, "question", TEXT.repeat(30)).catch(
      (thrown: Error) => thrown,
    );
    expect(error).toBeInstanceOf(Error);
    expect(`${error} ${JSON.stringify(error)}`).not.toContain(TEXT);
  });

  test("the same one again saves nothing until the first is handled", async () => {
    const id = await give();
    await send(id, "question", TEXT);
    const first = await stored();
    expect(await send(id, "question", ` ${TEXT} `)).toBeNull();
    expect(await stored()).toEqual(first);

    // Another text, another kind and another task are messages of their own.
    await send(id, "question", "Something else");
    await send(id, "broken", TEXT);
    await send(await give(), "question", TEXT);
    expect((await stored()).messages).toHaveLength(4);

    const messageId = first.messages[0]?._id;
    if (!messageId) throw new Error("No message");
    await t.run((ctx) =>
      ctx.db.patch(messageId, { handledAt: 9, handledBy: hr.id }),
    );
    await send(id, "question", TEXT);
    expect((await stored()).messages).toHaveLength(5);
  });

  test("ten an hour of one kind, for the person and not the session", async () => {
    // Two for each task: only so many of a kind can wait about one.
    const tasks: AssignmentId[] = [];
    for (let n = 0; n < 5; n++) tasks.push(await give());
    const [id] = tasks as [AssignmentId];
    const second = await t.mutation(api.auth.login, {
      email: "employee@example.com",
      password: "a-long-enough-password",
    });
    if (!second.ok || !second.token) throw new Error("No second session");
    for (let n = 0; n < 10; n++) {
      const task = tasks[n % 5] ?? id;
      await send(task, "broken", `Number ${n}`);
      // A double press doesn't count.
      await send(task, "broken", `Number ${n}`);
    }
    for (const token of [worker.token, second.token]) {
      for (const task of tasks) {
        await refused(
          () => send(task, "broken", "One more", token),
          "You've sent this kind of message 10 times in the last hour. Wait a while, then try again. The other kinds still work.",
        );
      }
    }
    await send(id, "wontSign");
    await send(id, "question", TEXT);
    await send(await give("sign", hr.id), "broken", TEXT, hr.token);
    expect((await stored()).messages).toHaveLength(13);
  });

  test("only three of one kind about one task wait to be handled", async () => {
    const id = await give();
    const full =
      "You already have 3 messages of this kind waiting about this task. You can send another once someone has dealt with one.";
    for (const kind of ["broken", "question"] as const) {
      for (let n = 0; n < 3; n++) await send(id, kind, `Number ${n}`);
      await refused(() => send(id, kind, "One more"), full);
    }
    // A double press is still no error.
    await send(id, "broken", "Number 0");
    expect((await stored()).messages).toHaveLength(6);

    // Another kind and another task aren't held up.
    await send(id, "wontSign");
    await send(await give(), "broken", "One more");
    for (const text of ["No", "Still no"]) await send(id, "wontSign", text);
    await refused(() => send(id, "wontSign", "One more"), full);

    // One handled makes room for one.
    const [first] = (await stored()).messages;
    if (!first) throw new Error("No message");
    await handle(hr.token, first._id);
    await send(id, "broken", "One more");
    await refused(() => send(id, "broken", "And another"), full);
  });

  test("a signed-out person can't send", async () => {
    const id = await give();
    await t.mutation(api.auth.logout, { token: worker.token });
    const before = await stored();
    for (const token of [worker.token, "nothing"]) {
      await expect(send(id, "broken", TEXT, token)).rejects.toThrow();
    }
    expect(await stored()).toEqual(before);
  });

  test("takes the task, the kind and the text, and nothing about who or when", async () => {
    const id = await give();
    expect(
      Object.keys(
        JSON.parse(argsOf(onboardingMessages.send as never)).value,
      ).sort(),
    ).toEqual(["assignmentId", "kind", "text", "token"]);
    for (const extra of [{ userId: hr.id }, { at: 1 }, { kind: "praise" }]) {
      const args = {
        token: worker.token,
        assignmentId: id,
        kind: "broken",
        ...extra,
      } as FunctionArgs<typeof api.onboardingMessages.send>;
      await refused(
        () => t.mutation(api.onboardingMessages.send, args),
        ARGS_REFUSED,
      );
    }
  });
});

describe("the list", () => {
  test("holds who, which task and what they said, also after the task ended", async () => {
    const id = await give("video");
    await send(id, "broken", TEXT);
    const row = await t.run((ctx) => ctx.db.get(id));
    const [message] = (await stored()).messages;
    const expected = {
      messageId: message?._id,
      kind: "broken",
      text: TEXT,
      textRemoved: false,
      mayRemoveText: false,
      at: message?.at,
      userId: worker.id,
      name: "employee",
      assignmentId: id,
      taskId: row?.taskId,
      versionId: row?.versionId,
      taskKind: "video",
      title: "Example video",
      state: "open",
      handledAt: null,
    };
    // Field for field: another field would show here too.
    expect(await list(hr.token)).toEqual({ messages: [expected], more: false });
    await t.run((ctx) => ctx.db.patch(id, { state: "waived" }));
    expect(await list(hr.token)).toEqual({
      messages: [{ ...expected, state: "waived" }],
      more: false,
    });
  });

  test("I don't want to sign comes first, then the oldest, without the handled ones", async () => {
    const id = await give();
    const [late, early, no, handled, laterNo] = [
      await put(id, 40),
      await put(id, 10, { kind: "question", text: TEXT }),
      await put(id, 30, { kind: "wontSign" }),
      await put(id, 5, { handledAt: 6, handledBy: hr.id }),
      await put(id, 50, { kind: "wontSign" }),
    ];
    const shown = await listed(hr.token);
    expect(shown).toEqual([no, laterNo, early, late]);
    expect(shown).not.toContain(handled);
  });

  test("everyone sees the people below them, an owner everybody, and nobody themselves", async () => {
    const manager = await person(t, "manager");
    const from: Record<string, UserId> = {
      worker: worker.id,
      manager: manager.id,
      hr: hr.id,
      otherHr: await account({ role: "hr" }),
      owner: owner.id,
      otherOwner: await account({ role: "owner" }),
      developer: developer.id,
      otherDeveloper: await account({ role: "developer" }),
    };
    const ids: Record<string, MessageId> = {};
    for (const [who, userId] of Object.entries(from)) {
      ids[who] = await put(await give("sign", userId), 1, { userId });
    }
    const sees: [Signed, string[]][] = [
      [hr, ["worker", "manager"]],
      [owner, Object.keys(from).filter((who) => who !== "owner")],
      [developer, Object.keys(from).filter((who) => who !== "developer")],
    ];
    for (const [viewer, whom] of sees) {
      expect(await listed(viewer.token)).toEqual(whom.map((who) => ids[who]));
      for (const [who, messageId] of Object.entries(ids)) {
        if (whom.includes(who)) continue;
        await refused(() => handle(viewer.token, messageId), NO_ACCESS);
      }
    }
  });

  test("without the permission there is no list, and nothing to handle", async () => {
    const messageId = await put(await give(), 1);
    const manager = await person(t, "manager");
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        userId: hr.id,
        permission: "onboarding.manage",
        effect: "deny",
        reason: "test",
        grantedBy: owner.id,
        createdAt: 1,
      }),
    );
    for (const { token } of [worker, manager, hr]) {
      await refused(() => list(token), NO_ACCESS);
      await refused(() => handle(token, messageId), NO_ACCESS);
    }
  });

  test("newer and older messages the caller may not see don't push out one they may", async () => {
    const other = await account({ role: "hr" });
    const [theirs, mine] = [await give("sign", other), await give()];
    for (let at = -1; at < 200; at++) await put(theirs, at, { userId: other });
    const one = await put(mine, 200);
    for (let at = 201; at < 401; at++) await put(theirs, at, { userId: other });
    const shown = await list(hr.token);
    expect(shown.messages.map(({ messageId }) => messageId)).toEqual([one]);
    expect(shown.more).toBe(false);
  });

  test("gives 200, and says when there are more", async () => {
    const id = await give();
    const ids: MessageId[] = [];
    for (let at = 0; at < 200; at++) ids.push(await put(id, at));
    expect(await list(hr.token)).toMatchObject({ more: false });
    expect(await listed(hr.token)).toEqual(ids);
    const no = await put(id, 900, { kind: "wontSign" });
    expect(await list(hr.token)).toMatchObject({ more: true });
    expect(await listed(hr.token)).toEqual([no, ...ids.slice(0, 199)]);
  });
});

describe("marking one handled", () => {
  test("changes that message and nothing else, once", async () => {
    const id = await give();
    const [one, other] = [
      await put(id, 1, { kind: "wontSign", text: TEXT }),
      await put(id, 2),
    ];
    const before = await stored();
    expect(await handle(hr.token, one)).toBeNull();
    const after = await stored();
    expect(after.assignments).toEqual(before.assignments);
    expect(after.messages).toEqual([
      {
        ...before.messages[0],
        handledAt: expect.any(Number),
        handledBy: hr.id,
      },
      before.messages[1],
    ]);
    expect(after.audit.slice(before.audit.length)).toEqual([
      {
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        at: expect.any(Number),
        actorId: hr.id,
        action: "onboarding.messageHandled",
        targetId: worker.id,
        after: {
          messageId: one,
          kind: "wontSign",
          assignmentId: id,
          taskId: before.assignments[0]?.taskId,
          versionId: before.assignments[0]?.versionId,
        },
      },
    ]);
    expect(await listed(owner.token)).toEqual([other]);

    // A double press is fine, and somebody else is told.
    expect(await handle(hr.token, one)).toBeNull();
    expect(await stored()).toEqual(after);
    await refused(
      () => handle(owner.token, one),
      "Someone already dealt with this.",
    );
  });

  test("one that is gone, or from a person who is, gets the refusal of one they may not see", async () => {
    const id = await give();
    const missing = await put(id, 1);
    const leaver = await account({ role: "employee" });
    const orphan = await put(id, 2, { userId: leaver });
    await t.run(async (ctx) => {
      await ctx.db.delete(missing);
      await ctx.db.delete(leaver);
    });
    for (const { token } of [hr, owner, developer]) {
      await refused(() => handle(token, missing), NO_ACCESS);
      await refused(() => handle(token, orphan), NO_ACCESS);
    }
    expect(await listed(owner.token)).toEqual([]);
  });

  test("the sender can say it again, and still only the owner closes the task", async () => {
    vi.stubEnv("ADMIN_OWNER_ID", owner.id);
    const id = await give();
    await send(id, "wontSign");
    const [first] = await listed(hr.token);
    if (!first) throw new Error("No message");
    await handle(hr.token, first);
    const close = (token: string) =>
      t.mutation(api.onboarding.closeTask, {
        token,
        assignmentId: id,
        reason: "Given by mistake",
      });
    await refused(
      () => close(hr.token),
      "Only the owner can close this one, because they said they don't want to sign it.",
    );
    await send(id, "wontSign");
    expect(await listed(hr.token)).toHaveLength(1);
    await close(owner.token);
    // Ending the task handles nothing.
    expect(await listed(hr.token)).toHaveLength(1);
  });

  test("neither the audit row nor the error holds the text", async () => {
    const messageId = await put(await give(), 1, { text: TEXT });
    await handle(hr.token, messageId);
    const error = await handle(owner.token, messageId).catch(
      (thrown: Error) => thrown,
    );
    expect(error).toBeInstanceOf(Error);
    expect(`${error} ${JSON.stringify(error)}`).not.toContain(TEXT);
    expect(JSON.stringify((await stored()).audit)).not.toContain(TEXT);
  });

  test("a signed-out person can't list or handle", async () => {
    const messageId = await put(await give(), 1);
    expect((await list(hr.token)).messages).toHaveLength(1);
    await t.mutation(api.auth.logout, { token: hr.token });
    const before = await stored();
    for (const token of [hr.token, "nothing"]) {
      await expect(list(token)).rejects.toThrow();
      await expect(handle(token, messageId)).rejects.toThrow();
    }
    expect(await stored()).toEqual(before);
  });

  test("listing and handling take nothing about who, how many or when", async () => {
    const messageId = await put(await give(), 1);
    const { token } = hr;
    for (const extra of [{ userId: worker.id }, { limit: 1000 }, { at: 1 }]) {
      await refused(
        () => t.query(api.onboardingMessages.list, { token, ...extra }),
        ARGS_REFUSED,
      );
      await refused(
        () =>
          t.mutation(api.onboardingMessages.markHandled, {
            token,
            messageId,
            ...extra,
          }),
        ARGS_REFUSED,
      );
    }
  });
});

describe("removing the text", () => {
  beforeEach(() => vi.stubEnv("ADMIN_OWNER_ID", owner.id));

  const remove = (token: string, messageId: MessageId) =>
    t.mutation(api.onboardingMessages.removeText, { token, messageId });

  test("takes out the text and nothing else, once, with one audit row", async () => {
    const id = await give();
    const one = await put(id, 1, { kind: "wontSign", text: TEXT });
    await put(id, 2, { text: "Another" });
    const before = await stored();
    expect(await remove(owner.token, one)).toBeNull();
    const after = await stored();
    const { text: _, ...rest } = before.messages[0] ?? {};
    expect(after.assignments).toEqual(before.assignments);
    expect(after.messages).toEqual([
      { ...rest, textRemovedAt: expect.any(Number) },
      before.messages[1],
    ]);
    expect(after.audit.slice(before.audit.length)).toEqual([
      {
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        at: expect.any(Number),
        actorId: owner.id,
        action: "onboarding.messageTextRemoved",
        targetId: worker.id,
        after: {
          messageId: one,
          kind: "wontSign",
          assignmentId: id,
          taskId: before.assignments[0]?.taskId,
          versionId: before.assignments[0]?.versionId,
        },
      },
    ]);
    expect(JSON.stringify(after)).not.toContain(TEXT);

    expect(await remove(owner.token, one)).toBeNull();
    expect(await stored()).toEqual(after);
  });

  test("works for a handled one, which stays handled", async () => {
    const at = { handledAt: 5, handledBy: hr.id };
    const messageId = await put(await give(), 1, { text: TEXT, ...at });
    await remove(owner.token, messageId);
    const [message] = (await stored()).messages;
    expect(message).toMatchObject(at);
    expect(message).not.toHaveProperty("text");
  });

  test("works for the owner's own message, which the list never shows them", async () => {
    const id = await give("acknowledge", owner.id);
    await send(id, "broken", TEXT, owner.token);
    expect(await listed(owner.token)).toEqual([]);
    const [own] = (await stored()).messages;
    if (!own) throw new Error("No message");
    await remove(owner.token, own._id);
    const { text: _, ...rest } = own;
    const after = await stored();
    expect(after.messages).toEqual([
      { ...rest, textRemovedAt: expect.any(Number) },
    ]);
    expect(after.audit.at(-1)).toMatchObject({
      action: "onboarding.messageTextRemoved",
      actorId: owner.id,
      targetId: owner.id,
    });
    expect(JSON.stringify(after)).not.toContain(TEXT);
  });

  test("a message without a text stays as it is", async () => {
    const messageId = await put(await give(), 1);
    const before = await stored();
    expect(await remove(owner.token, messageId)).toBeNull();
    expect(await stored()).toEqual(before);
  });

  test("everybody else is refused, and so is the owner's account once it isn't one", async () => {
    const messageId = await put(await give(), 1, { text: TEXT });
    const others = [worker, hr, developer, await person(t, "manager")];
    for (const { token } of others) {
      await refused(() => remove(token, messageId), NO_ACCESS);
    }
    // Another owner.
    await t.run((ctx) => ctx.db.patch(developer.id, { role: "owner" }));
    await refused(() => remove(developer.token, messageId), NO_ACCESS);
    await t.run((ctx) => ctx.db.patch(owner.id, { role: "developer" }));
    await refused(() => remove(owner.token, messageId), NO_ACCESS);
  });

  test("without the setting nobody can", async () => {
    vi.stubEnv("ADMIN_OWNER_ID", undefined);
    const messageId = await put(await give(), 1, { text: TEXT });
    for (const { token } of [owner, developer, hr]) {
      await refused(() => remove(token, messageId), NO_ACCESS);
    }
  });

  test("one that is gone is refused, and so are a signed-out person and another field", async () => {
    const id = await give();
    const [gone, messageId] = [
      await put(id, 1),
      await put(id, 2, { text: TEXT }),
    ];
    await t.run((ctx) => ctx.db.delete(gone));
    await refused(() => remove(owner.token, gone), NO_ACCESS);
    await refused(
      () =>
        t.mutation(api.onboardingMessages.removeText, {
          token: owner.token,
          messageId,
          ...{ text: "Something else" },
        }),
      ARGS_REFUSED,
    );
    await t.mutation(api.auth.logout, { token: owner.token });
    await expect(remove(owner.token, messageId)).rejects.toThrow();
    expect((await stored()).messages).toMatchObject([{ text: TEXT }]);
  });

  test("the list says who may, and that the text was removed", async () => {
    const id = await give();
    const messageId = await put(id, 1, { text: TEXT });
    await put(id, 2);
    const hints = async (token: string) =>
      (await list(token)).messages.map((row) => [
        row.text,
        row.textRemoved,
        row.mayRemoveText,
      ]);
    const none = [null, false, false];
    expect(await hints(owner.token)).toEqual([[TEXT, false, true], none]);
    for (const { token } of [hr, developer]) {
      expect(await hints(token)).toEqual([[TEXT, false, false], none]);
    }
    await remove(owner.token, messageId);
    for (const { token } of [owner, hr, developer]) {
      expect(await hints(token)).toEqual([[null, true, false], none]);
    }
  });

  test("a handled one that stays on the owner's list says its text was removed", async () => {
    const at = { handledAt: 5, handledBy: owner.id };
    const no = { kind: "wontSign", text: TEXT, ...at } as const;
    const messageId = await put(await give("sign"), 1, no);
    const [before] = (await list(owner.token)).messages;
    expect(before).toMatchObject({ text: TEXT, mayRemoveText: true });
    await remove(owner.token, messageId);
    expect((await list(owner.token)).messages).toEqual([
      { ...before, text: null, textRemoved: true, mayRemoveText: false },
    ]);
  });

  test("an I don't want to sign still counts, and only the owner closes the task", async () => {
    const id = await give();
    await send(id, "wontSign", TEXT);
    const [messageId] = await listed(owner.token);
    if (!messageId) throw new Error("No message");
    await remove(owner.token, messageId);
    expect(await listed(hr.token)).toEqual([messageId]);
    await refused(
      () =>
        t.mutation(api.onboarding.closeTask, {
          token: hr.token,
          assignmentId: id,
          reason: "Given by mistake",
        }),
      "Only the owner can close this one, because they said they don't want to sign it.",
    );
  });

  test("one without a text is saved beside one that lost its text", async () => {
    const id = await give();
    await send(id, "broken", TEXT);
    const [messageId] = await listed(owner.token);
    if (!messageId) throw new Error("No message");
    await remove(owner.token, messageId);
    await send(id, "broken");
    await send(id, "broken");
    expect((await stored()).messages).toHaveLength(2);
  });
});

test("a person's own list says what they sent, when, and whether it was handled", async () => {
  const [id, ended] = [await give(), await give("video")];
  const at = { handledAt: 90, handledBy: hr.id };
  // The newest that isn't handled goes before a newer one that is.
  await put(id, 10);
  await put(id, 20, { text: TEXT });
  await put(id, 30, at);
  // All handled: the newest.
  await put(id, 40, { kind: "question", text: TEXT, ...at });
  await put(id, 50, { kind: "question", text: "Another", ...at });
  await put(ended, 60);
  await t.run((ctx) => ctx.db.patch(ended, { state: "waived" }));

  const mine = await t.query(api.onboarding.mine, { token: worker.token });
  const sent = new Map(mine.tasks.map((row) => [row.assignmentId, row.sent]));
  expect(sent.get(id)).toEqual([
    { kind: "broken", at: 20, handled: false },
    { kind: "question", at: 50, handled: true },
  ]);
  expect(sent.get(ended)).toEqual([]);
  expect(JSON.stringify(mine)).not.toContain(TEXT);
  expect(JSON.stringify(mine)).not.toContain(hr.id);
});

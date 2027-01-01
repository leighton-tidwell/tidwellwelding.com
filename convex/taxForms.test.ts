import type { FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { currentWording } from "./lib/consent";
import { everyRow, setLock, setSwitches } from "./lock.setup";
import { person, setup, type T } from "./testing.setup";

type Wording = { version: string; wording: string; sha256: string };
/** The wording to agree to: a made-up one that counts as checked, one that is a
 * draft, or the real one. */
const wording = vi.hoisted(() => ({
  now: "real" as Wording | "draft" | "real",
}));
vi.mock("./lib/consent", async (importActual) => {
  const real = await importActual<typeof import("./lib/consent")>();
  const checkedWording = async () => {
    if (wording.now === "real") return await real.checkedWording();
    if (wording.now === "draft") throw new Error("Still a draft");
    return wording.now;
  };
  return { ...real, checkedWording };
});

const KEY = "made-up-server-key-of-forty-characters-x";
const PASSWORD = "a-long-enough-password";
const NAME = "Pat Example";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOBODY = { code: "noSignIn" };
const CONSENT = { version: "test-1", wording: "I agree.", sha256: "" };

type Signed = { id: Id<"adminUsers">; token: string };
type Started = FunctionReturnType<typeof api.taxForms.start>;
type Proof = Extract<Started, { proof: unknown }>["proof"];

let t: T;
let owner: Signed;
let worker: Signed;
let assignmentId: Id<"onboardingAssignments">;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("W9_SERVER_KEY", KEY);
  wording.now = CONSENT;
  t = setup();
  [owner, worker] = [await person(t, "owner"), await person(t, "employee")];
  await setWorker({ name: NAME, workType: "contractor" });
  await turn(true);
  await t.mutation(internal.w9Task.make, {
    createdBy: owner.id,
    file: {
      key: "made-up/blank-w9",
      sha256:
        "2d420cbb4123dcf1fb82595b2359cfbb5d81f00b9df9d359fcc7af361d093f53",
      bytes: 1000,
    },
  });
  assignmentId = await give(worker);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);
const setWorker = (fields: Partial<Doc<"adminUsers">>) =>
  t.run((ctx) => ctx.db.patch(worker.id, fields));
const turn = (w9On: boolean) => setSwitches(t, owner.id, { w9On });
async function give(to: Signed) {
  const taskId = await t.run(async (ctx) => {
    const tasks = await ctx.db.query("onboardingTasks").collect();
    return tasks[0]?._id as Id<"onboardingTasks">;
  });
  const { token } = owner;
  await t.mutation(api.onboarding.assign, {
    token,
    userId: to.id,
    taskIds: [taskId],
  });
  return await t.run(async (ctx) => {
    const rows = await ctx.db.query("onboardingAssignments").collect();
    const row = rows.findLast(({ userId }) => userId === to.id);
    if (!row) throw new Error("Not given");
    return row._id;
  });
}
const close = () =>
  t.mutation(api.onboarding.closeTask, {
    token: owner.token,
    assignmentId,
    reason: "Example reason",
  });
const signOut = () => t.mutation(api.auth.logout, { token: worker.token });
async function signInAgain(): Promise<string> {
  const email = "employee@example.com";
  const result = await t.mutation(api.auth.login, {
    email,
    password: PASSWORD,
  });
  if (!result.ok || !result.token) throw new Error("No sign-in");
  return result.token;
}

const state = (token = worker.token, serverKey = KEY) =>
  t.mutation(api.taxForms.state, { serverKey, token });
const start = (token = worker.token) =>
  t.mutation(api.taxForms.start, { serverKey: KEY, token });
async function checked(token = worker.token): Promise<Proof> {
  const answer: { code: string } | { proof: Proof } = await start(token);
  if ("code" in answer) throw new Error(`Not started: ${answer.code}`);
  return answer.proof;
}
const file = (recordId: string) => ({
  name: `w9/${recordId}/full`,
  sha256: "a".repeat(64),
  wrappedKey: new ArrayBuffer(64),
});
const statusOf = (attemptId: string, token = worker.token) =>
  t.mutation(api.taxForms.status, { serverKey: KEY, token, attemptId });
/** As if signing it had begun, which nothing does yet. Gives the time. */
const beginByHand = (attemptId: Id<"taxFormAttempts">) =>
  t.run(async (ctx) => {
    const at = Date.now();
    const begun = { at, recordId: "0".repeat(32), version: 1 };
    await ctx.db.patch(attemptId, { status: "pending", begun });
    return at;
  });

const attempts = () =>
  t.run((ctx) => ctx.db.query("taxFormAttempts").collect());
/** Nothing at all is written by the call. */
async function unchanged<R>(call: () => Promise<R>): Promise<R> {
  const before = await everyRow(t);
  const answer = await call();
  expect(await everyRow(t)).toEqual(before);
  return answer;
}

/** What can change under a person's hands, and what is answered then. */
const CHANGES: [string, () => Promise<unknown>, Started | "fine"][] = [
  ["the switch goes off", () => turn(false), { code: "off" }],
  [
    "the wording is a draft again",
    async () => {
      wording.now = "draft";
    },
    { code: "off" },
  ],
  [
    "they lose their role",
    () => setWorker({ role: undefined }),
    { code: "off" },
  ],
  ["the task is closed", () => close(), { code: "notOpen" }],
  [
    "they become an employee",
    () =>
      t.mutation(api.people.setWorkType, {
        token: owner.token,
        userId: worker.id,
        workType: "employee",
      }),
    { code: "notOpen" },
  ],
  [
    "the task is closed and given again",
    async () => {
      await close();
      await give(worker);
    },
    "fine",
  ],
  [
    "another version was signed",
    () => addForms([Date.now() - 2 * DAY]),
    "fine",
  ],
  [
    "the wording changes",
    async () => {
      wording.now = { ...CONSENT, version: "test-2" };
    },
    "fine",
  ],
  [
    "the quota is used up",
    () => addForms([Date.now(), Date.now(), Date.now()]),
    { code: "limited" },
  ],
];

/** Signed forms put there by hand, as if signed at these times. */
const addForms = (times: number[]) =>
  t.run(async (ctx) => {
    const session = await ctx.db.query("adminSessions").first();
    if (!session) throw new Error("No session");
    for (const [i, signedAt] of times.entries()) {
      const recordId = `made-up-${i}`;
      await ctx.db.insert("taxForms", {
        recordId,
        userId: worker.id,
        subject: assignmentId,
        version: i + 1,
        formRevision: "2024-03",
        file: file(recordId),
        keyNumber: 7,
        consentVersion: CONSENT.version,
        signedAt,
        sessionId: session._id,
        sessionStartedAt: 1,
        passwordSetAt: 1,
        passwordSetFrom: null,
        earlierPasswordOnRecord: false,
        linkSent: null,
        nameDiffers: false,
        nameChanged: false,
      });
    }
  });

describe("the server key", () => {
  test.each([
    ["unset", undefined, ""],
    ["empty", "", ""],
    ["short", "short-key", "short-key"],
    ["wrong", KEY, `${KEY.slice(0, -1)}y`],
    ["missing from the call", KEY, ""],
  ])("every function refuses a key that is %s", async (_, set, serverKey) => {
    const proof = await checked();
    vi.stubEnv("W9_SERVER_KEY", set);
    const { token } = worker;
    const { attemptId } = proof;
    const calls = {
      state: () => state(token, serverKey),
      start: () => t.mutation(api.taxForms.start, { serverKey, token }),
      status: () =>
        t.mutation(api.taxForms.status, { serverKey, token, attemptId }),
    };
    // So that a new function can't be left out here.
    const all = Object.keys(await import("./taxForms"));
    expect(Object.keys(calls).sort()).toEqual(all.sort());
    for (const call of Object.values(calls)) {
      await unchanged(() =>
        expect(call()).rejects.toMatchObject({
          data: "You do not have access to that.",
        }),
      );
    }
  });
});

describe("the first one", () => {
  test("is for the task, and little is kept of a check", async () => {
    expect(await unchanged(() => state())).toEqual({
      canSign: true,
      consent: { version: CONSENT.version, text: CONSENT.wording },
      signed: null,
      attempt: null,
    });
    const proof = await checked();
    const { attemptId, sessionId } = proof;
    expect(proof).toEqual({
      attemptId,
      userId: worker.id,
      sessionId,
      subject: assignmentId,
      previousVersion: 0,
      consentVersion: CONSENT.version,
      formRevision: "2024-03",
    });
    // Its time can be a moment after the clock's.
    expect(await attempts()).toEqual([
      {
        _id: attemptId,
        _creationTime: expect.any(Number),
        userId: worker.id,
        sessionId,
        subject: assignmentId,
        startedAt: expect.any(Number),
        status: "ready",
      },
    ]);
    expect(await state()).toMatchObject({
      attempt: { attemptId, status: "ready" },
    });
  });

  test("somebody with no work type can sign, and an owner without one can't", async () => {
    await setWorker({ workType: undefined });
    expect(await state()).toMatchObject({ canSign: true });
    await setWorker({ role: "owner" });
    expect(await state()).toMatchObject({ canSign: false, consent: null });
    expect(await start()).toEqual({ code: "notOpen" });
  });
});

test("two open tasks are refused, not chosen between", async () => {
  await t.run(async (ctx) => {
    const task = await ctx.db.get(assignmentId);
    if (!task) throw new Error("Not given");
    const { _id, _creationTime, ...fields } = task;
    await ctx.db.insert("onboardingAssignments", fields);
  });
  expect(await state()).toMatchObject({ canSign: false, consent: null });
  expect(await start()).toEqual({ code: "notOpen" });
});

describe("a newer one", () => {
  test("is for no task, once the task is done", async () => {
    await addForms([Date.now() - 1]);
    await t.run((ctx) => ctx.db.patch(assignmentId, { state: "done" }));
    expect(await state()).toMatchObject({
      canSign: true,
      signed: { recordId: "made-up-0", version: 1 },
    });
    expect(await checked()).toMatchObject({
      subject: "update",
      previousVersion: 1,
    });
  });

  test("needs a task that ended as done", async () => {
    await addForms([Date.now() - 1]);
    await close();
    expect(await start()).toEqual({ code: "notOpen" });
  });

  test("needs a signed one", async () => {
    await t.run((ctx) => ctx.db.patch(assignmentId, { state: "done" }));
    expect(await start()).toEqual({ code: "notOpen" });
  });

  test("three in 24 hours, then no more until the first is that old", async () => {
    const now = Date.now();
    await addForms([now, now, now]);
    expect(await state()).toMatchObject({
      canSign: false,
      consent: null,
      signed: { recordId: "made-up-2", version: 3, signedAt: now },
    });
    expect(await start()).toEqual({ code: "limited" });
    vi.setSystemTime(now + DAY - 1000);
    // Signed out by then, so ask as from a new sign-in.
    const token = await signInAgain();
    expect(await start(token)).toEqual({ code: "limited" });
    vi.setSystemTime(now + DAY);
    expect(await state(token)).toMatchObject({ canSign: true });
    expect(await start(token)).toHaveProperty("proof");
  });
});

test("the real wording is given word for word", async () => {
  wording.now = "real";
  const { version, wording: text } = await currentWording();
  expect(await state()).toMatchObject({
    canSign: true,
    consent: { version, text },
  });
  expect(await checked()).toMatchObject({ consentVersion: version });
});

describe("checking the form", () => {
  test.each(CHANGES)("when %s", async (_, change, answer) => {
    await change();
    const got = await start();
    if (answer === "fine") {
      expect(got).toHaveProperty("proof");
    } else {
      expect(got).toEqual(answer);
      expect(await state()).toMatchObject({ canSign: false, consent: null });
    }
  });

  test("the 21st in 15 minutes is refused, for that person only", async () => {
    for (let i = 0; i < 20; i++) await checked();
    expect(await unchanged(() => start())).toEqual({ code: "limited" });
    const other = await person(t, "manager");
    expect(await start(other.token)).toEqual({ code: "notOpen" });
    wait(15 * MINUTE);
    expect(await start()).toHaveProperty("proof");
  });

  test("a refused check counts too", async () => {
    await turn(false);
    for (let i = 0; i < 20; i++) expect(await start()).toEqual({ code: "off" });
    expect(await start()).toEqual({ code: "limited" });
  });

  test("again ends the earlier one, but not one that has begun", async () => {
    const first = await checked();
    const second = await checked();
    expect(await statusOf(first.attemptId)).toEqual({ status: "expired" });
    const at = await beginByHand(second.attemptId);
    expect(await unchanged(() => start())).toEqual({ code: "pending" });
    vi.setSystemTime(at + 5 * MINUTE - 1000);
    expect(await statusOf(second.attemptId)).toEqual({ status: "pending" });
    vi.setSystemTime(at + 5 * MINUTE);
    expect(await statusOf(second.attemptId)).toEqual({ status: "expired" });
    expect(await start()).toHaveProperty("proof");
    expect((await attempts()).map(({ status }) => status)).toEqual([
      "expired",
      "expired",
      "ready",
    ]);
  });
});

test("open tasks that lock the console don't stop them", async () => {
  await setLock(t, true);
  const me = await t.query(api.people.me, { token: worker.token });
  expect(me).toMatchObject({ locked: true });
  const { attemptId } = await checked();
  expect(await state()).toMatchObject({ canSign: true });
  expect(await statusOf(attemptId)).toEqual({ status: "ready" });
});

describe("nobody signed in", () => {
  test.each([
    ["signed out", () => signOut()],
    [
      "deactivated",
      () =>
        t.mutation(api.people.setActive, {
          token: owner.token,
          userId: worker.id,
          active: false,
        }),
    ],
    // The sign-in row is still there, and must not count.
    ["marked deactivated", () => setWorker({ status: "deactivated" })],
    [
      "run out",
      () =>
        t.run(async (ctx) => {
          for (const { _id } of await ctx.db.query("adminSessions").collect()) {
            await ctx.db.patch(_id, { expiresAt: Date.now() });
          }
        }),
    ],
  ])("one answer everywhere when %s", async (_, end) => {
    const proof = await checked();
    await end();
    await unchanged(async () => {
      expect(await state()).toEqual(NOBODY);
      expect(await start()).toEqual(NOBODY);
      expect(await statusOf(proof.attemptId)).toEqual(NOBODY);
    });
  });

  test.each([
    ["no token", ""],
    ["nonsense", "nonsense"],
    ["a token nobody has", "0".repeat(64)],
  ])("the same answer for %s", async (_, token) => {
    const { attemptId } = await checked();
    await unchanged(async () => {
      expect(await state(token)).toEqual(NOBODY);
      expect(await start(token)).toEqual(NOBODY);
      expect(await statusOf(attemptId, token)).toEqual(NOBODY);
    });
  });
});

describe("how an attempt stands", () => {
  test("their own, also after a new sign-in, and nobody else's", async () => {
    const { attemptId } = await checked();
    const token = await signInAgain();
    expect(await statusOf(attemptId, token)).toEqual({ status: "ready" });
    for (const [id, by] of [
      [attemptId, owner.token],
      ["nonsense", worker.token],
      [worker.id, worker.token],
    ] as const) {
      expect(await statusOf(id, by)).toEqual({ status: "unknown" });
    }
  });

  test("only for 30 minutes after the check", async () => {
    const answer = await start();
    if (!("proof" in answer) || !answer.proof) throw new Error("Not started");
    const { proof, expiresAt } = answer;
    const [attempt] = await attempts();
    expect(expiresAt).toBe((attempt?.startedAt ?? 0) + 30 * MINUTE);
    vi.setSystemTime(expiresAt - 1000);
    expect(await statusOf(proof.attemptId)).toEqual({ status: "ready" });
    vi.setSystemTime(expiresAt);
    expect(await statusOf(proof.attemptId)).toEqual({ status: "expired" });
    expect(await state()).toMatchObject({ attempt: { status: "expired" } });
  });
});

describe("only what belongs to the try", () => {
  /** One more task for them, like the W-9 one but for these fields. */
  const copyTask = (fields: Partial<Doc<"onboardingAssignments">>) =>
    t.run(async (ctx) => {
      const task = await ctx.db.get(assignmentId);
      if (!task) throw new Error("Not given");
      const { _id, _creationTime, ...same } = task;
      await ctx.db.insert("onboardingAssignments", { ...same, ...fields });
    });

  test("only W-9 tasks count, open or done", async () => {
    await copyTask({ kind: "sign" });
    expect(await checked()).toMatchObject({ subject: assignmentId });
    await copyTask({ kind: "sign", state: "done" });
    await addForms([Date.now() - 1]);
    await close();
    expect(await start()).toEqual({ code: "notOpen" });
  });

  test("another person's try and forms change nothing", async () => {
    await addForms([Date.now(), Date.now(), Date.now()]);
    const other = await person(t, "manager");
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("taxForms").collect()) {
        const { _id, _creationTime, ...same } = row;
        await ctx.db.insert("taxForms", { ...same, userId: other.id });
        await ctx.db.delete(_id);
      }
      const session = await ctx.db.query("adminSessions").first();
      if (!session) throw new Error("No session");
      await ctx.db.insert("taxFormAttempts", {
        userId: other.id,
        sessionId: session._id,
        subject: "update",
        startedAt: Date.now(),
        status: "pending",
        begun: { at: Date.now(), recordId: "1".repeat(32), version: 4 },
      });
    });
    expect(await state()).toMatchObject({
      canSign: true,
      signed: null,
      attempt: null,
    });
    expect(await checked()).toMatchObject({ previousVersion: 0 });
  });

  test.each(["committed", "failed"] as const)(
    "one that is %s stays so, and a new check is possible",
    async (status) => {
      const { attemptId } = await checked();
      const at = await beginByHand(attemptId);
      await t.run((ctx) => ctx.db.patch(attemptId, { status }));
      expect(await start()).toHaveProperty("proof");
      vi.setSystemTime(at + 31 * MINUTE);
      expect(await statusOf(attemptId)).toEqual({ status });
      const [row] = await attempts();
      expect(row).toMatchObject({ _id: attemptId, status });
    },
  );

  test("the proof holds the sign-in that checked", async () => {
    const token = await signInAgain();
    const newest = await t.run((ctx) =>
      ctx.db.query("adminSessions").order("desc").first(),
    );
    expect(newest?.userId).toBe(worker.id);
    expect(await checked(token)).toMatchObject({ sessionId: newest?._id });
    expect((await checked()).sessionId).not.toBe(newest?._id);
  });
});

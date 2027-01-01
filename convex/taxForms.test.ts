import type { FunctionArgs, FunctionReturnType } from "convex/server";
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
type Proof = FunctionArgs<typeof api.taxForms.begin>["proof"];
type Begun = { recordId: string; version: number; signedAt: number };
type FinishArgs = FunctionArgs<typeof api.taxForms.finish>;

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
/** To when a begun attempt has just run out. */
const runOut = ({ signedAt }: Begun) => vi.setSystemTime(signedAt + 5 * MINUTE);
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
const begin = (
  proof: Proof,
  more: Partial<FunctionArgs<typeof api.taxForms.begin>> = {},
) =>
  t.mutation(api.taxForms.begin, {
    serverKey: KEY,
    token: worker.token,
    proof,
    consentVersion: CONSENT.version,
    typedName: NAME,
    password: PASSWORD,
    ...more,
  });
async function begun(
  proof: Proof,
  token = worker.token,
  typedName = NAME,
): Promise<Begun> {
  const answer: { code: string } | Begun = await begin(proof, {
    token,
    typedName,
  });
  if ("code" in answer) throw new Error(`Not begun: ${answer.code}`);
  return answer;
}
const wrapped = (keyNumber = 7, length = 64) => {
  const bytes = new ArrayBuffer(length);
  new DataView(bytes).setUint32(0, keyNumber);
  return bytes;
};
const file = (recordId: string) => ({
  name: `w9/${recordId}/full`,
  sha256: "a".repeat(64),
  wrappedKey: wrapped(),
});
const finish = (
  proof: Proof,
  { recordId, version }: Begun,
  more: Partial<FinishArgs> = {},
) =>
  t.mutation(api.taxForms.finish, {
    serverKey: KEY,
    token: worker.token,
    proof,
    recordId,
    version,
    typedName: NAME,
    file: file(recordId),
    ...more,
  });
async function sign(token = worker.token) {
  const proof = await checked(token);
  const made = await begun(proof, token);
  expect(await finish(proof, made, { token })).toEqual({ status: "committed" });
  return { proof, made };
}
const statusOf = (attemptId: string, token = worker.token) =>
  t.mutation(api.taxForms.status, { serverKey: KEY, token, attemptId });
const expire = (recordId: string) =>
  t.mutation(api.taxForms.expire, { serverKey: KEY, recordId });

const stored = () =>
  t.run(async (ctx) => ({
    attempts: await ctx.db.query("taxFormAttempts").collect(),
    forms: await ctx.db.query("taxForms").collect(),
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    consents: await ctx.db.query("signConsents").collect(),
    audit: await ctx.db.query("auditLog").collect(),
  }));
async function rename(name: string) {
  wait(MINUTE);
  const { token } = owner;
  const { id: userId } = worker;
  await t.mutation(api.people.setName, { token, userId, name });
  wait(MINUTE);
}
/** Nothing at all is written by the call. */
async function unchanged<R>(call: () => Promise<R>): Promise<R> {
  const before = await everyRow(t);
  const answer = await call();
  expect(await everyRow(t)).toEqual(before);
  return answer;
}

/** What can change under a person's hands, and what is answered then. */
const CHANGES: [
  string,
  () => Promise<unknown>,
  Exclude<Started, { proof: unknown }>,
][] = [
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
    { code: "reviewAgain" },
  ],
  [
    "another version was signed",
    () => addForms([Date.now() - 2 * DAY]),
    { code: "reviewAgain" },
  ],
  [
    "the wording changes",
    async () => {
      wording.now = { ...CONSENT, version: "test-2" };
    },
    { code: "consentChanged" },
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
    const made = await begun(proof);
    vi.stubEnv("W9_SERVER_KEY", set);
    const { token } = worker;
    const { attemptId } = proof;
    const { recordId } = made;
    const calls = {
      state: () => state(token, serverKey),
      start: () => t.mutation(api.taxForms.start, { serverKey, token }),
      begin: () => begin(proof, { serverKey }),
      finish: () => finish(proof, made, { serverKey }),
      status: () =>
        t.mutation(api.taxForms.status, { serverKey, token, attemptId }),
      expire: () => t.mutation(api.taxForms.expire, { serverKey, recordId }),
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
    expect((await stored()).attempts).toEqual([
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

describe("signing the task", () => {
  test("from the check to the record", async () => {
    const proof = await checked();
    const { attemptId, sessionId } = proof;
    wait(MINUTE);
    const made = await begun(proof);
    const { recordId } = made;
    expect(made).toEqual({
      recordId: expect.stringMatching(/^[0-9a-f]{32}$/),
      version: 1,
      signedAt: expect.any(Number),
    });
    expect(Math.abs(made.signedAt - Date.now())).toBeLessThan(1000);
    expect(await statusOf(attemptId)).toEqual({ status: "pending" });

    wait(MINUTE);
    expect(await finish(proof, made)).toEqual({ status: "committed" });
    const { forms, assignments, consents, audit } = await stored();
    expect(forms).toEqual([
      {
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        recordId,
        userId: worker.id,
        subject: assignmentId,
        version: 1,
        formRevision: "2024-03",
        file: file(recordId),
        keyNumber: 7,
        consentVersion: CONSENT.version,
        signedAt: made.signedAt,
        sessionId,
        sessionStartedAt: expect.any(Number),
        passwordSetAt: expect.any(Number),
        passwordSetFrom: "invite",
        earlierPasswordOnRecord: false,
        linkSent: { by: "command line", at: expect.any(Number) },
        nameDiffers: false,
        nameChanged: false,
      },
    ]);
    expect(assignments).toMatchObject([{ state: "done" }]);
    expect(consents).toMatchObject([
      { version: CONSENT.version, wording: CONSENT.wording },
    ]);
    expect(audit.at(-1)).toMatchObject({
      action: "onboarding.finished",
      actorId: worker.id,
    });
    const { signedAt } = made;
    expect(await state()).toMatchObject({
      canSign: true,
      signed: { recordId, version: 1, signedAt },
      attempt: { attemptId, status: "committed" },
    });
  });

  test("a new name from before the task was given doesn't count", async () => {
    await close();
    await rename("Pat Second");
    await give(worker);
    await sign();
    expect((await stored()).forms).toMatchObject([{ nameChanged: false }]);
  });

  test("a typed name and password are kept nowhere", async () => {
    const typed = "Patricia Differentname";
    const proof = await checked();
    const made = await begun(proof, worker.token, typed);
    await finish(proof, made, { typedName: typed });
    const all = await stored();
    expect(all.forms).toMatchObject([{ nameDiffers: true }]);
    expect(JSON.stringify(all)).not.toContain("Differentname");
    expect(JSON.stringify(all)).not.toContain(PASSWORD);
  });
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

  test("is the next version and touches no onboarding row", async () => {
    await sign();
    const before = await stored();
    wait(MINUTE);
    const { proof, made } = await sign();
    expect(proof).toMatchObject({ subject: "update", previousVersion: 1 });
    expect(made.version).toBe(2);
    const after = await stored();
    expect(after.forms).toHaveLength(2);
    expect(after.forms[0]).toEqual(before.forms[0]);
    expect(after.forms[1]).toMatchObject({ subject: "update", version: 2 });
    expect(after.assignments).toEqual(before.assignments);
    expect(after.audit).toEqual(before.audit);
  });

  test("says whether they were renamed since the last one", async () => {
    await rename("Pat Second");
    await sign();
    wait(MINUTE);
    await sign();
    await rename("Pat Third");
    await sign();
    // The first counts from when the task was given.
    expect((await stored()).forms).toMatchObject([
      { nameChanged: true, earlierName: NAME },
      { nameChanged: false },
      { nameChanged: true, earlierName: "Pat Second" },
    ]);
  });

  test("three signed in 24 hours is the most", async () => {
    await sign();
    await sign();
    expect(await state()).toMatchObject({ canSign: true });
    await sign();
    expect(await start()).toEqual({ code: "limited" });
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
    // These two only matter to somebody who checked before.
    if (["reviewAgain", "consentChanged"].includes(answer.code)) {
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
    expect(await begin(first)).toEqual({ code: "reviewAgain" });
    const made = await begun(second);
    expect(await unchanged(() => start())).toEqual({ code: "pending" });
    vi.setSystemTime(made.signedAt + 5 * MINUTE - 1000);
    expect(await statusOf(second.attemptId)).toEqual({ status: "pending" });
    runOut(made);
    expect(await statusOf(second.attemptId)).toEqual({ status: "expired" });
    expect(await start()).toHaveProperty("proof");
    expect((await stored()).attempts.map((a) => a.status)).toEqual([
      "expired",
      "expired",
      "ready",
    ]);
  });
});

describe("beginning", () => {
  test.each(CHANGES)("refused when %s", async (_, change, answer) => {
    const proof = await checked();
    await change();
    expect(await unchanged(() => begin(proof))).toEqual(answer);
  });

  test("only with a check of this person and sign-in, unchanged", async () => {
    const proof = await checked();
    const other = await person(t, "manager");
    await t.run((ctx) => ctx.db.patch(other.id, { workType: "contractor" }));
    const theirs = await give(other);
    const theirProof = await checked(other.token);
    const token = await signInAgain();
    const wrong: Parameters<typeof begin>[] = [
      [proof, { token: other.token }],
      [proof, { token }],
      [theirProof],
      [{ ...proof, attemptId: theirProof.attemptId }],
      [{ ...proof, userId: other.id }],
      [{ ...proof, sessionId: theirProof.sessionId }],
      [{ ...proof, subject: theirs }],
      [{ ...proof, subject: "update" }],
      [{ ...proof, previousVersion: 1 }],
    ];
    for (const call of wrong) {
      expect(await unchanged(() => begin(...call))).toEqual({
        code: "reviewAgain",
      });
    }
    expect(await begin(proof)).toHaveProperty("recordId");
  });

  test("once, also when asked twice at the same time", async () => {
    const proof = await checked();
    const answers = await Promise.all([begin(proof), begin(proof)]);
    expect(answers.filter((a) => "recordId" in a)).toHaveLength(1);
    expect(answers).toContainEqual({ code: "pending" });
    const made = answers.find((a) => "recordId" in a) as Begun;
    await finish(proof, made);
    expect(await begin(proof)).toEqual({ code: "committed" });
  });

  test("not 30 minutes after the check", async () => {
    const answer = await start();
    if (!("proof" in answer) || !answer.proof) throw new Error("Not started");
    const { proof, expiresAt } = answer;
    vi.setSystemTime(expiresAt - 1000);
    expect(await begin(proof, { password: "" })).toEqual({
      code: "wrongPassword",
    });
    vi.setSystemTime(expiresAt);
    expect(await begin(proof)).toEqual({ code: "reviewAgain" });
  });

  test("a wrong password counts, and the same check can go on", async () => {
    const proof = await checked();
    const password = "not-their-password";
    expect(await begin(proof, { password })).toEqual({ code: "wrongPassword" });
    expect(await statusOf(proof.attemptId)).toEqual({ status: "ready" });
    for (let i = 0; i < 4; i++) await begin(proof, { password });
    expect(await begin(proof)).toEqual({ code: "limited" });
    wait(15 * MINUTE);
    expect(await begin(proof)).toHaveProperty("recordId");
  });

  test("only with the wording they were shown, even if the check is newer", async () => {
    const shown = await state();
    if (!("consent" in shown) || !shown.consent) throw new Error("Not shown");
    const { version: consentVersion } = shown.consent;
    wording.now = { version: "test-2", wording: "I agree too.", sha256: "" };
    const proof = await checked();
    expect(await unchanged(() => begin(proof, { consentVersion }))).toEqual({
      code: "consentChanged",
    });
    expect(await begin(proof, { consentVersion: "test-2" })).toHaveProperty(
      "recordId",
    );
  });

  test("a refused name costs no password try", async () => {
    const proof = await checked();
    const wrong = { typedName: "", password: "not-their-password" };
    for (let i = 0; i < 6; i++) {
      expect(await begin(proof, wrong)).toEqual({ code: "name" });
    }
    expect(await begin(proof)).toHaveProperty("recordId");
  });
});

describe("the typed name", () => {
  test.each([
    ["empty", ""],
    ["without a letter", "123"],
    ["with a line break", "Pat\nExample"],
    ["with two spaces", "Pat  Example"],
    ["with many spaces", "Pat     Example"],
    ["with two no-break spaces", "Pat\u00a0\u00a0Example"],
    ["too long", "a".repeat(101)],
  ])("refused at both steps when it is %s", async (_, typedName) => {
    const proof = await checked();
    expect(await unchanged(() => begin(proof, { typedName }))).toEqual({
      code: "name",
    });
    const made = await begun(proof);
    expect(await finish(proof, made, { typedName })).toEqual({
      status: "failed",
      code: "name",
    });
    const { forms, consents, assignments } = await stored();
    expect([forms, consents]).toEqual([[], []]);
    expect(assignments).toMatchObject([{ state: "open" }]);
  });

  test("one far too long is refused before it is normalized", async () => {
    const typedName = `a${"\u0301".repeat(5000)}`;
    const proof = await checked();
    const normalize = vi.spyOn(String.prototype, "normalize");
    const lengths = () =>
      normalize.mock.contexts.map((text) => String(text).length);
    expect(await begin(proof, { typedName })).toEqual({ code: "name" });
    const made = await begun(proof);
    // It does see the names that are let through.
    expect(lengths()).toContain(NAME.length);
    expect(await finish(proof, made, { typedName })).toMatchObject({
      code: "name",
    });
    expect(Math.max(...lengths())).toBeLessThan(typedName.length);
    expect((await stored()).forms).toEqual([]);
  });
});

describe("finishing", () => {
  test.each(CHANGES)(
    "refused when %s, and that ends the attempt",
    async (_, change, answer) => {
      const proof = await checked();
      const made = await begun(proof);
      await change();
      const before = await stored();
      expect(await finish(proof, made)).toEqual({
        status: "failed",
        ...answer,
      });
      const [attempt] = before.attempts;
      expect(await stored()).toEqual({
        ...before,
        attempts: [{ ...attempt, status: "failed" }],
      });
      // For good, whatever changes back.
      expect(await finish(proof, made)).toEqual({ status: "failed" });
    },
  );

  test("anything that isn't this attempt is unknown and changes nothing", async () => {
    const proof = await checked();
    expect(
      await unchanged(() =>
        finish(proof, { recordId: "0".repeat(32), version: 1, signedAt: 1 }),
      ),
    ).toEqual({ status: "unknown" });
    const made = await begun(proof);
    const other = await person(t, "manager");
    await t.run((ctx) => ctx.db.patch(other.id, { workType: "contractor" }));
    await give(other);
    const theirProof = await checked(other.token);
    const theirs = await begun(theirProof, other.token);
    const token = await signInAgain();
    const wrong: Parameters<typeof finish>[] = [
      [proof, made, { token: other.token }],
      [proof, made, { token }],
      [proof, theirs],
      [theirProof, theirs],
      [theirProof, made],
      [proof, { ...made, version: 2 }],
      [{ ...proof, previousVersion: 1 }, made],
      [
        { ...proof, previousVersion: 1 },
        { ...made, version: 2 },
      ],
      [{ ...proof, subject: "update" }, made],
      [{ ...proof, userId: other.id }, made],
      [{ ...proof, sessionId: theirProof.sessionId }, made],
    ];
    for (const call of wrong) {
      expect(await unchanged(() => finish(...call))).toEqual({
        status: "unknown",
      });
    }
    expect(await finish(proof, made)).toEqual({ status: "committed" });
  });

  test("twice saves one, also at the same time and after signing out", async () => {
    const proof = await checked();
    const made = await begun(proof);
    const committed = { status: "committed" };
    expect(
      await Promise.all([finish(proof, made), finish(proof, made)]),
    ).toEqual([committed, committed]);
    expect(await unchanged(() => finish(proof, made))).toEqual(committed);
    await signOut();
    expect(await unchanged(() => finish(proof, made))).toEqual(committed);
    expect((await stored()).forms).toHaveLength(1);
  });

  test("not five minutes after it began", async () => {
    const proof = await checked();
    const made = await begun(proof);
    runOut(made);
    expect(await finish(proof, made)).toEqual({ status: "expired" });
    const { forms, attempts } = await stored();
    expect(forms).toEqual([]);
    expect(attempts).toMatchObject([{ status: "expired" }]);
  });

  test("a sign-in that ended fails it, and they can start again", async () => {
    const proof = await checked();
    const made = await begun(proof);
    await signOut();
    expect(await finish(proof, made)).toEqual({ status: "failed", ...NOBODY });
    expect((await stored()).forms).toEqual([]);
    const token = await signInAgain();
    expect(await statusOf(proof.attemptId, token)).toEqual({
      status: "failed",
    });
    await sign(token);
  });

  test("a file that doesn't belong throws and saves nothing, and it can still finish", async () => {
    const proof = await checked();
    const made = await begun(proof);
    const right = file(made.recordId);
    const wrong: FinishArgs["file"][] = [
      file("0".repeat(32)),
      { ...right, name: `${right.name}\n` },
      { ...right, name: `${right.name}${"x".repeat(100)}` },
      { ...right, sha256: "A".repeat(64) },
      { ...right, sha256: "a".repeat(63) },
      { ...right, wrappedKey: wrapped(7, 63) },
    ];
    for (const given of wrong) {
      await unchanged(() =>
        expect(finish(proof, made, { file: given })).rejects.toThrow("record"),
      );
    }
    const { attempts, forms, consents, assignments } = await stored();
    expect([forms, consents]).toEqual([[], []]);
    expect(attempts).toMatchObject([{ status: "pending" }]);
    expect(assignments).toMatchObject([{ state: "open" }]);
    // The last moment it can.
    vi.setSystemTime(made.signedAt + 5 * MINUTE - 1000);
    expect(await finish(proof, made)).toEqual({ status: "committed" });
    expect((await stored()).assignments).toMatchObject([{ state: "done" }]);
  });

  // The same limits as `isKeyNumber` in tax/seal.mts.
  test.each([
    [0, false],
    [1, true],
    [65_535, true],
    [65_536, false],
    [2 ** 32 - 1, false],
  ])("main key number %i: %s", async (keyNumber, fine) => {
    const proof = await checked();
    const made = await begun(proof);
    const wrappedKey = wrapped(keyNumber);
    const saving = finish(proof, made, {
      file: { ...file(made.recordId), wrappedKey },
    });
    if (fine) expect(await saving).toEqual({ status: "committed" });
    else await expect(saving).rejects.toThrow("main key");
    expect((await stored()).forms.map((form) => form.keyNumber)).toEqual(
      fine ? [keyNumber] : [],
    );
  });
});

test("open tasks that lock the console don't stop them", async () => {
  await setLock(t, true);
  const me = await t.query(api.people.me, { token: worker.token });
  expect(me).toMatchObject({ locked: true });
  expect(await state()).toMatchObject({ canSign: true });
  const { proof } = await sign();
  expect(await statusOf(proof.attemptId)).toEqual({ status: "committed" });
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
      expect(await begin(proof)).toEqual(NOBODY);
      expect(await statusOf(proof.attemptId)).toEqual(NOBODY);
    });
  });

  test.each([
    ["no token", ""],
    ["nonsense", "nonsense"],
    ["a token nobody has", "0".repeat(64)],
  ])("the same answer for %s", async (_, token) => {
    const proof = await checked();
    const { attemptId } = proof;
    await unchanged(async () => {
      expect(await state(token)).toEqual(NOBODY);
      expect(await start(token)).toEqual(NOBODY);
      expect(await begin(proof, { token })).toEqual(NOBODY);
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
    const [attempt] = (await stored()).attempts;
    expect(expiresAt).toBe((attempt?.startedAt ?? 0) + 30 * MINUTE);
    vi.setSystemTime(expiresAt - 1000);
    expect(await statusOf(proof.attemptId)).toEqual({ status: "ready" });
    vi.setSystemTime(expiresAt);
    expect(await statusOf(proof.attemptId)).toEqual({ status: "expired" });
    expect(await state()).toMatchObject({ attempt: { status: "expired" } });
  });

  test("its time running out is saved before its files may go", async () => {
    const proof = await checked();
    const made = await begun(proof);
    const { recordId } = made;
    expect(await unchanged(() => expire(recordId))).toEqual({
      status: "pending",
    });
    runOut(made);
    expect(await expire(recordId)).toEqual({ status: "expired" });
    expect((await stored()).attempts).toMatchObject([{ status: "expired" }]);
    expect(await finish(proof, made)).toEqual({ status: "expired" });
    expect(await expire("0".repeat(32))).toEqual({ status: "unknown" });
  });

  test("a signed one never expires", async () => {
    const { made } = await sign();
    wait(DAY);
    expect(await unchanged(() => expire(made.recordId))).toEqual({
      status: "committed",
    });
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
      const proof = await checked();
      const { attemptId } = proof;
      const { signedAt } = await begun(proof);
      await t.run((ctx) => ctx.db.patch(attemptId, { status }));
      expect(await start()).toHaveProperty("proof");
      vi.setSystemTime(signedAt + 31 * MINUTE);
      expect(await statusOf(attemptId)).toEqual({ status });
      const row = await t.run((ctx) => ctx.db.get(attemptId));
      expect(row?.status).toBe(status);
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

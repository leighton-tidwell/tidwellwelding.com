import { makeFunctionReference } from "convex/server";
import type { GenericId, ValidatorJSON } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { LOCKED_MESSAGE } from "./lib/onboardingLock";
import type { StarterKey } from "./lib/starterTasks";
import {
  everyRow,
  giveTask,
  newHire,
  readyPaper,
  readyVideo,
  setLock,
  setSwitches,
} from "./lock.setup";
import { argsOf, setup, type T } from "./testing.setup";

/** What a locked person can call, tried out on every public function that takes
 * a session. */

// A wording that counts as checked, whatever the mark of the real one says.
vi.mock("./lib/consent", async (original) => ({
  ...(await original<typeof import("./lib/consent")>()),
  checkedWording: async () => ({
    ...{ version: "v1", wording: "TEST", sha256: await sha256Hex("TEST") },
  }),
}));

const MINUTE = 60_000;
const PASSWORD = "a-long-enough-password";
const START = Date.UTC(2027, 2, 15, 16);

beforeEach(() => {
  // Without a timer a planned job never starts.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

type Made = Parameters<typeof argsOf>[0] & {
  isPublic?: boolean;
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
};
const loaders = import.meta.glob<Record<string, Made | undefined>>(
  ["./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "!./_generated/**"],
  // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
  { eager: false, exhaustive: true } as { eager: false },
);

type Fields = Extract<ValidatorJSON, { type: "object" }>["value"];
type Kind = "query" | "mutation" | "action";
type Call = { name: string; kind: Kind; fields: Fields };

/** Every public function that takes a `token`, with the arguments it declares.
 * Never loads a `.ts` file whose own name has a second dot, such as this one. */
const calls: Call[] = [];
for (const [file, load] of Object.entries(loaders)) {
  if (/\.[^/]*\.ts$/.test(file.slice(2))) continue;
  for (const [name, made] of Object.entries(await load())) {
    if (!made?.isPublic) continue;
    const args = JSON.parse(argsOf(made)) as ValidatorJSON;
    if (args.type === "any") throw new Error(`${file} ${name} takes anything`);
    if (args.type !== "object" || !args.value.token) continue;
    calls.push({
      name: `${file.replace(/^\.\/|\.\w+$/g, "")}.${name}`,
      kind: made.isQuery ? "query" : made.isMutation ? "mutation" : "action",
      fields: args.value,
    });
  }
}

/** A value that the validator takes. An ID is of a row that isn't there. */
function valueFor(json: ValidatorJSON, all: boolean): unknown {
  switch (json.type) {
    case "id":
      return `99999${json.tableName}` as GenericId<string>;
    case "string":
      return "made up";
    case "number":
      return 1;
    case "boolean":
      return true;
    case "null":
      return null;
    case "literal":
      return json.value;
    case "array":
      return [valueFor(json.value, all)];
    case "union": {
      const [first] = json.value;
      if (!first) throw new Error("A union of nothing");
      return valueFor(first, all);
    }
    case "object":
      return valuesFor(json.value, all);
    default:
      throw new Error(`No value for ${json.type}`);
  }
}
const valuesFor = (fields: Fields, all: boolean) =>
  Object.fromEntries(
    Object.entries(fields)
      .filter(([, { optional }]) => all || !optional)
      .map(([name, { fieldType }]) => [name, valueFor(fieldType, all)]),
  );

type Answer = { gave: unknown } | { refused: unknown };
async function answerTo(
  t: T,
  { name, kind }: Pick<Call, "name" | "kind">,
  args: object,
): Promise<Answer> {
  const path = name.replace(/\.(\w+)$/, ":$1");
  const asked = {
    query: () => t.query(makeFunctionReference<"query">(path), args),
    mutation: () => t.mutation(makeFunctionReference<"mutation">(path), args),
    action: () => t.action(makeFunctionReference<"action">(path), args),
  }[kind];
  return await asked().then(
    (gave) => ({ gave }),
    (error) => ({ refused: error.data ?? error.message }),
  );
}

/** Asks everything except signing out, with all arguments and with only the
 * ones that are needed. */
async function askAll(t: T, token: string, asked = calls) {
  const answers: { name: string; answer: Answer; wrote: boolean }[] = [];
  let before = await everyRow(t);
  for (const call of asked) {
    if (call.name === "auth.logout") continue;
    for (const all of [true, false]) {
      const args = { ...valuesFor(call.fields, all), token };
      const answer = await answerTo(t, call, args);
      const after = await everyRow(t);
      const wrote = JSON.stringify(after) !== JSON.stringify(before);
      answers.push({ name: call.name, answer, wrote });
      before = after;
    }
  }
  return answers;
}
type Answers = Awaited<ReturnType<typeof askAll>>;

const saysLocked = ({ answer }: Answers[number]) =>
  "refused" in answer && answer.refused === LOCKED_MESSAGE;
const names = (answers: Answers) =>
  [...new Set(answers.map(({ name }) => name))].sort();

/** Their `token` is the one in a link for a new password, not a session. */
const NO_SESSION = ["auth.checkSetupToken", "auth.setPassword"];
/** `null` instead of a refusal, as without a session. */
const GIVES_NULL = ["people.myProfile", "resources.openFile"];
/** docs/onboarding-lock.md, "What works for a locked person". Their own signed
 * copy and signing out are tested below. */
const STAYS_OPEN = [
  "onboarding.mine",
  "onboarding.start",
  "onboardingMessages.send",
  "onboardingOpenFile.openFile",
  "onboardingVideos.get",
  "onboardingVideos.report",
  "onboardingVideos.start",
  "papers.open",
  "papers.sign",
  "people.me",
  "people.signedIn",
  "signing.confirmPassword",
  "signing.currentConsent",
  "signing.isOn",
  "timeClock.addPunchLocation",
  "timeClock.clockIn",
  "timeClock.clockOut",
  "timeClock.myDay",
  "timeClock.switchTo",
];

describe("every public function that takes a session", () => {
  test.each([
    ["employee", "contractor"],
    ["manager", undefined],
    ["hr", "contractor"],
  ] as const)(
    "refuses a locked %s (%s) with one message and writes nothing, except the calls that stay open",
    async (role, workType) => {
      const t = setup();
      const me = await newHire(t, { role });
      await me.account({ workType });
      await setLock(t, true);

      const locked = await askAll(t, me.token);
      expect(names(locked.filter((each) => !saysLocked(each)))).toEqual(
        [
          ...[...NO_SESSION, ...GIVES_NULL, ...STAYS_OPEN],
          // HR may open other people's copies, and that is refused as well.
          ...(role === "hr" ? [] : ["papers.openSigned"]),
        ].sort(),
      );
      expect(names(locked.filter(({ wrote }) => wrote))).toEqual([]);
      for (const name of GIVES_NULL) {
        expect(locked.find((each) => each.name === name)?.answer).toEqual({
          gave: null,
        });
      }

      // The same tasks lock nobody on payroll, and nobody while it is off.
      await me.account({ workType: "employee" });
      const payroll = await askAll(t, me.token);
      expect(payroll.filter(saysLocked)).toEqual([]);
      await me.account({ workType });
      await setLock(t, false);
      const off = await askAll(t, me.token);
      expect(off.filter(saysLocked)).toEqual([]);
    },
    60_000,
  );

  // Midnight in Granbury is at 6:00 UTC in winter and at 5:00 in summer.
  test.each([
    ["winter", "2027-01-15", Date.UTC(2027, 0, 16, 6)],
    ["summer", "2027-07-15", Date.UTC(2027, 6, 16, 5)],
  ])(
    "changes its answer at midnight after the due date, in %s",
    async (_, dueOn, midnight) => {
      vi.setSystemTime(midnight - 60 * MINUTE);
      const t = setup();
      const me = await newHire(t, { role: "hr", dueOn });
      await me.account({ onboardedAt: 1, workType: "contractor" });
      await setLock(t, true);
      const writes = calls.filter(({ kind }) => kind !== "query");

      vi.setSystemTime(midnight - MINUTE);
      await t.mutation(api.timeClock.clockIn, { token: me.token });
      const before = await askAll(t, me.token, writes);
      expect(before.filter(saysLocked)).toEqual([]);

      vi.setSystemTime(midnight + MINUTE);
      const after = await askAll(t, me.token, writes);
      const open = [...NO_SESSION, ...GIVES_NULL, ...STAYS_OPEN].filter(
        // With all its arguments it is about a job.
        (name) => name !== "timeClock.clockIn",
      );
      expect(names(after.filter(saysLocked))).toEqual(
        names(before).filter((name) => !open.includes(name)),
      );
    },
    60_000,
  );
});

const messages = (answer: Answer) =>
  "refused" in answer ? answer.refused : null;

/** Whether the person is locked. The page and a refused call have to agree. */
async function isLocked(t: T, token: string): Promise<boolean> {
  const me = await t.query(api.people.me, { token });
  const answer = await answerTo(
    t,
    { name: "resources.list", kind: "query" },
    { token },
  );
  expect(messages(answer)).toBe(me?.locked ? LOCKED_MESSAGE : null);
  return me?.locked ?? false;
}

/** A new hire with the lock on, and the two switches as given. */
async function start(
  open: StarterKey[],
  on: Parameters<typeof setSwitches>[2] = null,
) {
  const t = setup();
  const me = await newHire(t, { open });
  await me.account({ workType: "contractor" });
  await setSwitches(t, me.by, on);
  await setLock(t, true);
  return { t, me };
}
const BOTH = { signingOn: true, w9On: true };

describe("the switches for signing", () => {
  test("hold back what can't be done here, and count again in the same session", async () => {
    const { t, me } = await start(["w9"], BOTH);
    expect(await isLocked(t, me.token)).toBe(true);
    for (const on of [
      { signingOn: true, w9On: false },
      { signingOn: false, w9On: true },
      { signingOn: false, w9On: false },
      null,
    ]) {
      await setSwitches(t, me.by, on);
      expect(await isLocked(t, me.token)).toBe(false);
      await setSwitches(t, me.by, BOTH);
      expect(await isLocked(t, me.token)).toBe(true);
    }
  });

  test("a document counts while signing is on, without the W-9", async () => {
    const { t, me } = await start(["safety"], { signingOn: true, w9On: false });
    expect(await isLocked(t, me.token)).toBe(true);
    await setSwitches(t, me.by, { signingOn: false, w9On: true });
    expect(await isLocked(t, me.token)).toBe(false);
  });

  test("with W-9s off a video is all that counts, and the W-9 stays open", async () => {
    const { t, me } = await start(["w9", "6A"], {
      signingOn: true,
      w9On: false,
    });
    expect(await isLocked(t, me.token)).toBe(true);
    await me.finish("6A");
    expect(await isLocked(t, me.token)).toBe(false);

    await t.mutation(api.timeClock.clockIn, { token: me.token });
    const now = await t.run(async (ctx) => ({
      w9: (await ctx.db.get(me.taskOf("w9")))?.state,
      onboardedAt: (await ctx.db.get(me.id))?.onboardedAt,
      shifts: (await ctx.db.query("shifts").collect()).length,
    }));
    expect(now).toEqual({ w9: "open", onboardedAt: undefined, shifts: 1 });

    await setSwitches(t, me.by, BOTH);
    expect(await isLocked(t, me.token)).toBe(true);
    await t.mutation(api.timeClock.clockOut, { token: me.token });
  });

  test("two rows for them refuse a new hire, who can still clock out and sign out, and not an owner", async () => {
    const { t, me } = await start(["6A"]);
    const { token } = me;
    await setLock(t, false);
    await t.mutation(api.timeClock.clockIn, { token });
    await setLock(t, true);
    const row = { ...BOTH, updatedBy: me.by, updatedAt: 1 };
    await t.run((ctx) => ctx.db.insert("signSettings", row));
    await t.run((ctx) => ctx.db.insert("signSettings", row));
    const list = () => t.query(api.resources.list, { token });
    await expect(list()).rejects.toThrow();
    await expect(t.query(api.people.me, { token })).rejects.toThrow();

    await me.account({ role: "owner" });
    expect(await isLocked(t, token)).toBe(false);
    expect(await list()).toBeDefined();
    expect(await t.query(api.people.list, { token })).toBeDefined();

    await me.account({ role: "employee" });
    await expect(list()).rejects.toThrow();
    await t.mutation(api.timeClock.clockOut, { token });
    const shifts = await t.run((ctx) => ctx.db.query("shifts").collect());
    expect(shifts.map(({ endedAt }) => typeof endedAt)).toEqual(["number"]);
    await t.mutation(api.auth.logout, { token });
    expect(await t.query(api.people.me, { token })).toBeNull();
  });
});

test("a task without its row, or of a kind nobody knows, still locks", async () => {
  const { t, me } = await start(["6A"]);
  const { taskId } = await t.run(
    async (ctx) =>
      (await ctx.db.get(me.taskOf("6A"))) as Doc<"onboardingAssignments">,
  );
  await t.run((ctx) => ctx.db.delete(taskId));
  expect(await isLocked(t, me.token)).toBe(true);
});

test("the answer follows the role and work type of now, in the same session", async () => {
  const { t, me } = await start(["6A"]);
  expect(await isLocked(t, me.token)).toBe(true);
  for (const change of [
    { role: "owner" },
    { role: "developer" },
    { workType: "employee" },
  ] as const) {
    await me.account(change);
    expect(await isLocked(t, me.token)).toBe(false);
    await me.account({ role: "employee", workType: "contractor" });
    expect(await isLocked(t, me.token)).toBe(true);
  }
});

test("no number the page sends changes who is locked", async () => {
  const { t, me } = await start(["6A"]);
  const ask = async (asked?: number) =>
    (await t.query(api.people.me, { token: me.token, asked }))?.locked;
  const odd = [undefined, 0, -1, START - 1e12, START + 1e12, Number.NaN];
  for (const asked of odd) expect(await ask(asked)).toBe(true);
  await me.finish("6A");
  for (const asked of odd) expect(await ask(asked)).toBe(false);
});

describe("a locked person", () => {
  test("finishes their last video and is let in", async () => {
    const { t, me } = await start(["6A"]);
    await readyVideo(t, me.taskOf("6A"));
    const mine = { token: me.token, assignmentId: me.taskOf("6A") };
    const { tasks } = await t.query(api.onboarding.mine, { token: me.token });
    expect(tasks.filter(({ state }) => state === "open")).toHaveLength(1);
    await t.mutation(api.onboarding.start, mine);
    const { play } = await t.mutation(api.onboardingVideos.start, mine);
    expect(await isLocked(t, me.token)).toBe(true);
    for (let report = 1; report <= 6; report++) {
      vi.setSystemTime(Date.now() + 10_000);
      await t.mutation(api.onboardingVideos.report, {
        ...{ ...mine, play, report, positionMs: report * 10_000 },
      });
      expect(await isLocked(t, me.token)).toBe(report < 6);
    }
  });

  test("signs their last document, is let in, and can open it while locked again", async () => {
    const { t, me } = await start(["safety"], BOTH);
    const { token } = me;
    const sent = await readyPaper(t, me.taskOf("safety"));
    const { assignmentId } = sent;
    expect(await isLocked(t, token)).toBe(true);
    await t.query(api.signing.isOn, { token, assignmentId });
    const consent = await t.query(api.signing.currentConsent, { token });
    expect(consent).not.toBeNull();
    await t.action(api.papers.open, { token, assignmentId });
    vi.setSystemTime(Date.now() + 1000);
    const password = PASSWORD;
    expect(
      await t.mutation(api.signing.confirmPassword, {
        ...{ token, assignmentId, password },
      }),
    ).toEqual({ ok: true });
    expect(await isLocked(t, token)).toBe(true);
    await t.action(api.papers.sign, {
      ...{ ...sent, token, consentVersion: "v1" },
      consentSha256: await sha256Hex("TEST"),
    });
    expect(await isLocked(t, token)).toBe(false);

    await giveTask(t, { userId: me.id, by: me.by }, "video");
    expect(await isLocked(t, token)).toBe(true);
    const copy = await t.action(api.papers.openSigned, { token, assignmentId });
    expect(copy).toEqual({ state: "making" });
  });

  test("tells HR about their task in each way, and stays locked", async () => {
    const { t, me } = await start(["6A", "safety"], BOTH);
    await readyVideo(t, me.taskOf("6A"));
    await readyPaper(t, me.taskOf("safety"));
    for (const [key, kind] of [
      ["6A", "broken"],
      ["6A", "question"],
      ["safety", "wontSign"],
    ] as const) {
      await t.mutation(api.onboardingMessages.send, {
        ...{ token: me.token, assignmentId: me.taskOf(key), kind },
        text: kind === "question" ? "The sound stops halfway" : undefined,
      });
      expect(await isLocked(t, me.token)).toBe(true);
    }
    const sent = await t.run((ctx) =>
      ctx.db.query("onboardingMessages").collect(),
    );
    expect(sent.map(({ kind }) => kind)).toEqual([
      "broken",
      "question",
      "wontSign",
    ]);
  });

  test("can give their password and sign out, and nothing else opens with it", async () => {
    const { t, me } = await start(["6A"]);
    const { token } = me;
    const confirm = (password: string) =>
      t.mutation(api.signing.confirmPassword, { token, password });
    expect(await confirm("not the password")).toMatchObject({ ok: false });
    expect(await confirm(PASSWORD)).toEqual({ ok: true });
    expect(await isLocked(t, token)).toBe(true);
    await t.mutation(api.auth.logout, { token });
    expect(await t.query(api.people.me, { token })).toBeNull();
  });
});

/** Two things that answer `null`, tried on what the person really has. */
test("their profile and a file from Resources are there again once they are done", async () => {
  const { t, me } = await start(["6A"]);
  const id = await readyVideo(t, me.taskOf("6A"));
  const { token } = me;
  const both = async () => [
    await t.query(api.people.myProfile, { token }),
    await t.mutation(api.resources.openFile, { token, id, part: "file" }),
  ];
  expect(await both()).toEqual([null, null]);
  await me.finish("6A");
  expect(await both()).toEqual([
    expect.objectContaining({ email: "employee@example.com" }),
    expect.objectContaining({ type: "video/mp4" }),
  ]);
});

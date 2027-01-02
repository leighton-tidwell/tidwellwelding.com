// @vitest-environment node
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { ConvexError, type Infer } from "convex/values";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id, TableNames } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { currentWording } from "./lib/consent";
import { wordsSha256 } from "./lib/paperWords";
import { type Permission, ROLES } from "./lib/permissions";
import type { SignPaper, signPaperWords } from "./lib/signPapers";
// Loaded here because its first load never ends once the clock below is fake.
import "./paperSample";
import "./signedCopyPdf";
import { NO_PAPER, NO_SAMPLE, WRONG_FILE } from "./lib/paperAnswers";
import { TURN_TAKEN } from "./paperTurn";
import { approvedConsent, person, setup, type T } from "./testing.setup";
import { BIGGEST, drawnPaper, testPaper, testWords } from "./testPaper.setup";

/** What the tests change in the mocks below. */
const fake = vi.hoisted(() => ({
  papers: [] as SignPaper[],
  /** Runs while the sample is made, between the two checks. */
  meanwhile: undefined as (() => Promise<unknown>) | undefined,
  /** Added to the sample's end. */
  extra: 0,
  /** How many samples were made. */
  samples: 0,
  /** The current consent wording. Nothing: the real one. */
  consent: undefined as { version: string; wording: string } | undefined,
  /** Whether it is a draft. */
  isDraft: false,
}));
vi.mock("./lib/consent", async (original) => {
  const real = await original<typeof import("./lib/consent")>();
  const currentWording = async () => {
    const { consent } = fake;
    if (!consent) return await real.currentWording();
    return { ...consent, sha256: await sha256Hex(consent.wording) };
  };
  const checkedWording = async () => {
    if (fake.isDraft) throw new ConvexError("Still a draft.");
    return await currentWording();
  };
  return { ...real, currentWording, checkedWording };
});
vi.mock("./lib/signPapers", async (original) => ({
  ...(await original<typeof import("./lib/signPapers")>()),
  get TEST_PAPERS() {
    return fake.papers;
  },
}));
vi.mock("../src/lib/signed-pdf/sample-band", async (original) => {
  const real =
    await original<typeof import("../src/lib/signed-pdf/sample-band")>();
  const addSampleBand: typeof real.addSampleBand = async (...args) => {
    const made = await real.addSampleBand(...args);
    fake.samples += 1;
    await fake.meanwhile?.();
    const longer = new Uint8Array(made.byteLength + fake.extra);
    longer.set(made);
    return longer;
  };
  return { ...real, addSampleBand };
});

const MINUTE = 60_000;
const NOW = Date.UTC(2027, 0, 11, 15);
const PASSWORD = "a-long-enough-password";
const NOT_SIGNED_IN = "Not signed in.";
const NO_ACCESS = "You do not have access to that.";
const one = testPaper("one", 2);
const two = testPaper("two", 3);
const ONE = await sha256Hex(one.buffer);
const TWO = await sha256Hex(two.buffer);
const listed = async (
  file: typeof one,
  cleaned: string,
  pages: number,
  digit: string,
): Promise<SignPaper> => ({
  ...{ original: digit.repeat(64), cleaned, bytes: file.byteLength, pages },
  words: await wordsSha256(testWords(cleaned)),
});

type Signed = { id: Id<"adminUsers">; token: string };
type Sent = FunctionArgs<typeof api.paperPublishing.publish>;
type Answer = FunctionReturnType<typeof api.paperPublishing.publish>;

let t: T;
let owner: Signed;
let dev: Signed;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  // The limiter picks a random moment in the past for its first window. This
  // makes it start now, so that it can't end during a test.
  vi.spyOn(Math, "random").mockReturnValue(0);
  Object.assign(fake, { meanwhile: undefined, extra: 0, samples: 0 });
  Object.assign(fake, { consent: undefined, isDraft: false });
  fake.papers = [
    await listed(one, ONE, 2, "b"),
    await listed(two, TWO, 3, "c"),
  ];
  t = setup();
  owner = await person(t, "owner");
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
  await load(one, ONE);
  dev = await person(t, "developer");
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", dev.id);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function load(
  file: Uint8Array<ArrayBuffer>,
  sha256: string,
  expected = "accepted",
) {
  const answer = await t.mutation(internal.paperLoading.loadPaper, {
    ...{ file: file.buffer, sha256, typedName: "Wanda Example" },
    ...{ words: testWords(sha256), yesOn: "2027-01-10" },
  });
  expect(answer).toBe(expected);
}
const rows = (table: TableNames) =>
  t.run((ctx) => ctx.db.query(table).collect());

/** Opens both files, and gives what the page then sends, both boxes ticked. */
async function look(token = dev.token, sha256 = ONE): Promise<Sent> {
  const seen = await t.action(api.paperLook.check, { token, sha256 });
  const { sampleSha256, wordsSha256 } = seen;
  return {
    ...{ token, sha256, sampleSha256, wordsSha256 },
    ...{ statementChecked: true, sampleChecked: true, password: PASSWORD },
  };
}
const publish = (sent: Sent) => t.action(api.paperPublishing.publish, sent);
async function published(sent: Sent) {
  const answer = await publish(sent);
  if (answer.result !== "published") throw new Error(answer.result);
  return answer.taskId;
}

const SAVED = [
  "onboardingTasks",
  "onboardingVersions",
  "signVersions",
] as const;
const auditOf = async (action: string) =>
  (await t.run((ctx) => ctx.db.query("auditLog").collect())).filter(
    (row) => row.action === action,
  );
/** How many documents there are, by each thing that is saved for one. */
const counts = async () => {
  const saved = await Promise.all(SAVED.map(rows));
  const audit = await auditOf("onboarding.task.created");
  return [...saved, audit].map(({ length }) => length);
};
const NONE = [0, 0, 0, 0];
const JUST_ONE = [1, 1, 1, 1];

/** Answers that, and nothing is saved. */
async function expectAnswer(sent: Sent, result: Answer["result"]) {
  const before = await counts();
  expect(await publish(sent)).toMatchObject({ result });
  expect(await counts()).toEqual(before);
}
/** Refused with these words, and nothing is saved. */
async function expectError(sent: Sent, data: string) {
  const before = await counts();
  const drafts = await rows("signDrafts");
  await expect(publish(sent)).rejects.toMatchObject({ data });
  expect(await rows("signDrafts")).toEqual(drafts);
  expect(await counts()).toEqual(before);
}

/** How many wrong passwords, and how many in all, somebody has left. */
const triesLeft = (key = dev.id) =>
  t.run(async (ctx) => {
    const left = async (name: string, rate: number) => {
      const config = {
        kind: "fixed window",
        rate,
        period: 15 * MINUTE,
      } as const;
      const { getValue } = components.rateLimiter.lib;
      return (await ctx.runQuery(getValue, { name, key, config })).value;
    };
    return [
      await left("passwordRecheck", 5),
      await left("passwordRecheckTotal", 20),
    ];
  });
const ALL_TRIES = [5, 20];

const setPermission = (
  userId: Id<"adminUsers">,
  permission: Permission,
  effect: "grant" | "deny",
  expiresAt?: number,
) =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      ...{ userId, permission, effect, reason: "Made up", expiresAt },
      ...{ grantedBy: userId, createdAt: NOW },
    }),
  );
const withdraw = (version?: string, sha256 = ONE) =>
  t.mutation(internal.paperWithdrawing.withdrawPaper, {
    ...{ sha256, typedName: "Wanda Example", version },
  });
async function signInAgain() {
  const session = await t.mutation(api.auth.login, {
    email: "developer@example.com",
    password: PASSWORD,
  });
  if (!session.ok || !session.token) throw new Error("not signed in");
  return session.token;
}
const draftRow = async () => {
  const [draft] = await t.run((ctx) => ctx.db.query("signDrafts").collect());
  if (!draft) throw new Error("no draft");
  return draft;
};
const NEWER = "f".repeat(64);
/** Other words for the loaded paper, on the list too. */
async function changeWords(
  words: Infer<typeof signPaperWords> = testWords(NEWER),
) {
  const [entry] = fake.papers;
  if (!entry) throw new Error("no entry");
  fake.papers[0] = { ...entry, words: await wordsSha256(words) };
  const { _id } = await draftRow();
  await t.run((ctx) => ctx.db.patch(_id, { words }));
}

describe("who can publish", () => {
  test.each(["owner", "developer"] as const)(
    "the %s who runs signing can, and not once they don't any more",
    async (role) => {
      const { token } = { owner, developer: dev }[role];
      const seen = await look(token);
      vi.stubEnv("ADMIN_OWNER_ID", "made-up");
      await expectError(seen, NO_ACCESS);
      vi.stubEnv("ADMIN_OWNER_ID", owner.id);
      await published(seen);
      expect(await counts()).toEqual(JUST_ONE);
    },
  );

  test.each(ROLES)(
    "a person who is %s can't, also with the permission",
    async (role) => {
      // Free the email person() uses for a second account of the same role.
      if (role === "owner" || role === "developer") {
        const signing = role === "owner" ? owner : dev;
        await t.run((ctx) =>
          ctx.db.patch(signing.id, { email: `signing-${role}@example.com` }),
        );
      }
      const { id, token } = await person(t, role);
      await setPermission(id, "onboarding.manage", "grant");
      const seen = { ...(await look()), token };
      // The same for a paper that isn't there.
      for (const sha256 of [ONE, TWO, "made up"]) {
        await expectError({ ...seen, sha256 }, NO_ACCESS);
      }
      expect(await triesLeft(id)).toEqual(ALL_TRIES);
    },
  );

  test("HR can't once it is denied to them, and nobody can without a session", async () => {
    const seen = await look();
    await expectError({ ...seen, token: "made up" }, NOT_SIGNED_IN);
    // Nor can the developer who runs signing.
    for (const { id, token } of [await person(t, "hr"), dev]) {
      await setPermission(id, "onboarding.manage", "deny");
      await expectError({ ...seen, token }, NO_ACCESS);
    }
    expect(await triesLeft()).toEqual(ALL_TRIES);
  });
});

describe("what is published", () => {
  test("the loaded paper and its own words, with one audit line that says who and what", async () => {
    const seen = await look();
    const taskId = await published(seen);
    expect(await counts()).toEqual(JUST_ONE);
    const { storageId } = await draftRow();
    const words = testWords(ONE);
    const [task] = await rows("onboardingTasks");
    const [version] = await rows("onboardingVersions");
    expect(task).toMatchObject({
      ...{ _id: taskId, createdBy: dev.id, kind: "sign", title: words.title },
      ...{ audience: "contractor", active: true, currentVersion: version?._id },
    });
    expect(version).toMatchObject({
      createdBy: dev.id,
      ...{ taskId, number: 1, title: words.title, bucket: "signing" },
      file: { key: storageId, sha256: ONE, bytes: one.byteLength },
    });
    const editionDate = Date.UTC(2027, 0, 2);
    const { act, statement, editionLabel } = words;
    expect(await rows("signVersions")).toEqual([
      expect.objectContaining({
        ...{ versionId: version?._id, act, statement, pages: 2 },
        ...{ editionLabel, editionDate, ...(await approvedConsent()) },
      }),
    ]);
    const [line] = await auditOf("onboarding.task.created");
    expect(line).toMatchObject({ actorId: dev.id, recordId: taskId });
    const after = line?.after;
    expect(typeof after === "string" ? JSON.parse(after) : after).toEqual({
      ...{ kind: "sign", title: words.title, audience: "contractor" },
      ...{ versionId: version?._id, number: 1, sha256: ONE, act, editionLabel },
      ...{ sampleSha256: seen.sampleSha256, editionDate: "2027-01-02" },
      statementSha256: await sha256Hex(statement),
      ...(await approvedConsent()),
    });
    // Nobody has it yet.
    expect(await rows("onboardingAssignments")).toEqual([]);
    expect(await triesLeft()).toEqual([5, 19]);
  });

  test("the history says who published it and who stopped it", async () => {
    const taskId = await published(await look());
    const history = () => t.query(api.paperHistory.list, { token: dev.token });
    const byDev = { by: "developer", at: expect.any(Number) };
    const row = { taskId, published: byDev };
    expect(await history()).toEqual([{ ...row, stopped: null }]);
    const { token } = owner;
    await t.mutation(api.onboarding.retireTask, { token, taskId });
    const stopped = { by: "owner", at: expect.any(Number) };
    expect(await history()).toEqual([{ ...row, stopped }]);
  });

  test("giving depends on permission, not who published it", async () => {
    const taskId = await published(await look());
    const worker = await person(t, "employee");
    await t.run((ctx) => ctx.db.patch(worker.id, { workType: "contractor" }));
    const hr = await person(t, "hr");
    const given = { taskId, userId: worker.id, password: PASSWORD };
    const giving = (token: string, userId = worker.id) =>
      t.mutation(api.paperGiving.give, { ...given, token, userId });
    // Who published it doesn't run signing any more.
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", "");
    for (const { id, token } of [hr, dev]) {
      for (const userId of [worker.id, id]) {
        if (id === hr.id || userId === id)
          await expect(giving(token, userId)).rejects.toMatchObject({
            data:
              id === hr.id
                ? NO_ACCESS
                : "This document can only go to an active account that's marked as a contractor.",
          });
        const usual = { token, taskIds: [taskId], userId };
        await expect(
          t.mutation(api.onboarding.assign, usual),
        ).rejects.toThrow();
      }
    }
    expect(await rows("onboardingAssignments")).toEqual([]);
    await giving(dev.token);
    expect(await rows("onboardingAssignments")).toHaveLength(1);
  });

  test("it leaves the list of loaded papers, can still be looked at, and is never loaded again", async () => {
    await load(two, TWO);
    await published(await look());
    const loaded = await t.query(api.paperLook.loaded, { token: dev.token });
    expect(loaded.map(({ sha256 }) => sha256)).toEqual([TWO]);
    expect(await look()).toMatchObject({ sha256: ONE });
    await load(one, ONE, "refused");
  });

  test("a paper of 4 MiB can be published", async () => {
    const file = testPaper(BIGGEST, 1);
    expect(file.byteLength).toBe(4 * 1024 * 1024);
    const sha256 = await sha256Hex(file.buffer);
    fake.papers.push(await listed(file, sha256, 1, "d"));
    await load(file, sha256);
    await published(await look(dev.token, sha256));
    expect(await counts()).toEqual(JUST_ONE);
  });
});

describe("whether anything can be published now", () => {
  const now = (token = dev.token, sha256?: string) =>
    t.query(api.paperPublishing.canPublish, { token, sha256 });
  const state = async (sha256?: string) => (await now(dev.token, sha256)).state;

  test("it says what publishing itself would answer", async () => {
    expect(await state()).toBe("open");
    fake.isDraft = true;
    expect(await state()).toBe("draftWording");
    fake.isDraft = false;
    const taskId = await published(await look());
    expect(await state(ONE)).toBe("already");
    await t.mutation(api.onboarding.retireTask, { token: dev.token, taskId });
    expect(await state(ONE)).toBe("already");
    // Another one can be, as before, and so says a page that names none.
    expect(await state(TWO)).toBe("open");
    expect(await state()).toBe("open");
  });

  test("it needs the permission to publish", async () => {
    const { id, token } = await person(t, "manager");
    await setPermission(id, "signedpapers.read", "grant");
    await expect(now(token)).rejects.toMatchObject({ data: NO_ACCESS });
    await expect(now("made up")).rejects.toMatchObject({ data: NOT_SIGNED_IN });
    await setPermission(id, "onboarding.manage", "grant");
    expect(await now(token)).toEqual({ state: "open" });
  });
});

describe("more than one document", () => {
  test.each(["in use", "archived", "withdrawn"])(
    "another one beside the first, which is %s, and the same one never again",
    async (state) => {
      await load(two, TWO);
      const first = await look();
      const second = await look(dev.token, TWO);
      const taskId = await published(first);
      const sent = { token: dev.token, taskId };
      if (state === "archived")
        await t.mutation(api.onboarding.retireTask, sent);
      const [version] = await rows("onboardingVersions");
      if (state === "withdrawn") await withdraw(version?._id);
      // The page asks about this one, and hears that it can be.
      const asked = { token: dev.token, sha256: TWO };
      expect(await t.query(api.paperPublishing.canPublish, asked)).toEqual({
        state: "open",
      });
      await published(second);
      await (state === "withdrawn"
        ? expectError(first, NO_PAPER)
        : expectAnswer(first, "already"));
      await expectAnswer(second, "already");
      expect(await counts()).toEqual([2, 2, 2, 2]);
    },
  );

  test("two different ones, both saving, are both published", async () => {
    await load(two, TWO);
    const both = [await look(), await look(owner.token, TWO)];
    const { version, sha256 } = await currentWording();
    const answers = await Promise.all(
      both.map(({ statementChecked, sampleChecked, ...asked }) =>
        t.mutation(internal.paperPublishing.save, {
          ...{ ...asked, consent: { version, sha256 } },
        }),
      ),
    );
    expect(answers.map(({ result }) => result)).toEqual([
      "published",
      "published",
    ]);
    expect(await counts()).toEqual([2, 2, 2, 2]);
  });
});

describe("only one document", () => {
  /** Two at the same moment: one gets the turn, the other is told to wait. */
  async function atOnce(first: Sent, second: Sent) {
    const calls = [publish(first), publish(second)];
    const settled = await Promise.allSettled(calls);
    const results = settled.map((one) =>
      one.status === "fulfilled" ? one.value.result : one.reason.data,
    );
    expect(results.toSorted()).toEqual([TURN_TAKEN, "published"]);
    expect(await counts()).toEqual(JUST_ONE);
    await expectAnswer(second, "already");
  }
  /** One loses its turn while its sample is made, and the other gets it. */
  async function oneTooLate(first: Sent, second: Sent) {
    fake.meanwhile = async () => {
      fake.meanwhile = undefined;
      vi.setSystemTime(Date.now() + 31 * MINUTE);
      await published(await look(second.token, second.sha256));
    };
    await expect(publish(first)).rejects.toMatchObject({ data: TURN_TAKEN });
    expect(await counts()).toEqual(JUST_ONE);
  }
  /** Both have made their sample, one after the other, before either is saved. */
  async function bothSaving(...both: Sent[]) {
    const { version, sha256 } = await currentWording();
    const answers = both.map(({ statementChecked, sampleChecked, ...asked }) =>
      t.mutation(internal.paperPublishing.save, {
        ...{ ...asked, consent: { version, sha256 } },
      }),
    );
    const results = (await Promise.all(answers)).map(({ result }) => result);
    expect(results.toSorted()).toEqual(["already", "published"]);
    expect(await counts()).toEqual(JUST_ONE);
  }
  const TWO_WAYS = [
    ["at once", atOnce],
    ["one of them too late", oneTooLate],
    ["both saving", bothSaving],
  ] as const;

  // Two people, the same paper.
  test.each(TWO_WAYS)("two, %s, give one document", async (_, both) => {
    await both(await look(), await look(owner.token));
  });

  test.each(TWO_WAYS)(
    "the same one twice, %s, gives one document",
    async (_, both) => {
      const seen = await look();
      await both(seen, seen);
    },
  );
});

describe("what was looked at", () => {
  test("without a look of one's own in this session, it says to look again", async () => {
    const seen = await look();
    await expectAnswer({ ...seen, token: owner.token }, "lookAgain");
    await expectAnswer({ ...seen, token: await signInAgain() }, "lookAgain");
    await load(two, TWO);
    await expectAnswer(
      { ...seen, sha256: TWO, wordsSha256: await wordsSha256(testWords(TWO)) },
      "lookAgain",
    );
    expect(await triesLeft()).toEqual(ALL_TRIES);
    await published(seen);
  });

  test("a look lasts 30 minutes", async () => {
    const seen = await look();
    vi.setSystemTime(NOW + 29 * MINUTE);
    await expectAnswer({ ...seen, password: "wrong" }, "wrong");
    vi.setSystemTime(NOW + 30 * MINUTE + 1000);
    await expectAnswer(seen, "lookAgain");
    await published(await look());
  });

  test("a look that gets too old while the sample is made doesn't count", async () => {
    const seen = await look();
    vi.setSystemTime(NOW + 29 * MINUTE);
    fake.meanwhile = async () => vi.setSystemTime(NOW + 31 * MINUTE);
    await expectAnswer(seen, "lookAgain");
  });

  test("another SHA-256 of the sample or the words is a change", async () => {
    const seen = await look();
    const other = "e".repeat(64);
    await expectAnswer({ ...seen, sampleSha256: other }, "changed");
    await expectAnswer({ ...seen, wordsSha256: other }, "changed");
    // Not the file's own in place of the sample's.
    await expectAnswer({ ...seen, sampleSha256: ONE }, "changed");
    expect(await triesLeft()).toEqual(ALL_TRIES);
  });

  test.each([
    ["version", { version: "another" }],
    ["wording alone", { wording: "TEST consent" }],
  ])(
    "another consent %s since the look is a change, until both files are opened again",
    async (_, change) => {
      const seen = await look();
      const consent = { ...(await currentWording()), ...change };
      fake.consent = consent;
      await expectAnswer(seen, "changed");
      await published(await look());
      expect(await rows("signVersions")).toMatchObject([
        {
          consentVersion: consent.version,
          consentSha256: await sha256Hex(consent.wording),
        },
      ]);
    },
  );

  test("other words since the look are a change, until both files are opened again", async () => {
    const seen = await look();
    await changeWords();
    await expectAnswer(seen, "changed");
    const { wordsSha256: newer } = await look();
    await expectAnswer({ ...seen, wordsSha256: newer }, "changed");
    await published(await look());
    const [version] = await rows("onboardingVersions");
    expect(version).toMatchObject({ title: testWords(NEWER).title });
  });

  test("so are words that were changed and then changed back", async () => {
    const seen = await look();
    const { _id, words } = await draftRow();
    await t.run((ctx) =>
      ctx.db.patch(_id, { words, loadedAt: Date.now() + 1 }),
    );
    vi.setSystemTime(Date.now() + 1000);
    await expectAnswer(seen, "changed");
    await published(await look());
  });

  test("another sample than the one that was looked at is a change", async () => {
    const seen = await look();
    fake.extra = 1;
    await expectAnswer(seen, "changed");
    // Nor with the new one's SHA-256, known from somebody else's look.
    const { sampleSha256 } = await look(owner.token);
    expect(sampleSha256).not.toBe(seen.sampleSha256);
    await expectAnswer({ ...seen, sampleSha256 }, "changed");
    expect(await triesLeft()).toEqual(ALL_TRIES);
  });

  test("a sample that can't be made any more says so, before the password", async () => {
    const seen = await look();
    fake.meanwhile = async () => {
      throw new Error("no band");
    };
    await expectError(seen, NO_SAMPLE);
    expect(await triesLeft()).toEqual(ALL_TRIES);
  });

  test("a paper with more than 32 drawings has no sample, before the password", async () => {
    const file = await drawnPaper(33);
    const sha256 = await sha256Hex(file.buffer);
    fake.papers.push(await listed(file, sha256, 33, "d"));
    await load(file, sha256);
    const words = await wordsSha256(testWords(sha256));
    const seen = { ...(await look()), sha256, wordsSha256: words };
    // As if it was looked at before there was this limit.
    const [row] = await rows("signLooks");
    if (!row) throw new Error("No look was saved");
    await t.run((ctx) => ctx.db.patch(row._id, { sha256, wordsSha256: words }));
    await expectError(seen, NO_SAMPLE);
    expect(await triesLeft()).toEqual(ALL_TRIES);
    // The turn is free again.
    await published(await look());
  });

  test("both boxes have to be ticked", async () => {
    const seen = await look();
    for (const box of ["statementChecked", "sampleChecked"]) {
      await expectError({ ...seen, [box]: false }, "Tick both boxes first.");
    }
  });
});

const giveTo = (userId: Id<"adminUsers">, taskId: Id<"onboardingTasks">) =>
  t.mutation(api.paperGiving.give, {
    ...{ token: owner.token, userId, taskId, password: PASSWORD },
  });
/** Publishes it, gives it to a contractor, who opens it and confirms their
 * password. */
async function readyToSign() {
  const taskId = await published(await look());
  const { id: userId, token } = await person(t, "employee");
  await t.run((ctx) => ctx.db.patch(userId, { workType: "contractor" }));
  expect(await giveTo(userId, taskId)).toMatchObject({ result: "given" });
  const [assignment] = await t.run((ctx) =>
    ctx.db.query("onboardingAssignments").collect(),
  );
  if (!assignment) throw new Error("not given");
  const mine = { token, assignmentId: assignment._id };
  await t.action(api.papers.open, mine);
  vi.setSystemTime(Date.now() + 1000);
  expect(
    await t.mutation(api.signing.confirmPassword, {
      ...{ ...mine, password: PASSWORD },
    }),
  ).toEqual({ ok: true });
  return { taskId, userId, mine };
}
async function sign(
  mine: Awaited<ReturnType<typeof readyToSign>>["mine"],
  act: "received" | "agreed" = "received",
) {
  const { statement } = testWords(ONE);
  const { version, wording } = await currentWording();
  return await t.action(api.papers.sign, {
    ...{ ...mine, typedName: "Wanda Example", shownSha256: ONE, act },
    statementSha256: await sha256Hex(statement),
    ...{ consentVersion: version, consentSha256: await sha256Hex(wording) },
  });
}

test("with no row for a switch it is published, given, opened and signed", async () => {
  const { taskId, userId, mine } = await readyToSign();
  // All that a document published on January 1, 2027 has. One with only these
  // fields has to go the whole way below, whatever publishing saves later.
  const at = expect.any(Number);
  const own = { _id: expect.any(String), _creationTime: at };
  const { title, audience, editionDate, ...words } = testWords(ONE);
  const { version, sha256: consentSha256 } = await currentWording();
  const [task] = await rows("onboardingTasks");
  const versionId = task && "currentVersion" in task && task.currentVersion;
  expect(await Promise.all(SAVED.map(rows))).toEqual([
    [
      {
        ...{ ...own, _id: taskId, kind: "sign", title, audience, active: true },
        ...{ currentVersion: versionId, createdBy: dev.id, updatedAt: at },
      },
    ],
    [
      {
        ...{ ...own, _id: versionId, taskId, number: 1, title },
        bucket: "signing",
        file: { key: expect.any(String), sha256: ONE, bytes: one.byteLength },
        ...{ createdBy: dev.id, createdAt: at },
      },
    ],
    [
      {
        ...{ ...own, versionId, ...words, pages: 2 },
        editionDate: Date.parse(editionDate),
        ...{ consentVersion: version, consentSha256 },
      },
    ],
  ]);

  await sign(mine);
  expect(await rows("signRecords")).toMatchObject([{ userId, sha256: ONE }]);
  expect(await rows("onboardingAssignments")).toMatchObject([
    { state: "done" },
  ]);
  expect(await rows("signSettings")).toEqual([]);

  // The signed copy is made by itself, and the signer can open it.
  await vi.waitFor(
    async () => expect(await rows("signFiles")).toHaveLength(1),
    10_000,
  );
  await t.finishInProgressScheduledFunctions();
  const copy = await t.action(api.papers.openSigned, mine);
  if (copy.state !== "ready") throw new Error(copy.state);
  const bytes = new Uint8Array(copy.file);
  expect(bytes.slice(0, one.length)).toEqual(one);
  expect(bytes.length).toBeGreaterThan(one.length);
  // The paper's own two pages, with the signature after them.
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBeGreaterThan(2);
});

test("one to agree to is given, opened, signed and copied, and both lists say agreed", async () => {
  await changeWords({ ...testWords(ONE), act: "agreed" });
  const { userId, mine } = await readyToSign();
  const lists = async () => {
    const own = await t.query(api.onboarding.mine, { token: mine.token });
    const ask = { token: owner.token, userId };
    const theirs = await t.query(api.onboarding.forPerson, ask);
    return [...own.tasks, ...theirs.tasks].map(({ kind, state, act }) => ({
      ...{ kind, state, act },
    }));
  };
  const open = { kind: "sign", state: "open", act: "agreed" };
  expect(await lists()).toEqual([open, open]);
  await sign(mine, "agreed");
  const done = { ...open, state: "done" };
  expect(await lists()).toEqual([done, done]);

  await vi.waitFor(
    async () => expect(await rows("signFiles")).toHaveLength(1),
    10_000,
  );
  const [[record], [copy]] = await t.run((ctx) =>
    Promise.all([
      ctx.db.query("signRecords").collect(),
      ctx.db.query("signFiles").collect(),
    ]),
  );
  expect(record).toMatchObject({ userId, sha256: ONE, act: "agreed" });
  expect(copy?.recordId).toBe(record?._id);
  const stored = await t.run(async (ctx) => {
    const blob = copy && (await ctx.storage.get(copy.storageId));
    return (await blob?.arrayBuffer()) ?? null;
  });
  const file = new Uint8Array(stored ?? new ArrayBuffer(0));
  // The paper as it was, then the signature pages.
  expect(file.slice(0, one.length)).toEqual(one);
  expect(file.length).toBeGreaterThan(one.length);
});

test.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
  [
    "off",
    () => t.run((ctx) => ctx.db.patch(owner.id, { status: "deactivated" })),
    () => t.run((ctx) => ctx.db.patch(owner.id, { status: "active" })),
  ],
  [
    "not set",
    async () => vi.stubEnv("ADMIN_OWNER_ID", undefined),
    async () => vi.stubEnv("ADMIN_OWNER_ID", owner.id),
  ],
])(
  "withdrawn while the owner's account is %s: nobody is given it, opens it or signs it any more",
  async (_, without, again) => {
    const { taskId, mine } = await readyToSign();
    const other = await person(t, "manager");
    await t.run((ctx) => ctx.db.patch(other.id, { workType: "contractor" }));
    const [version] = await rows("onboardingVersions");
    await without();
    expect(await withdraw(version?._id)).toMatchObject({
      ...{ result: "accepted", openTasks: 1 },
    });
    await again();
    const { title } = testWords(ONE);
    await expect(giveTo(other.id, taskId)).rejects.toMatchObject({
      data: `${title} was withdrawn.`,
    });
    const blocked = { data: expect.stringContaining("was withdrawn, so it") };
    await expect(t.action(api.papers.open, mine)).rejects.toMatchObject(
      blocked,
    );
    await expect(sign(mine)).rejects.toMatchObject(blocked);
    expect(await rows("signRecords")).toEqual([]);
    expect(await rows("onboardingAssignments")).toHaveLength(1);
  },
);

describe("a paper that can't be published", () => {
  test.each<[string, () => unknown]>([
    ["was withdrawn", () => withdraw()],
    ["is no longer on the list", () => fake.papers.shift()],
  ])("one that %s, after the look", async (_, change) => {
    const seen = await look();
    await change();
    await expectError(seen, NO_PAPER);
  });

  test("one that isn't loaded", async () => {
    await expectError({ ...(await look()), sha256: TWO }, NO_PAPER);
  });

  test("any, while the consent wording is a draft, but both files can be opened", async () => {
    fake.isDraft = true;
    const seen = await look();
    fake.samples = 0;
    await expectAnswer(seen, "draftWording");
    // Refused before the sample is made again and before the password.
    expect(fake.samples).toBe(0);
    await expectAnswer({ ...seen, password: "wrong" }, "draftWording");
    expect(await counts()).toEqual(NONE);
    expect(await triesLeft()).toEqual(ALL_TRIES);
    // The same look counts once that wording is checked.
    fake.isDraft = false;
    await published(seen);
  });

  test.each<[string, Uint8Array<ArrayBuffer> | undefined]>([
    ["is gone", undefined],
    ["has another size", new Uint8Array([...one, 32])],
    [
      "has the right size and other bytes",
      one.map((byte, i) => (i === 20 ? byte ^ 1 : byte)),
    ],
  ])("one whose stored file %s", async (_, bytes) => {
    const seen = await look();
    const { _id, storageId } = await draftRow();
    await t.run(async (ctx) => {
      if (!bytes) return await ctx.storage.delete(storageId);
      const other = await ctx.storage.store(new Blob([bytes]));
      await ctx.db.patch(_id, { storageId: other });
    });
    await expectError(seen, WRONG_FILE);
    expect(await triesLeft()).toEqual(ALL_TRIES);
  });
});

test.each<
  [string, Answer["result"] | { data: string }, () => Promise<unknown>]
>([
  [
    "the permission is denied",
    { data: NO_ACCESS },
    () => setPermission(dev.id, "onboarding.manage", "deny"),
  ],
  [
    "the session ends",
    { data: NOT_SIGNED_IN },
    () => t.mutation(api.auth.logout, { token: dev.token }),
  ],
  [
    "the account is turned off",
    { data: NOT_SIGNED_IN },
    () => t.run((ctx) => ctx.db.patch(dev.id, { status: "deactivated" })),
  ],
  ["the paper is withdrawn", { data: NO_PAPER }, () => withdraw()],
  ["the words change, on the list too", "changed", changeWords],
  [
    "the consent wording becomes a draft",
    "draftWording",
    async () => {
      fake.isDraft = true;
    },
  ],
  [
    "the consent wording changes",
    "changed",
    async () => {
      fake.consent = { ...(await currentWording()), wording: "TEST consent" };
    },
  ],
  [
    "the consent wording gets another version",
    "changed",
    async () => {
      fake.consent = { ...(await currentWording()), version: "another" };
    },
  ],
  [
    "the stored file goes",
    { data: WRONG_FILE },
    async () => {
      const { storageId } = await draftRow();
      await t.run((ctx) => ctx.storage.delete(storageId));
    },
  ],
])(
  "saves nothing and uses no password try when %s while the sample is made",
  async (_, expected, change) => {
    const seen = await look();
    fake.meanwhile = change;
    await (typeof expected === "string"
      ? expectAnswer(seen, expected)
      : expectError(seen, expected.data));
    expect(await counts()).toEqual(NONE);
    expect(await triesLeft()).toEqual(ALL_TRIES);
  },
);

test("a right to run signing that ends while the sample is made saves nothing", async () => {
  const seen = await look();
  fake.meanwhile = async () => vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", "");
  // Refused before the password, so a wrong one isn't told from the right one.
  await expectError({ ...seen, password: "wrong" }, NO_ACCESS);
  expect(await triesLeft()).toEqual(ALL_TRIES);
});

describe("the password", () => {
  test("a wrong one is counted and publishes nothing, five in 15 minutes", async () => {
    const seen = await look();
    for (let left = 4; left >= 0; left--) {
      await expectAnswer({ ...seen, password: "wrong" }, "wrong");
      expect(await triesLeft()).toEqual([left, 15 + left]);
    }
    // The right one doesn't help now.
    const answer = await publish(seen);
    expect(answer).toMatchObject({ result: "limited" });
    if (answer.result !== "limited") throw new Error("not limited");
    expect(answer.retryAt).toBeGreaterThan(Date.now());
    expect(await counts()).toEqual(NONE);
    vi.setSystemTime(answer.retryAt + 1000);
    await published(seen);
  });

  test("a try counts for the caller, not for whoever loaded the paper", async () => {
    await expectAnswer({ ...(await look()), password: "" }, "wrong");
    expect(await triesLeft(owner.id)).toEqual(ALL_TRIES);
    expect(await triesLeft()).toEqual([4, 19]);
  });
});

test("20 tries in 15 minutes for each person, over all sessions, and refusals don't count", async () => {
  const seen = await look();
  const start = async (sent: Sent) => {
    const { token, sha256, sampleSha256, wordsSha256 } = sent;
    const asked = { token, sha256, sampleSha256, wordsSha256 };
    const answer = await t.mutation(internal.paperPublishing.start, asked);
    if (answer.result === "ready") {
      const { turn } = answer.paper;
      await t.mutation(internal.paperTurn.end, { turn });
    }
    return answer;
  };
  fake.isDraft = true;
  for (let i = 0; i < 5; i++) await expectAnswer(seen, "draftWording");
  fake.isDraft = false;
  const other = await look(await signInAgain());
  for (let i = 0; i < 10; i++) {
    for (const sent of [seen, other]) {
      expect(await start(sent)).toMatchObject({ result: "ready" });
    }
  }
  fake.samples = 0;
  const TOO_OFTEN =
    "You have tried to publish too many times. Try again in 15 minutes.";
  await expectError(seen, TOO_OFTEN);
  await expectError(other, TOO_OFTEN);
  // No sample was made for those.
  expect(fake.samples).toBe(0);
  vi.setSystemTime(NOW + 15 * MINUTE + 1000);
  await published(seen);
});

test("a published document that was withdrawn can't be brought back, and its file is never published again", async () => {
  const seen = await look();
  const taskId = await published(seen);
  const sent = { token: dev.token, taskId };
  await t.mutation(api.onboarding.retireTask, sent);
  await t.mutation(api.onboarding.unretireTask, {
    ...sent,
    token: owner.token,
  });
  const [version] = await rows("onboardingVersions");
  expect(await withdraw(version?._id)).toMatchObject({ result: "accepted" });
  const marks = await rows("signWithdrawals");
  expect(marks).toHaveLength(1);
  await t.mutation(api.onboarding.retireTask, sent);
  const { title } = testWords(ONE);
  await expect(
    t.mutation(api.onboarding.unretireTask, sent),
  ).rejects.toMatchObject({
    data: `${title} was withdrawn, so it can't be brought back.`,
  });
  expect(await rows("signWithdrawals")).toEqual(marks);
  await expectError(seen, NO_PAPER);
});

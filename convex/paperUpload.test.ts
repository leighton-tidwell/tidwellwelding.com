// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UPLOAD_LIMITS } from "../src/lib/signed-pdf/limits";
import { RULES_VERSION } from "../src/lib/signed-pdf/upload-rules";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { NO_PAPER } from "./lib/paperAnswers";
import { wordsSha256 } from "./lib/paperWords";
import { ROLES } from "./lib/permissions";
// Loaded here because its first load never ends once the clock below is fake.
import "./paperCleaning";
import { person, saveDocument, setup, type T } from "./testing.setup";
import { testPaper, testWords } from "./testPaper.setup";

/** Runs after a file is cleaned, before its draft is saved. */
const fake = vi.hoisted(() => ({
  meanwhile: undefined as (() => Promise<unknown>) | undefined,
}));
vi.mock("../src/lib/signed-pdf/upload-rules", async (original) => {
  const real =
    await original<typeof import("../src/lib/signed-pdf/upload-rules")>();
  const cleanUpload: typeof real.cleanUpload = async (...args) => {
    const made = await real.cleanUpload(...args);
    await fake.meanwhile?.();
    return made;
  };
  return { ...real, cleanUpload };
});

const MINUTE = 60_000;
const NOW = Date.UTC(2027, 0, 11, 15);
const NO_ACCESS = { data: "You do not have access to that." };
const ONE = testPaper("one", 2);
const TWO = testPaper("two", 3);
const words = testWords("first");
const otherWords = testWords("second");

let t: T;
let owner: { id: Id<"adminUsers">; token: string };
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  // The limiter picks a random moment in the past for its first window. This
  // makes it start now, so that it can't end during a test.
  vi.spyOn(Math, "random").mockReturnValue(0);
  fake.meanwhile = undefined;
  t = setup();
  owner = await person(t, "owner");
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** The second account that runs signing. */
async function signingDeveloper() {
  const developer = await person(t, "developer");
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer.id);
  return developer;
}

let attempts = 0;
type Sent = {
  token?: string;
  attempt?: string;
  words?: Record<keyof typeof words, string>;
  changes?: string;
  wordsSha256?: string;
};
const upload = (file = ONE, sent: Sent = {}) =>
  t.action(api.paperUpload.upload, {
    ...{ token: owner.token, attempt: `attempt-${++attempts}`, words },
    ...{ file: file.buffer, ...sent },
  });
/** Uploads one that is fine, and gives the SHA-256 of its draft. */
async function saved(file = ONE, sent: Sent = {}) {
  const answer = await upload(file, sent);
  if (answer.result !== "saved") throw new Error(answer.result);
  return answer.sha256;
}
const cancel = (attempt: string, token = owner.token) =>
  t.mutation(api.paperUpload.cancel, { token, attempt });
const changeWords = (
  sha256: string,
  to: Sent["words"],
  token = owner.token,
  from?: string,
) =>
  t.mutation(api.paperUpload.changeWords, {
    ...{ token, sha256, words: to ?? words, wordsSha256: from },
  });
const throwAway = (sha256: string, token = owner.token, from?: string) =>
  t.mutation(api.paperUpload.throwAway, { token, sha256, wordsSha256: from });
const drafts = () => t.run((ctx) => ctx.db.query("signDrafts").collect());
const files = () => t.run((ctx) => ctx.db.system.query("_storage").collect());
const turns = () => t.run((ctx) => ctx.db.query("paperTurns").collect());
const thrownAway = () =>
  t.run(async (ctx) => {
    const rows = await ctx.db.query("auditLog").collect();
    return rows.filter(({ action }) => action === "paper.thrownAway");
  });
async function expectNothingSaved() {
  expect(await drafts()).toEqual([]);
  expect(await files()).toEqual([]);
  expect((await turns()).every((one) => !one.takenUntil)).toBe(true);
}
/** A published document with this file. */
const publish = (sha256: string, title: string) =>
  t.run(async (ctx) => {
    const file = { key: "made-up", sha256, bytes: 7 };
    return await saveDocument(ctx, owner.id, {
      ...{ title, audience: "contractor", kind: "sign" },
      files: { bucket: "signing", file },
    });
  });

describe("uploading a document", () => {
  test("saves the cleaned file as a draft that can be looked at", async () => {
    const sha256 = await saved();
    const [draft, ...others] = await drafts();
    expect(others).toEqual([]);
    expect(draft).toMatchObject({
      ...{ sha256, pages: 2, words },
      upload: {
        ...{ kind: "sign", rulesVersion: RULES_VERSION, by: owner.id },
        rawSha256: await sha256Hex(ONE.buffer),
        wordsSha256: await wordsSha256(words),
      },
    });
    expect(draft?.loadedAt).toBeGreaterThanOrEqual(NOW);
    // Only the cleaned one is kept.
    const kept = await files();
    expect(kept.map(({ _id, size }) => [_id, size])).toEqual([
      [draft?.storageId, draft?.bytes],
    ]);
    const { token } = owner;
    expect(await t.query(api.paperLook.loaded, { token })).toMatchObject([
      { sha256, words, pages: 2 },
    ]);
    const look = await t.action(api.paperLook.check, { token, sha256 });
    expect(await sha256Hex(look.file)).toBe(sha256);
  });

  test.each([...ROLES, "no session"] as const)(
    "is only for the two accounts that run signing: refuses %s",
    async (role) => {
      const sha256 = await saved();
      const developer = await signingDeveloper();
      await saved(TWO, { token: developer.token, words: otherWords });
      // Free the email person() uses for a second account of the same role.
      if (role === "owner" || role === "developer") {
        const signing = role === "owner" ? owner : developer;
        await t.run((ctx) =>
          ctx.db.patch(signing.id, { email: `signing-${role}@example.com` }),
        );
      }
      let token = "nobody";
      if (role !== "no session") {
        const account = await person(t, role);
        token = account.token;
        await t.run((ctx) =>
          ctx.db.insert("permissionOverrides", {
            ...{
              userId: account.id,
              permission: "onboarding.manage",
              effect: "grant",
            },
            ...{ grantedBy: owner.id, reason: "Made up", createdAt: NOW },
          }),
        );
      }
      const refusal =
        role === "no session" ? { data: "Not signed in." } : NO_ACCESS;
      const state = async () => ({
        drafts: await drafts(),
        files: await files(),
        turns: await turns(),
        looks: await t.run((ctx) => ctx.db.query("signLooks").collect()),
      });
      const before = await state();
      const list = t.query(api.paperLook.loaded, { token });
      if (role === "no session")
        await expect(list).rejects.toMatchObject(refusal);
      else expect(await list).toEqual([]);
      await expect(
        t.action(api.paperLook.check, { token, sha256 }),
      ).rejects.toMatchObject(
        role === "no session" ? refusal : { data: NO_PAPER },
      );
      const fresh = testPaper("third", 1);
      const calls = {
        upload: () => upload(fresh, { token, words: testWords("third") }),
        replace: () => upload(fresh, { token, changes: sha256 }),
        limits: () => t.query(api.paperUpload.limits, { token }),
        cancel: () => cancel("attempt-0", token),
        changeWords: () => changeWords(sha256, testWords("third"), token),
        throwAway: () => throwAway(sha256, token),
      };
      for (const [name, call] of Object.entries(calls)) {
        await expect(call(), name).rejects.toMatchObject(refusal);
      }
      expect(await state()).toEqual(before);
    },
  );

  test("gives the limits for each kind", async () => {
    const { token } = owner;
    const sign = { bytes: 131_072, pages: 10, pictures: false };
    expect(await t.query(api.paperUpload.limits, { token })).toEqual({
      ...{ received: sign, agreed: sign },
    });
  });

  test("says what is wrong with a file, and keeps nothing", async () => {
    const long = await upload(testPaper("long", 11));
    const problem = { code: "pages", found: 11, most: 10 };
    expect(long).toEqual({ result: "refused", problems: [problem] });
    const big = await upload(new Uint8Array(UPLOAD_LIMITS.sign.bytes + 1));
    expect(big).toEqual({
      result: "refused",
      problems: [{ code: "size", found: 129, most: 128 }],
    });
    await expectNothingSaved();
  });

  test("names the wrong words, without counting a check", async () => {
    const wrong = { ...words, title: " ", audience: "employee" };
    for (let i = 0; i < 11; i++) {
      expect(await upload(ONE, { words: wrong })).toEqual({
        ...{ result: "badWords", fields: ["title", "audience"] },
      });
    }
    await saved();
  });

  test("refuses a title that another document has", async () => {
    await publish("a".repeat(64), "Made up rules");
    await saved();
    for (const title of ["Made up rules", words.title]) {
      const same = { ...otherWords, title: title.toUpperCase() };
      const taken = { result: "titleTaken", title };
      expect(await upload(TWO, { words: same })).toEqual(taken);
    }
  });

  test("refuses a file that is there already, or was withdrawn", async () => {
    const sha256 = await saved();
    const again = await upload(ONE, { words: otherWords });
    const { title, editionLabel } = words;
    expect(again).toEqual({ result: "sameFile", title, editionLabel });
    await throwAway(sha256);
    const taskId = await publish(sha256, "Made up rules");
    await t.run((ctx) => ctx.db.patch(taskId, { active: false }));
    expect(await upload()).toMatchObject({
      ...{ result: "sameFile", title: "Made up rules" },
    });
    await t.run((ctx) =>
      ctx.db.insert("signWithdrawals", {
        ...{ sha256, at: NOW },
      }),
    );
    expect(await upload()).toEqual({ result: "withdrawn" });
    expect(await drafts()).toEqual([]);
  });

  describe("a file that was cleaned into another one under other rules", () => {
    const EARLIER = "e".repeat(64);
    beforeEach(async () => {
      await saved();
      const [draft] = await drafts();
      if (!draft) throw new Error("No draft");
      await t.run((ctx) => ctx.db.patch(draft._id, { sha256: EARLIER }));
    });

    test("is refused while it is a draft, but can take the place of that one", async () => {
      const { title, editionLabel } = words;
      const again = { result: "sameFile", title, editionLabel };
      expect(await upload(ONE, { words: otherWords })).toEqual(again);
      const sha256 = await saved(ONE, { changes: EARLIER });
      expect(sha256).not.toBe(EARLIER);
      expect(await drafts()).toMatchObject([{ sha256 }]);
    });

    test("is refused once it is published", async () => {
      await publish(EARLIER, "Made up rules");
      expect(await upload(ONE, { words: otherWords })).toMatchObject({
        ...{ result: "sameFile", title: "Made up rules" },
      });
      expect(await drafts()).toHaveLength(1);
      expect(await files()).toHaveLength(1);
      // Another file still gets in.
      await saved(TWO, { words: otherWords });
    });

    test("is refused once it was withdrawn", async () => {
      await publish(EARLIER, "Made up rules");
      const withdrawal = { sha256: EARLIER, at: NOW };
      await t.run((ctx) => ctx.db.insert("signWithdrawals", withdrawal));
      const again = await upload(ONE, { words: otherWords });
      expect(again).toEqual({ result: "withdrawn" });
      expect(await drafts()).toHaveLength(1);
    });
  });

  test("checks at most 5 files in any 60 minutes for the whole site", async () => {
    const limited = { result: "limited" };
    const developer = await signingDeveloper();
    const long = testPaper("long", 11);
    // The two accounts share them. A refused file counts.
    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(NOW + i * MINUTE);
      const { token } = i % 2 ? developer : owner;
      expect((await upload(long, { token })).result).toBe("refused");
    }
    expect(await upload()).toEqual(limited);
    expect(await upload(ONE, { token: developer.token })).toEqual(limited);
    vi.setSystemTime(NOW + 59 * MINUTE);
    expect(await upload()).toEqual(limited);
    // Only the first one is more than an hour ago now.
    vi.setSystemTime(NOW + 60.5 * MINUTE);
    await saved();
    expect(await upload(TWO, { words: otherWords })).toEqual(limited);
  });

  test("gives the last place to only one of two at once", async () => {
    const developer = await signingDeveloper();
    await t.run((ctx) =>
      ctx.db.insert("signUploads", {
        ...{ userId: owner.id, attempt: "attempt-old", state: "canceled" },
        checks: Array.from({ length: 4 }, () => NOW),
      }),
    );
    const start = ({ token }: { token: string }) =>
      t.mutation(internal.paperUpload.start, {
        ...{ token, attempt: "attempt-last", words, isRead: true },
      });
    const both = await Promise.all([start(owner), start(developer)]);
    expect(both.map(({ result }) => result).sort()).toEqual([
      ...["limited", "ready"],
    ]);
  });

  test("counts no file that it refuses without reading it", async () => {
    const big = new Uint8Array(UPLOAD_LIMITS.sign.bytes + 1);
    const text = new TextEncoder().encode("Made up, and no PDF");
    for (let i = 0; i < 3; i++) {
      for (const [file, code] of [
        [big, "size"],
        [text, "notPdf"],
      ] as const) {
        expect(await upload(file)).toMatchObject({
          ...{ result: "refused", problems: [{ code }] },
        });
      }
    }
    await saved();
  });

  test("waits for its turn, without counting a check", async () => {
    const turn = await t.run((ctx) =>
      ctx.db.insert("paperTurns", { turn: 7, takenUntil: NOW + MINUTE }),
    );
    for (let i = 0; i < 6; i++) {
      expect(await upload()).toEqual({ result: "notChecked" });
    }
    await t.run((ctx) => ctx.db.delete(turn));
    await saved();
  });

  test("saves nothing on a site that it doesn't know", async () => {
    vi.stubEnv("CONVEX_CLOUD_URL", "https://made-up.example.com");
    expect(await upload()).toEqual({ result: "notChecked" });
    await expectNothingSaved();
  });
});

describe("while the file is checked", () => {
  test("canceling it saves nothing", async () => {
    fake.meanwhile = () => cancel("attempt-x");
    const answer = await upload(ONE, { attempt: "attempt-x" });
    expect(answer).toEqual({ result: "canceled" });
    await expectNothingSaved();
  });

  test("canceling another one changes nothing", async () => {
    fake.meanwhile = () => cancel("attempt-y");
    await saved(ONE, { attempt: "attempt-x" });
  });

  test("the account can lose its right", async () => {
    fake.meanwhile = async () => vi.stubEnv("ADMIN_OWNER_ID", "made-up");
    await expect(upload()).rejects.toMatchObject(NO_ACCESS);
    await expectNothingSaved();
  });

  test("its turn can end, and then nothing is saved", async () => {
    fake.meanwhile = () =>
      t.run(async (ctx) => {
        const row = await ctx.db.query("paperTurns").first();
        if (row)
          await ctx.db.patch(row._id, { turn: 99, takenUntil: undefined });
      });
    expect(await upload()).toEqual({ result: "notChecked" });
    await expectNothingSaved();
  });

  test("an error tells nothing about the file, and nothing is saved", async () => {
    const logged = vi.spyOn(console, "error").mockReturnValue();
    fake.meanwhile = () => Promise.reject(new Error("made up secret"));
    expect(await upload()).toEqual({ result: "notChecked" });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("secret");
    await expectNothingSaved();
  });

  test("somebody can take the title", async () => {
    fake.meanwhile = () => publish("a".repeat(64), words.title);
    expect((await upload()).result).toBe("titleTaken");
    expect(await drafts()).toEqual([]);
  });
});

test("an upload that was canceled before it began doesn't begin, and a saved one stays", async () => {
  expect(await cancel("attempt-x")).toEqual({ result: "canceled" });
  const answer = await upload(ONE, { attempt: "attempt-x" });
  expect(answer).toEqual({ result: "canceled" });
  const sha256 = await saved(ONE, { attempt: "attempt-y" });
  expect(await cancel("attempt-y")).toEqual({ result: "saved", sha256 });
  expect(await drafts()).toHaveLength(1);
});

describe("a draft", () => {
  test("can get another file, which takes the place of the old one", async () => {
    const old = await saved();
    const sha256 = await saved(TWO, { changes: old });
    const rows = await drafts();
    expect(rows).toMatchObject([{ sha256, pages: 3, words }]);
    expect((await files()).map(({ _id }) => _id)).toEqual([rows[0]?.storageId]);
    expect(await thrownAway()).toMatchObject([
      { actorId: owner.id, after: { sha256: old } },
    ]);
    expect(await upload(ONE, { changes: old })).toEqual({ result: "gone" });
  });

  test("keeps its old file when the new one is refused", async () => {
    const sha256 = await saved();
    const long = testPaper("long", 11);
    const answer = await upload(long, { changes: sha256 });
    expect(answer.result).toBe("refused");
    expect(await drafts()).toMatchObject([{ sha256 }]);
    expect(await files()).toHaveLength(1);
  });

  test("can get the same file again, and other words", async () => {
    const sha256 = await saved();
    vi.setSystemTime(NOW + MINUTE);
    const sent = { changes: sha256, words: otherWords };
    expect(await saved(ONE, sent)).toBe(sha256);
    const developer = await signingDeveloper();
    expect(await changeWords(sha256, words, developer.token)).toEqual({
      ...{ result: "saved", sha256 },
    });
    expect(await drafts()).toMatchObject([
      {
        ...{ sha256, words },
        upload: {
          ...{ by: owner.id, changedBy: developer.id },
          wordsSha256: await wordsSha256(words),
        },
      },
    ]);
    const [draft] = await drafts();
    expect(draft?.loadedAt).toBeGreaterThanOrEqual(NOW + MINUTE);
    expect(await files()).toHaveLength(1);
    expect(await thrownAway()).toEqual([]);
    const wrong = { ...words, act: "maybe" };
    expect(await changeWords(sha256, wrong)).toEqual({
      ...{ result: "badWords", fields: ["act"] },
    });
  });

  test("can be thrown away with its file, and the history says so", async () => {
    const sha256 = await saved();
    expect(await throwAway(sha256)).toEqual({ result: "thrownAway" });
    await expectNothingSaved();
    expect(await thrownAway()).toMatchObject([
      { actorId: owner.id, after: { sha256 } },
    ]);
    expect(await throwAway(sha256)).toEqual({ result: "gone" });
  });

  test("leaves a file that something else uses", async () => {
    const sha256 = await saved();
    const [draft] = await drafts();
    if (!draft) throw new Error("no draft");
    const { _id, _creationTime, ...copy } = draft;
    await t.run((ctx) =>
      ctx.db.insert("signDrafts", { ...copy, sha256: "a".repeat(64) }),
    );
    await throwAway(sha256);
    expect(await files()).toHaveLength(1);
  });

  test("that is published can't be changed or thrown away, and neither can a loaded one", async () => {
    const sha256 = await saved();
    await publish(sha256, "Made up rules");
    expect(await throwAway(sha256)).toEqual({ result: "published" });
    expect(await changeWords(sha256, otherWords)).toEqual({ result: "gone" });
    await t.run(async (ctx) => {
      const draft = await ctx.db.query("signDrafts").first();
      const version = await ctx.db.query("onboardingVersions").first();
      if (!draft || !version) throw new Error("not there");
      await ctx.db.delete(version._id);
      await ctx.db.patch(draft._id, { upload: undefined });
    });
    expect(await throwAway(sha256)).toEqual({ result: "gone" });
    expect(await drafts()).toHaveLength(1);
  });
});

describe("a draft that somebody else changed meanwhile", () => {
  const CHANGED = { result: "changed" };
  const newest = testWords("newest");
  let sha256: string;
  /** Over the words that the page started from. */
  let from: string;
  beforeEach(async () => {
    sha256 = await saved();
    from = await wordsSha256(words);
  });
  const change = () => changeWords(sha256, newest);
  const expectNewest = async () => {
    const rows = await drafts();
    expect(rows).toMatchObject([{ sha256, pages: 2, words: newest }]);
    expect((await files()).map(({ _id }) => _id)).toEqual([rows[0]?.storageId]);
    expect(await thrownAway()).toEqual([]);
  };

  test("keeps its new words, and isn't thrown away", async () => {
    await change();
    const { token } = owner;
    const sent = { changes: sha256, words: otherWords, wordsSha256: from };
    expect(await changeWords(sha256, otherWords, token, from)).toEqual(CHANGED);
    expect(await upload(TWO, sent)).toEqual(CHANGED);
    // It wasn't checked: only the first upload counts for the hour.
    const uploads = await t.run((ctx) => ctx.db.query("signUploads").collect());
    expect(uploads.flatMap(({ checks }) => checks)).toHaveLength(1);
    expect(await throwAway(sha256, token, from)).toEqual(CHANGED);
    await expectNewest();
  });

  test.each([
    ["another file", TWO],
    ["the same file", ONE],
  ])("keeps them when that was while %s is checked", async (_what, file) => {
    fake.meanwhile = change;
    const sent = { changes: sha256, words: otherWords, wordsSha256: from };
    expect(await upload(file, sent)).toEqual(CHANGED);
    await expectNewest();
    expect((await turns()).every((one) => !one.takenUntil)).toBe(true);
  });

  test("can be changed and thrown away from its newest words", async () => {
    await change();
    const { token } = owner;
    const now = await wordsSha256(newest);
    const again = await changeWords(sha256, words, token, now);
    expect(again).toEqual({ result: "saved", sha256 });
    const sent = { changes: sha256, words: otherWords, wordsSha256: from };
    const other = await saved(TWO, sent);
    const last = await wordsSha256(otherWords);
    expect(await throwAway(other, token, last)).toEqual({
      result: "thrownAway",
    });
    expect(await drafts()).toEqual([]);
  });
});

test("the cleaning only runs for its own turn", async () => {
  const answer = await t.action(internal.paperCleaning.clean, {
    ...{ token: owner.token, attempt: "attempt-x", file: ONE.buffer, words },
    turn: 7,
  });
  expect(answer).toEqual({ result: "notChecked" });
  await expectNothingSaved();
});

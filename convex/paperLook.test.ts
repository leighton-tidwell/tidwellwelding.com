// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UPLOAD_LIMITS } from "../src/lib/signed-pdf/limits";
import {
  bandText,
  drawnCode,
  drawnText,
  readPdf,
  readRows,
} from "../src/lib/signed-pdf/read-back";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { wordsSha256 } from "./lib/paperWords";
import type { Permission } from "./lib/permissions";
import { LIVE_URL, type SignPaper } from "./lib/signPapers";
// Loaded here because its first load never ends once the clock below is fake.
import "./paperSample";
import { NO_PAPER, NO_SAMPLE, WRONG_FILE } from "./lib/paperAnswers";
import { person, saveDocument, setup, type T } from "./testing.setup";
import { BIGGEST, drawnPaper, testPaper, testWords } from "./testPaper.setup";

/** What the tests change in the mocks below. */
const fake = vi.hoisted(() => ({
  test: [] as SignPaper[],
  /** Runs while the sample is made, between the two checks. */
  meanwhile: undefined as (() => Promise<unknown>) | undefined,
  /** Added to the sample's end. */
  extra: 0,
}));
vi.mock("./lib/signPapers", async (original) => ({
  ...(await original<typeof import("./lib/signPapers")>()),
  get TEST_PAPERS() {
    return fake.test;
  },
}));
vi.mock("../src/lib/signed-pdf/sample-band", async (original) => {
  const real =
    await original<typeof import("../src/lib/signed-pdf/sample-band")>();
  const addSampleBand: typeof real.addSampleBand = async (...args) => {
    const made = await real.addSampleBand(...args);
    await fake.meanwhile?.();
    if (!fake.extra) return made;
    const longer = new Uint8Array(made.byteLength + fake.extra);
    longer.set(made);
    return longer;
  };
  return { ...real, addSampleBand };
});

const MINUTE = 60_000;
const NOW = Date.UTC(2027, 0, 11, 15);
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

let t: T;
let owner: { id: Id<"adminUsers">; token: string };
let dev: typeof owner;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  // The limiter picks a random moment in the past for its first window. This
  // makes it start now, so that it can't end during a test.
  vi.spyOn(Math, "random").mockReturnValue(0);
  Object.assign(fake, { meanwhile: undefined, extra: 0 });
  fake.test = [await listed(one, ONE, 2, "b"), await listed(two, TWO, 3, "c")];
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

async function load(file: Uint8Array<ArrayBuffer>, sha256: string) {
  const answer = await t.mutation(internal.paperLoading.loadPaper, {
    ...{ file: file.buffer, sha256, typedName: "Wanda Example" },
    ...{ words: testWords(sha256), yesOn: "2027-01-10" },
  });
  expect(answer).toBe("accepted");
}
const loaded = (token = dev.token) => t.query(api.paperLook.loaded, { token });
const check = (token = dev.token, sha256 = ONE) =>
  t.action(api.paperLook.check, { token, sha256 });
const looks = () => t.run((ctx) => ctx.db.query("signLooks").collect());
const patchDraft = (fields: Partial<Doc<"signDrafts">>) =>
  t.run(async (ctx) => {
    const draft = await ctx.db.query("signDrafts").first();
    if (!draft) throw new Error("no draft");
    await ctx.db.patch(draft._id, fields);
  });
/** As publishing does it. */
const publish = (sha256 = ONE, bytes = one.byteLength) =>
  t.run(async (ctx) => {
    const file = { key: "made-up", sha256, bytes };
    await saveDocument(ctx, owner.id, {
      ...{ title: "Example paper", kind: "sign" },
      files: { bucket: "signing", file },
    });
  });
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
const withdraw = () =>
  t.mutation(internal.paperWithdrawing.withdrawPaper, {
    ...{ sha256: ONE, typedName: "Wanda Example" },
  });
/** Refused, and nobody has seen a file. */
async function expectNone(data: string, token = dev.token, sha256 = ONE) {
  const before = (await looks()).length;
  await expect(check(token, sha256)).rejects.toMatchObject({ data });
  expect(await looks()).toHaveLength(before);
}

describe("who can look at a loaded paper", () => {
  test.each(["owner", "developer"] as const)(
    "the %s who runs signing can, and not once they don't any more",
    async (role) => {
      const { token } = { owner, developer: dev }[role];
      expect(await loaded(token)).toHaveLength(1);
      expect(await check(token)).toMatchObject({ sha256: ONE });
      vi.stubEnv("ADMIN_OWNER_ID", "made-up");
      expect(await loaded(token)).toEqual([]);
      await expectNone(NO_PAPER, token);
    },
  );

  test("HR sees no draft, as if there was none, but can look at a published one", async () => {
    const { token } = await person(t, "hr");
    expect(await loaded(token)).toEqual([]);
    for (const sha256 of [ONE, TWO, "made up"]) {
      await expectNone(NO_PAPER, token, sha256);
    }
    await publish();
    expect(await loaded(token)).toEqual([]);
    expect(await check(token)).toMatchObject({ sha256: ONE });
  });

  test.each(["employee", "manager"] as const)(
    "a person who is %s can't, until they get the permission, and only as long as they have it",
    async (role) => {
      const { id, token } = await person(t, role);
      await setPermission(id, "signedpapers.read", "grant");
      await publish();
      const refused = async () => {
        await expect(loaded(token)).rejects.toMatchObject({ data: NO_ACCESS });
        // The same for a paper that isn't there.
        for (const sha256 of [ONE, TWO, "made up"]) {
          await expectNone(NO_ACCESS, token, sha256);
        }
      };
      await refused();
      await setPermission(id, "onboarding.manage", "grant", NOW + MINUTE);
      // Then they are like HR: the published one, and no draft.
      expect(await check(token)).toMatchObject({ sha256: ONE });
      await expectNone(NO_PAPER, token, TWO);
      vi.setSystemTime(NOW + MINUTE);
      await refused();
    },
  );

  test("HR can't once it is denied to them, and nobody can without a session", async () => {
    await publish();
    // Nor can the developer who runs signing.
    for (const { id, token } of [await person(t, "hr"), dev]) {
      await setPermission(id, "onboarding.manage", "deny");
      await expect(loaded(token)).rejects.toMatchObject({ data: NO_ACCESS });
      await expectNone(NO_ACCESS, token);
    }
    await expect(loaded("made up")).rejects.toThrow();
    await expect(check("made up")).rejects.toThrow();
    expect(await looks()).toEqual([]);
  });
});

describe("what a look gives", () => {
  test("the list says what each paper is, the one loaded last first", async () => {
    await load(two, TWO);
    const about = async (sha256: string, pages: number) => ({
      ...{ sha256, pages, words: testWords(sha256) },
      wordsSha256: await wordsSha256(testWords(sha256)),
      loadedAt: expect.any(Number),
    });
    expect(await loaded()).toEqual([await about(TWO, 3), await about(ONE, 2)]);
  });

  test("the exact file and its sample, with one row that holds the SHA-256 of both", async () => {
    const answer = await check();
    const [entry] = await loaded();
    const { file, sample, sampleSha256, ...about } = answer;
    expect(about).toEqual(entry);
    expect(new Uint8Array(file)).toEqual(one);
    expect(sampleSha256).toBe(await sha256Hex(sample));
    const [row, ...more] = await looks();
    if (!row) throw new Error("no row");
    const { _id, _creationTime, sessionId, ...fields } = row;
    expect(more).toEqual([]);
    expect(fields).toEqual({
      ...{ userId: dev.id, sha256: ONE, sampleSha256 },
      ...{ wordsSha256: about.wordsSha256, lookedAt: expect.any(Number) },
    });
    const session = await t.run((ctx) => ctx.db.get(sessionId));
    expect(session?.userId).toBe(dev.id);
    // It is no step in signing.
    const opens = await t.run((ctx) => ctx.db.query("signOpens").collect());
    expect(opens).toEqual([]);
  });

  test("the sample is the paper with a signer's pages, and every page says it is a sample", async () => {
    const { file, sample } = await check();
    const bytes = new Uint8Array(sample);
    const pages = (await readPdf(bytes)).getPages();
    // The paper's own pages are in it, each taller by the band.
    const own = (await readPdf(new Uint8Array(file))).getPages();
    expect(own).toHaveLength(2);
    expect(pages.length).toBeGreaterThan(own.length);
    for (const page of pages) {
      expect(page.getSize()).toEqual({ width: 612, height: 792 + 28.5 });
      expect(bandText(page)).toEqual(["SAMPLE. Nobody signed this."]);
    }
    // This paper draws nothing, so its pages have only the band.
    for (const page of pages.slice(0, own.length)) {
      expect(drawnCode(page)).toHaveLength(1);
    }
    for (const page of pages.slice(own.length)) {
      const text = drawnText(page).map((piece) => piece.text);
      expect(text.join("\n")).toContain("SAMPLE-nobody-signed-this");
    }
    const rows = (await readRows(bytes, 2)).map((row) => row.join(" "));
    const all = rows.join("\n");
    const { title, statement } = testWords(ONE);
    for (const words of [title, ...statement.split("\n"), ONE]) {
      expect(all).toContain(words);
    }
    expect(all.match(/SAMPLE\. Nobody signed this\./g)?.length).toBe(3);
    // Not the person who looks, and not whoever loaded it.
    expect(all).not.toMatch(/@|Wanda/);
  });

  test("the same paper gives the same sample every time, whoever looks and whenever", async () => {
    const first = await check();
    vi.setSystemTime(NOW + 40 * 24 * 60 * MINUTE);
    // Their session has ended by then.
    const { token = "" } = await t.mutation(api.auth.login, {
      ...{ email: "owner@example.com", password: "a-long-enough-password" },
    });
    const second = await check(token);
    expect(second.sampleSha256).toBe(first.sampleSha256);
    await load(two, TWO);
    expect((await check(token, TWO)).sampleSha256).not.toBe(first.sampleSha256);
  });

  test("no answer has a link or says where a file is stored", async () => {
    const stored = await t.run((ctx) => ctx.db.query("signDrafts").collect());
    const { file, sample, ...said } = await check();
    const text = JSON.stringify([said, await loaded()]);
    for (const { _id, storageId } of stored) {
      expect(text).not.toContain(storageId);
      expect(text).not.toContain(_id);
    }
    expect(text).not.toMatch(/https?:/);
  });

  test("a paper of 4 MiB can be looked at", async () => {
    const file = testPaper(BIGGEST, 1);
    expect(file.byteLength).toBe(4 * 1024 * 1024);
    const sha256 = await sha256Hex(file.buffer);
    fake.test.push(await listed(file, sha256, 1, "d"));
    await load(file, sha256);
    const answer = await check(dev.token, sha256);
    expect(answer.file.byteLength).toBe(file.byteLength);
    expect(answer.sampleSha256).toBe(await sha256Hex(answer.sample));
  });

  test("files too big to send together are refused, without a row", async () => {
    fake.extra = 15 * 1024 * 1024;
    await expectNone(
      "The sample is too big to show here. Tell whoever looks after the site.",
    );
  });
});

test("a paper that can't have the sample's band says so, without a row", async () => {
  // Its page mixes its colors in another way than the plain ones.
  const file = testPaper("colors", 1, "/Group<</CS/Made>>");
  const sha256 = await sha256Hex(file.buffer);
  fake.test.push(await listed(file, sha256, 1, "d"));
  await load(file, sha256);
  await expectNone(NO_SAMPLE, dev.token, sha256);
});

test("a paper with more than 32 drawings says so too, without a row", async () => {
  const file = await drawnPaper(33);
  const sha256 = await sha256Hex(file.buffer);
  fake.test.push(await listed(file, sha256, 33, "d"));
  await load(file, sha256);
  await expectNone(NO_SAMPLE, dev.token, sha256);
  // The turn is free again.
  expect(await check()).toMatchObject({ sha256: ONE });
});

describe("which papers can be looked at", () => {
  const gone = async () => {
    expect(await loaded()).toEqual([]);
    await expectNone(NO_PAPER);
  };

  test("one that isn't loaded can't, on the list or not", async () => {
    for (const sha256 of [TWO, "e".repeat(64), "made up", ""]) {
      await expectNone(NO_PAPER, dev.token, sha256);
    }
  });

  test("one that was withdrawn can't", async () => {
    await withdraw();
    const kept = await t.run((ctx) =>
      ctx.db.query("signWithdrawals").collect(),
    );
    expect(kept).toHaveLength(1);
    await gone();
  });

  test.each<[string, () => unknown]>([
    ["is no longer on the list", () => fake.test.shift()],
    [
      "is on the other site's list",
      () => vi.stubEnv("CONVEX_CLOUD_URL", LIVE_URL),
    ],
    ["has no words", () => patchDraft({ words: undefined })],
    ["has other words", () => patchDraft({ words: testWords(TWO) })],
    ["has another number of pages", () => patchDraft({ pages: 3 })],
    ["has another size", () => patchDraft({ bytes: 1 })],
  ])("one that %s can't", async (_, change) => {
    await change();
    await gone();
  });

  test.each<[string, Partial<Doc<"signDrafts">>]>([
    ["other words", { words: testWords(TWO) }],
    ["too many pages", { pages: UPLOAD_LIMITS.sign.pages + 1 }],
    ["too many bytes", { bytes: UPLOAD_LIMITS.sign.bytes + 1 }],
  ])("one that was uploaded can, but not with %s", async (_, fields) => {
    fake.test = [];
    vi.stubEnv("CONVEX_CLOUD_URL", LIVE_URL);
    const upload = {
      ...{ kind: "sign" as const, rulesVersion: 1, by: owner.id },
      ...{ rawSha256: TWO, wordsSha256: await wordsSha256(testWords(ONE)) },
    };
    await patchDraft({ upload });
    expect(await check()).toMatchObject({ sha256: ONE });
    await patchDraft(fields);
    await gone();
  });

  test("one that was published before there were uploads still can, with nothing but its words", async () => {
    await publish();
    fake.test = [];
    await patchDraft({ yesOn: undefined, ownerId: undefined });
    vi.stubEnv("CONVEX_CLOUD_URL", LIVE_URL);
    expect(await check()).toMatchObject({ sha256: ONE });
  });

  test.each<[string, (id: Id<"_storage">) => Promise<unknown>]>([
    ["is gone", (id) => t.run((ctx) => ctx.storage.delete(id))],
    ["has another size", () => pointAt(new Uint8Array([...one, 32]))],
    [
      "has the right size and other bytes",
      () => pointAt(one.map((byte, i) => (i === 20 ? byte ^ 1 : byte))),
    ],
  ])(
    "one whose stored file %s can't, and it says who to tell",
    async (_, change) => {
      const [draft] = await t.run((ctx) =>
        ctx.db.query("signDrafts").collect(),
      );
      if (!draft) throw new Error("no draft");
      await change(draft.storageId);
      await expectNone(WRONG_FILE);
    },
  );
  async function pointAt(bytes: Uint8Array<ArrayBuffer>) {
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob([bytes])),
    );
    await patchDraft({ storageId });
  }
});

test.each<[string, string | undefined, () => Promise<unknown>]>([
  [
    "the permission is denied",
    NO_ACCESS,
    () => setPermission(dev.id, "onboarding.manage", "deny"),
  ],
  [
    "the session ends",
    undefined,
    () => t.mutation(api.auth.logout, { token: dev.token }),
  ],
  [
    "the account is turned off",
    undefined,
    () => t.run((ctx) => ctx.db.patch(dev.id, { status: "deactivated" })),
  ],
  ["the paper is withdrawn", NO_PAPER, withdraw],
  [
    "the words change, on the list too",
    NO_PAPER,
    async () => {
      const [entry] = fake.test;
      if (!entry) throw new Error("no entry");
      // Not the other paper's: a list with the same words twice gives nothing.
      const words = testWords("f".repeat(64));
      fake.test[0] = { ...entry, words: await wordsSha256(words) };
      await patchDraft({ words });
    },
  ],
])(
  "gives nothing and saves no look when %s while the sample is made",
  async (_, data, change) => {
    fake.meanwhile = change;
    const answer = check();
    await (data
      ? expect(answer).rejects.toMatchObject({ data })
      : expect(answer).rejects.toThrow());
    expect(await looks()).toEqual([]);
  },
);

describe("how often", () => {
  const TOO_OFTEN = "You have opened documents too many times. Try again";
  /** Uses up the looks without making 30 samples. */
  const find = async (token = dev.token, sha256 = ONE) => {
    const asked = { token, sha256 };
    const { turn } = await t.mutation(internal.paperLook.find, asked);
    await t.mutation(internal.paperTurn.end, { turn });
  };
  // A second over, because the test backend's clock runs a little ahead.
  const windowAt = (i: number) => NOW + i * (15 * MINUTE + 1000);
  const again = async () => {
    const session = await t.mutation(api.auth.login, {
      email: "developer@example.com",
      password: "a-long-enough-password",
    });
    if (!session.ok || !session.token) throw new Error("not signed in");
    return session.token;
  };

  test("30 times in 15 minutes for each person, over all papers and sessions, and refusals don't count", async () => {
    await load(two, TWO);
    for (let i = 0; i < 5; i++) await expectNone(NO_PAPER, dev.token, "none");
    const other = await again();
    for (let i = 0; i < 15; i++) {
      await find();
      await find(other, TWO);
    }
    await expectNone(`${TOO_OFTEN} in 15 minutes.`);
    await expectNone(`${TOO_OFTEN} in 15 minutes.`, other, TWO);
    // Somebody else still can, and the list says nothing of it.
    const { token } = owner;
    expect(await check(token)).toMatchObject({ sha256: ONE });
    expect(await loaded()).toHaveLength(2);
    vi.setSystemTime(windowAt(1));
    expect(await check()).toMatchObject({ sha256: ONE });
  });

  test("100 times in 24 hours", async () => {
    for (let i = 0; i < 100; i++) {
      vi.setSystemTime(windowAt(Math.floor(i / 30)));
      await find();
      // Refused by the shorter limit: not one of the 100.
      if (i % 30 === 29) await expectNone(`${TOO_OFTEN} in 15 minutes.`);
    }
    vi.setSystemTime(windowAt(4));
    await expectNone(`${TOO_OFTEN} later.`);
    vi.setSystemTime(NOW + 24 * 60 * MINUTE + 1000);
    expect(await check(await again())).toMatchObject({ sha256: ONE });
  });
});

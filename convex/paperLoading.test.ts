import type { WithoutSystemFields } from "convex/server";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { whyNotPrintable } from "../src/lib/signed-pdf/signature-page";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { wordsSha256 } from "./lib/paperWords";
import { LIVE_URL, MAX_PAPER_BYTES, type SignPaper } from "./lib/signPapers";
import * as paperLoading from "./paperLoading";
import { argsOf, saveDocument, setup, type T } from "./testing.setup";
import { testPaper, testWords } from "./testPaper.setup";

/** The lists the job sees. */
const lists = vi.hoisted(() => ({
  real: [] as SignPaper[],
  test: [] as SignPaper[],
}));
vi.mock("./lib/signPapers", async (original) => ({
  ...(await original<typeof import("./lib/signPapers")>()),
  get REAL_PAPERS() {
    return lists.real;
  },
  get TEST_PAPERS() {
    return lists.test;
  },
}));
// Still the real check, but its calls can be read.
vi.mock("../src/lib/signed-pdf/signature-page", { spy: true });

const LOCAL = "http://127.0.0.1:3210";
const NOW = Date.UTC(2027, 0, 11, 15);
const one = testPaper("one", 2);
const two = testPaper("two", 3);

type Bytes = Uint8Array<ArrayBuffer>;
/** The words of the paper with this SHA-256. */
const wordsOf = (sha256: string) => testWords(sha256);
/** A made-up entry for a file. `original` is one digit, 64 times. */
const entry = async (
  file: Bytes,
  original: string,
  pages: number,
): Promise<SignPaper> => ({
  original: original.repeat(64),
  cleaned: await sha256Hex(file.buffer),
  bytes: file.byteLength,
  pages,
  words: await wordsSha256(wordsOf(await sha256Hex(file.buffer))),
});

let t: T;
let ownerId: Id<"adminUsers">;
/** Adds an active account. Nobody signs in here. */
const account = (role: "owner" | "developer", email = `${role}@example.com`) =>
  t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      email,
      role,
      createdAt: NOW,
      status: "active",
    }),
  );
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level);
  }
  lists.real = [];
  lists.test = [await entry(one, "a", 2), await entry(two, "b", 3)];
  t = setup();
  ownerId = await account("owner");
  vi.stubEnv("ADMIN_OWNER_ID", ownerId);
  vi.stubEnv("CONVEX_CLOUD_URL", LOCAL);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  // No run in this file writes a log line.
  for (const level of ["log", "info", "warn", "error"] as const) {
    expect(console[level]).not.toHaveBeenCalled();
  }
  vi.restoreAllMocks();
});

type Change = Partial<{
  sha256: string;
  typedName: string;
  words: Record<keyof ReturnType<typeof testWords>, string> | undefined;
  yesOn: string | undefined;
  storeLostFileAgain: boolean;
}>;
/** Runs the job a minute after the last thing that happened. */
const load = async (file: Bytes, change: Change = {}) => {
  vi.setSystemTime(Date.now() + 60_000);
  const sha256 = await sha256Hex(file.buffer);
  return await t.mutation(internal.paperLoading.loadPaper, {
    file: file.buffer,
    sha256,
    typedName: "Wanda Example",
    words: wordsOf(change.sha256 ?? sha256),
    yesOn: "2027-01-10",
    ...change,
  });
};

const kept = () =>
  t.run(async (ctx) => ({
    files: (await ctx.db.system.query("_storage").collect()).map((f) => f._id),
    drafts: await ctx.db.query("signDrafts").collect(),
  }));
const records = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("signLoads").collect()).map(
      ({ _id, _creationTime, ...row }) => row,
    ),
  );
type Try = WithoutSystemFields<Doc<"signLoads">>;

/** A refused try: the answer is one word, nothing is stored or changed, and one
 * record says why. */
async function refuses(
  reason: Try["reason"],
  file: Bytes = one,
  change: Change = {},
  /** What the record leaves out, because it was bad. */
  leftOut: "typedName" | "sha256" | undefined = undefined,
) {
  const [before, tries] = [await kept(), await records()];
  expect(await load(file, change)).toBe("refused");
  expect(await kept()).toEqual(before);
  const record: Try = {
    ...{ at: Date.now(), by: "command line", result: "refused", reason },
    typedName: change.typedName ?? "Wanda Example",
    sha256: change.sha256 ?? (await sha256Hex(file.buffer)),
  };
  if (leftOut) delete record[leftOut];
  expect(await records()).toEqual([...tries, record]);
}

/** An accepted try, with its reason in the last record. */
async function accepts(
  reason: Try["reason"],
  file: Bytes = one,
  change: Change = {},
) {
  const tries = (await records()).length;
  expect(await load(file, change)).toBe("accepted");
  const after = await records();
  expect(after).toHaveLength(tries + 1);
  expect(after.at(-1)).toEqual({
    ...{ at: Date.now(), by: "command line", result: "accepted", reason },
    typedName: change.typedName ?? "Wanda Example",
    sha256: await sha256Hex(file.buffer),
  });
}

const draftOf = async (file: Bytes) => {
  const sha256 = await sha256Hex(file.buffer);
  const { drafts } = await kept();
  const [draft, ...more] = drafts.filter((row) => row.sha256 === sha256);
  if (!draft || more.length) throw new Error("not one draft");
  return draft;
};
const bytesAt = async (id: Id<"_storage">) => {
  const file = await t.run(async (ctx) =>
    (await ctx.storage.get(id))?.arrayBuffer(),
  );
  return file && new Uint8Array(file);
};
const change = (id: Id<"signDrafts">, fields: Partial<Doc<"signDrafts">>) =>
  t.run((ctx) => ctx.db.patch(id, fields));
const lose = (id: Id<"_storage">) => t.run((ctx) => ctx.storage.delete(id));

type Call = (op: string, args: string) => Promise<string>;
type Backend = { asyncSyscall: Call };
/** Stands between the job and the test backend from now on. */
function between(answer: (op: string, args: string) => string | undefined) {
  const { Convex } = globalThis as unknown as { Convex: Backend };
  const real = Object.getOwnPropertyDescriptor(Convex, "asyncSyscall")?.get;
  if (!real) throw new Error("the test backend works differently now");
  // The type has no word for a getter that gives a function.
  const getter = vi.spyOn(
    Convex as { asyncSyscall: unknown },
    "asyncSyscall",
    "get",
  );
  return getter.mockImplementation(() => {
    const call: Call = real.call(Convex);
    const stand: Call = async (op, args) =>
      answer(op, args) ?? (await call(op, args));
    return stand;
  });
}
const fails = () => {
  throw new Error("made to fail");
};
/** What the job gets when it reads a file from storage. */
const reading = (answer: () => Bytes | null) =>
  between((op) => {
    if (op !== "1.0/storageGet") return;
    const bytes = answer();
    const blob = bytes && btoa(String.fromCharCode(...bytes));
    return JSON.stringify(bytes && { blob, contentType: null });
  });
/** The last thing the job does is add its record. */
const failAtTheEnd = () =>
  between((op, args) =>
    op === "1.0/insert" && args.includes('"signLoads"') ? fails() : undefined,
  );

describe("a paper that may be loaded", () => {
  test("is stored once, with one draft that names the file", async () => {
    await accepts("stored");
    const draft = await draftOf(one);
    expect(draft).toMatchObject({
      sha256: await sha256Hex(one.buffer),
      bytes: one.byteLength,
      pages: 2,
      ownerId,
      loadedAt: Date.now(),
      words: wordsOf(await sha256Hex(one.buffer)),
      yesOn: "2027-01-10",
    });
    expect((await kept()).files).toEqual([draft.storageId]);
    expect(await bytesAt(draft.storageId)).toEqual(one);
  });

  test("a second run stores nothing and leaves the draft as it is", async () => {
    await accepts("stored");
    const before = await kept();
    await accepts("already there");
    // The switch is only for a file that is gone.
    await accepts("already there", one, { storeLostFileAgain: true });
    expect(await kept()).toEqual(before);
  });

  test("not again once it is published, also when its file is gone, and another one still can be", async () => {
    await accepts("stored");
    const { storageId, sha256, bytes } = await draftOf(one);
    await t.run((ctx) =>
      saveDocument(ctx, ownerId, {
        ...{ title: "Example paper", kind: "sign", audience: "contractor" },
        files: { bucket: "signing", file: { key: storageId, sha256, bytes } },
      }),
    );
    await refuses("published", one);
    await lose(storageId);
    await refuses("published", one, { storeLostFileAgain: true });
    await accepts("stored", two);
  });

  test("two papers are two files and two drafts", async () => {
    await accepts("stored", one);
    await accepts("stored", two);
    const drafts = [await draftOf(one), await draftOf(two)];
    expect((await kept()).files).toEqual(drafts.map((d) => d.storageId));
    expect(await bytesAt(drafts[1]?.storageId as Id<"_storage">)).toEqual(two);
  });

  test("may be 4 MiB, and not one byte more", async () => {
    const short = testPaper("", 1).byteLength;
    let name = "x".repeat(MAX_PAPER_BYTES - short);
    // The longer name also makes a number in the file longer.
    name = name.slice(testPaper(name, 1).byteLength - MAX_PAPER_BYTES);
    const biggest = testPaper(name, 1);
    expect(biggest.byteLength).toBe(4_194_304);
    const tooBig = testPaper(`${name}x`, 1);
    lists.test = [await entry(biggest, "a", 1)];
    const sha256 = lists.test[0]?.cleaned;
    await refuses("wrong size", tooBig, { sha256 });
    await refuses("not on the list", tooBig);
    await accepts("stored", biggest);
    lists.test = [await entry(tooBig, "a", 1)];
    await refuses("bad list", tooBig);
  });
});

describe("the wrong file", () => {
  test("one other byte, another paper's file or a SHA-256 of another entry", async () => {
    const changed = one.slice();
    changed[20] = (changed[20] ?? 0) ^ 1;
    const sha256 = await sha256Hex(one.buffer);
    await refuses("not on the list", changed);
    await refuses("wrong file", changed, { sha256 });
    await refuses("wrong size", two, { sha256 });
    await refuses("wrong size", one, { sha256: await sha256Hex(two.buffer) });
    await refuses("wrong size", new Uint8Array(), { sha256 });
    // The same once the right one is loaded.
    await accepts("stored");
    await refuses("wrong file", changed, { sha256 });
    await refuses("wrong size", two, { sha256 });
  });

  test("the original instead of the cleaned file", async () => {
    const original = testPaper("one, original", 2);
    const sha256 = await sha256Hex(original.buffer);
    lists.test = [{ ...(await entry(one, "a", 2)), original: sha256 }];
    await refuses("not on the list", original);
    await refuses("not on the list", one, { sha256 });
  });

  test.each([
    ["empty", ""],
    ["short", "a".repeat(63)],
    ["in capitals", "A".repeat(64)],
    ["with a line break", `${"a".repeat(64)}\n`],
  ])("a SHA-256 that is %s isn't kept", async (_, sha256) => {
    await refuses("bad SHA-256", one, { sha256 }, "sha256");
  });

  test("the PDF reader only gets a file from the list", async () => {
    const read = vi.spyOn(PDFDocument, "load");
    const sha256 = await sha256Hex(one.buffer);
    await refuses("not on the list", testPaper("unknown", 1));
    await refuses("wrong size", two, { sha256 });
    expect(read).not.toHaveBeenCalled();
    await accepts("stored");
    expect(read).toHaveBeenCalledOnce();
  });

  test("another number of pages than the list says", async () => {
    lists.test = [await entry(one, "a", 3)];
    await refuses("wrong pages");
  });

  test("a file on the list that the PDF reader can't read", async () => {
    const text = new TextEncoder();
    const noPdf = text.encode("Not a PDF");
    // An object that is cut off: the reader would log it and go on.
    const broken = text.encode(
      new TextDecoder().decode(one).replace("<</Type/Page/", "<</Type/Page("),
    );
    lists.test = [await entry(noPdf, "a", 1), await entry(broken, "b", 2)];
    await refuses("not readable", noPdf);
    await refuses("not readable", broken);
  });

  test("a list with a mistake loads nothing, whichever list it is in", async () => {
    const paper = await entry(two, "a", 3);
    lists.real = [paper];
    await refuses("bad list");
    lists.real = [{ ...paper, original: "short" }];
    await refuses("bad list");
  });
});

describe("the words and the day of the yes", () => {
  const right = async () => wordsOf(await sha256Hex(one.buffer));

  test("no words, or words that can't be printed: refused, and not kept", async () => {
    await refuses("bad words", one, { words: undefined });
    for (const wrong of [{ title: "" }, { act: "seen" }, { audience: "both" }])
      await refuses("bad words", one, {
        words: { ...(await right()), ...wrong },
      });
    await accepts("stored");
  });

  test("each of the six words counts", async () => {
    for (const wrong of [
      { title: "Another paper" },
      { editionLabel: "1.1" },
      { editionDate: "2027-01-03" },
      { act: "agreed" },
      { statement: "I received this test paper. It isn't a real one." },
    ]) {
      const words = { ...(await right()), ...wrong };
      await refuses("other words", one, { words });
    }
    // Those of another paper on the list.
    const words = wordsOf(await sha256Hex(two.buffer));
    await refuses("other words", one, { words });
  });

  test("a long text isn't handed to the print check", async () => {
    const words = {
      ...(await right()),
      statement: "\u{16D67}".repeat(100_000),
    };
    await refuses("bad words", one, { words });
    expect(whyNotPrintable).not.toHaveBeenCalledWith(words.statement);
  });

  test.each([
    undefined,
    "",
    "yes",
    "2027-1-9",
    "2027-02-30",
    "2027-01-10\n",
    "1899-12-31",
    "2027-01-12",
  ])("a day that is none, or still to come, is refused: %j", async (yesOn) => {
    await refuses("bad day", one, { yesOn });
  });

  test("today is a day it can be", async () => {
    await accepts("stored", one, { yesOn: "2027-01-11" });
    expect(await draftOf(one)).toMatchObject({ yesOn: "2027-01-11" });
  });

  test("today is the day in Granbury, not the next one in UTC", async () => {
    vi.setSystemTime(Date.UTC(2027, 0, 12, 3));
    await refuses("bad day", one, { yesOn: "2027-01-12" });
    await accepts("stored", one, { yesOn: "2027-01-11" });
  });

  test("a draft with another day or other words stays as it is", async () => {
    await accepts("stored");
    await refuses("other draft", one, { yesOn: "2027-01-09" });
    const { _id, words } = await draftOf(one);
    if (!words) throw new Error("no words");
    for (const fields of [
      { words: { ...words, title: "Another paper" } },
      { words: undefined },
      { words, yesOn: undefined },
    ]) {
      await change(_id, fields);
      await refuses("other draft");
      await refuses("other draft", one, { storeLostFileAgain: true });
    }
    await change(_id, { words, yesOn: "2027-01-10" });
    await accepts("already there");
  });
});

describe("the site", () => {
  test("the live one takes only the real papers, a local one only test papers", async () => {
    lists.real = [await entry(two, "b", 3)];
    lists.test = [await entry(one, "a", 2)];
    await refuses("not on the list", two);
    vi.stubEnv("CONVEX_CLOUD_URL", LIVE_URL);
    await refuses("not on the list", one);
    await accepts("stored", two);
    vi.stubEnv("CONVEX_CLOUD_URL", "http://localhost:3999");
    await accepts("stored", one);
  });

  test.each([
    undefined,
    "",
    "https://example-name-123.convex.cloud",
    `${LIVE_URL}/`,
    `${LIVE_URL}.example.com`,
    LIVE_URL.replace("https", "http"),
    LIVE_URL.toUpperCase(),
    `${LOCAL}/`,
    `${LOCAL}.example.com`,
    `${LOCAL}\n`,
    "http://localhost",
    "https://localhost:3210",
    "http://localhost.example.com:3210",
    "http://127.0.0.2:3210",
  ])("any other address takes none: %j", async (url) => {
    lists.real = [await entry(two, "b", 3)];
    lists.test = [await entry(one, "a", 2)];
    vi.stubEnv("CONVEX_CLOUD_URL", url);
    await refuses("unknown site", one);
    await refuses("unknown site", two);
  });
});

describe("the designated owner", () => {
  test.each<[string, () => Promise<string | undefined>]>([
    ["isn't set", async () => undefined],
    ["is empty", async () => ""],
    ["is no ID", async () => "owner"],
    ["is a developer's", () => account("developer")],
    [
      "is of a deleted account",
      async () => {
        await t.run((ctx) => ctx.db.delete(ownerId));
        return ownerId;
      },
    ],
    [
      "is of an owner who isn't active",
      async () => {
        const status = "deactivated";
        await t.run((ctx) => ctx.db.patch(ownerId, { status }));
        return ownerId;
      },
    ],
  ])("nothing is loaded when ADMIN_OWNER_ID %s", async (_, value) => {
    vi.stubEnv("ADMIN_OWNER_ID", await value());
    await refuses("no owner");
  });

  test("another one than the draft's: the draft stays as it is", async () => {
    await accepts("stored");
    const other = await account("owner", "second@example.com");
    vi.stubEnv("ADMIN_OWNER_ID", other);
    await refuses("other draft");
    await refuses("other draft", one, { storeLostFileAgain: true });
  });
});

describe("the typed name", () => {
  test("one that is too long isn't kept, and the print check never gets it", async () => {
    const long = "Z".repeat(101);
    await refuses("bad name", one, { typedName: long }, "typedName");
    const huge = "\u{16D67}".repeat(100_000);
    await refuses("bad name", one, { typedName: huge }, "typedName");
    expect(whyNotPrintable).not.toHaveBeenCalled();
    await accepts("stored", one, { typedName: long.slice(1) });
    expect(whyNotPrintable).toHaveBeenCalledWith(long.slice(1));
  });

  test.each([
    ["is empty", ""],
    ["is only a space", " "],
    ["has a line break", "Wanda\nExample"],
    ["has a line separator", "Wanda\u2028Example"],
    ["has two spaces in a row", "Wanda  Example"],
    ["starts with a space", " Wanda Example"],
    ["ends with a space", "Wanda Example "],
    ["has a no-break space", "Wanda\u00a0Example"],
    ["has a hidden character", "Wanda\u200bExample"],
    ["can't be printed", "Wanda \u540d"],
  ])("one that %s isn't kept", async (_, typedName) => {
    await refuses("bad name", one, { typedName }, "typedName");
  });
});

describe("storing goes wrong", () => {
  test("an error right after storing leaves nothing, and the next run works", async () => {
    const broken = reading(fails);
    await expect(load(one)).rejects.toThrow("made to fail");
    broken.mockRestore();
    expect(await kept()).toEqual({ files: [], drafts: [] });
    expect(await records()).toEqual([]);
    await accepts("stored");
  });

  test.each([
    ["nothing", () => null],
    ["fewer bytes", () => one.slice(1)],
    ["other bytes", () => one.slice().reverse()],
  ])("storage gives back %s: only this run's file goes", async (_, answer) => {
    await accepts("stored", two);
    const broken = reading(answer);
    await refuses("not stored");
    broken.mockRestore();
    expect(await bytesAt((await draftOf(two)).storageId)).toEqual(two);
  });
});

describe("the file of a draft", () => {
  const again = { storeLostFileAgain: true };

  test("gone: refused, and stored again only with the switch on", async () => {
    await accepts("stored");
    const { storageId, ...draft } = await draftOf(one);
    await lose(storageId);
    await refuses("file gone");
    await refuses("file gone", one, { storeLostFileAgain: false });
    await accepts("stored again", one, again);
    const { storageId: next, ...after } = await draftOf(one);
    expect(after).toEqual(draft);
    expect(next).not.toBe(storageId);
    expect((await kept()).files).toEqual([next]);
    expect(await bytesAt(next)).toEqual(one);
    await accepts("already there");
  });

  test("gone: an error halfway through storing it again changes nothing", async () => {
    await accepts("stored");
    await lose((await draftOf(one)).storageId);
    const [before, tries] = [await kept(), await records()];
    for (const breaks of [() => reading(fails), failAtTheEnd]) {
      const broken = breaks();
      await expect(load(one, again)).rejects.toThrow("made to fail");
      broken.mockRestore();
      expect(await kept()).toEqual(before);
      expect(await records()).toEqual(tries);
    }
    await accepts("stored again", one, again);
  });

  test("gone, and the new one comes back wrong: the draft isn't moved", async () => {
    await accepts("stored");
    await lose((await draftOf(one)).storageId);
    const broken = reading(() => two);
    await refuses("not stored", one, again);
    broken.mockRestore();
  });

  test("different: refused and never touched, with the switch on too", async () => {
    await accepts("stored");
    const wrong = await t.run((ctx) => ctx.storage.store(new Blob([two])));
    await change((await draftOf(one))._id, { storageId: wrong });
    await refuses("different");
    await refuses("different", one, again);
    expect(await bytesAt(wrong)).toEqual(two);
  });

  test("can't be read: an error, no record, and the draft stays", async () => {
    await accepts("stored");
    const [before, tries] = [await kept(), await records()];
    const broken = reading(fails);
    await expect(load(one)).rejects.toThrow("made to fail");
    await expect(load(one, again)).rejects.toThrow("made to fail");
    broken.mockRestore();
    expect(await kept()).toEqual(before);
    expect(await records()).toEqual(tries);
  });

  test.each([{ bytes: 1 }, { pages: 1 }])(
    "the draft says %j and the list doesn't: refused",
    async (fields) => {
      await accepts("stored");
      const { _id, storageId } = await draftOf(one);
      await change(_id, fields);
      await refuses("other draft");
      await lose(storageId);
      await refuses("other draft", one, again);
    },
  );
});

describe("who can start it", () => {
  test("it is the module's only function, and no browser can call it", () => {
    expect(Object.keys(paperLoading)).toEqual(["loadPaper"]);
    const { isInternal, isPublic } = paperLoading.loadPaper as {
      isInternal?: boolean;
      isPublic?: boolean;
    };
    expect(isInternal).toBe(true);
    expect(isPublic).toBeUndefined();
    // Nothing sent can name a stored file, a draft or an account.
    expect(argsOf(paperLoading.loadPaper as never)).not.toContain('"id"');
  });

  test("no workflow and no package script names it", () => {
    const files = import.meta.glob<string>(
      ["../.github/workflows/*.{yml,yaml}", "../package.json"],
      { query: "?raw", import: "default", eager: true },
    );
    const names = Object.keys(files);
    expect(names).toContain("../.github/workflows/ci.yml");
    expect(names).toContain("../.github/workflows/deploy-production.yml");
    expect(names).toContain("../package.json");
    for (const [name, text] of Object.entries(files)) {
      expect(text, name).not.toMatch(/load-?(sign-?)?paper|paper-?loading/i);
    }
  });

  test("the live address is the one the live site is built with", () => {
    const [text] = Object.values(
      import.meta.glob<string>("../.env.production", {
        query: "?raw",
        import: "default",
        eager: true,
      }),
    );
    const [, url] = text?.match(/^NEXT_PUBLIC_CONVEX_URL=(.*)$/m) ?? [];
    expect(url).toBe(LIVE_URL);
  });
});

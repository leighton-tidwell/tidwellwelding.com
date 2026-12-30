import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  generateHybridIdentity,
  generateX25519Identity,
  identityToRecipient,
} from "age-encryption";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readExport, sha256 } from "./contents.mts";
import {
  fingerprint,
  lock,
  prove,
  readSecret,
  savedKey,
  saveKey,
} from "./key.mts";
import { exportEntries, zipOf } from "./made-up.ts";
import { checkPlace, openSet, readSet, writeSet } from "./set.mts";

const NOW = new Date("2027-01-03T10:15:00.000Z");
const zip = zipOf(exportEntries());

let dir: string;
let secret: string;
let key: string;

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "backup-test-")));
  secret = await generateHybridIdentity();
  key = await identityToRecipient(secret);
});

afterEach(() => {
  vi.restoreAllMocks();
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true });
});

const make = (now = NOW) => writeSet(dir, zip, key, "local", now);

test("a set opens again with the secret key, and is what went in", async () => {
  const { folder, sha256: number, list } = await make();
  expect(list).toMatchObject({
    madeAt: NOW.toISOString(),
    source: "local",
    zip: { size: zip.length, sha256: sha256(zip) },
    tables: { jobs: 2, "_components/agent/threads": 1 },
    files: { "_storage/file1": { size: 12 } },
  });
  const opened = await openSet(await readSet(folder, number), secret);
  expect(opened.zip.equals(zip)).toBe(true);
  expect(opened.contents).toEqual(readExport(zip));
  expect(opened.list).toEqual(list);
});

test("nothing in the folder is readable, and only this user may open it", async () => {
  const { folder } = await make();
  expect(readdirSync(folder).sort()).toEqual([
    "complete.json",
    "export.zip.age",
    "list.json.age",
  ]);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  for (const name of readdirSync(folder)) {
    const file = path.join(folder, name);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, "latin1");
    for (const word of ["jobs", "Test Person", "README", sha256(zip), secret]) {
      expect(text).not.toContain(word);
    }
  }
});

test("an export that isn't whole makes no set", async () => {
  const cut = zip.subarray(0, zip.length - 30);
  await expect(writeSet(dir, cut, key, "local", NOW)).rejects.toThrow(
    "FAILED: the export isn't whole.",
  );
  expect(readdirSync(dir)).toEqual([]);
});

test("a set that is there already is never touched", async () => {
  const { folder } = await make();
  const before = readFileSync(path.join(folder, "complete.json"), "utf8");
  await expect(make()).rejects.toThrow("can't be made");
  expect(readFileSync(path.join(folder, "complete.json"), "utf8")).toBe(before);
  await make(new Date(NOW.getTime() + 1));
  await readSet(folder);
});

test.each([
  ["madeAt", `${NOW.toISOString()}\nOK: not damaged`],
  ["madeAt", "January 3, 2027"],
  ["key", "1234 abcd 5678 ef90\nOK: not damaged"],
])("a set with another text as its %s is refused", async (name, text) => {
  const { folder } = await make();
  const file = path.join(folder, "complete.json");
  const complete = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...complete, [name]: text }));
  await expect(readSet(folder)).rejects.toThrow("missing or damaged");
});

test("a set that was never finished isn't a backup", async () => {
  const { folder } = await make();
  rmSync(path.join(folder, "complete.json"));
  await expect(readSet(folder)).rejects.toThrow("NOT COMPLETE");
});

/** Runs `work` when the writing of file number `at` of a set should end. */
async function atSync(at: number, work: () => void) {
  const handle = await open(dir);
  const files = Object.getPrototypeOf(handle) as typeof handle;
  await handle.close();
  let count = 0;
  vi.spyOn(files, "sync").mockImplementation(async () => {
    count += 1;
    if (count === at) work();
  });
}

test.each([1, 2, 3])(
  "when file %i can't be written to the end, there is no backup",
  async (at) => {
    await atSync(at, () => {
      throw new Error("disk full");
    });
    await expect(make()).rejects.toThrow("NOT FINISHED");
    const folder = path.join(dir, readdirSync(dir)[0]!);
    expect(readdirSync(folder)).not.toContain("complete.json");
    await expect(readSet(folder)).rejects.toThrow("NOT COMPLETE");
  },
);

test("a locked file that changes before the end makes no backup", async () => {
  await atSync(3, () => {
    const folder = path.join(dir, readdirSync(dir)[0]!);
    writeFileSync(path.join(folder, "export.zip.age"), "changed");
  });
  await expect(make()).rejects.toThrow("NOT FINISHED");
  const folder = path.join(dir, readdirSync(dir)[0]!);
  await expect(readSet(folder)).rejects.toThrow("NOT COMPLETE");
});

test.each(["export.zip.age", "list.json.age"])(
  "a missing, changed or shorter %s is found without the secret key",
  async (name) => {
    const { folder } = await make();
    const file = path.join(folder, name);
    const good = readFileSync(file);
    const changed = Buffer.from(good);
    changed[changed.length - 1]! ^= 1;
    for (const bad of [changed, good.subarray(0, -1)]) {
      writeFileSync(file, bad);
      await expect(readSet(folder)).rejects.toThrow("missing or damaged");
    }
    rmSync(file);
    await expect(readSet(folder)).rejects.toThrow("missing or damaged");
  },
);

test("a whole set that somebody put in its place has another SHA-256", async () => {
  const { sha256: mine } = await make();
  const other = await make(new Date(NOW.getTime() + 1));
  await expect(readSet(other.folder, mine)).rejects.toThrow(
    "isn't the set with that SHA-256",
  );
  await readSet(other.folder, other.sha256.toUpperCase());
});

test("a set doesn't open with another key, or with the list of another set", async () => {
  const set = await readSet((await make()).folder);
  await expect(openSet(set, await generateHybridIdentity())).rejects.toThrow(
    "doesn't open this set",
  );
  const later = await readSet((await make(new Date(NOW.getTime() + 1))).folder);
  await expect(openSet({ ...set, list: later.list }, secret)).rejects.toThrow(
    "differs from its own list",
  );
  const smaller = { ...exportEntries(), "jobs/documents.jsonl": [] };
  const swapped = { ...set, zip: await lock(zipOf(smaller), key) };
  await expect(openSet(swapped, secret)).rejects.toThrow(
    "differs from its own list",
  );
});

test("the place must be a folder outside every git repository", async () => {
  const inRepo = path.join(dir, "repo", "deep");
  mkdirSync(inRepo, { recursive: true });
  expect(await checkPlace(inRepo)).toBe(inRepo);
  // A worktree has a file with this name, a normal repository a folder.
  writeFileSync(path.join(dir, "repo", ".git"), "gitdir: elsewhere");
  symlinkSync(inRepo, path.join(dir, "link"));
  for (const place of [inRepo, path.join(dir, "link")]) {
    await expect(checkPlace(place)).rejects.toThrow("inside a git repository");
  }
  await expect(checkPlace(path.join(dir, "none"))).rejects.toThrow(
    "no such folder",
  );
});

test("a typed secret key may have spaces and small letters, but no mistake", async () => {
  const groups = secret.toLowerCase().match(/.{1,5}/g)!;
  expect(await readSecret(groups.join(" "))).toBe(secret);
  const last = secret.endsWith("Q") ? "P" : "Q";
  for (const wrong of [
    secret.slice(0, -1) + last,
    secret.slice(0, -1),
    key,
    "",
  ]) {
    await expect(readSecret(wrong)).rejects.toThrow("whole secret key");
  }
});

test("a key of the older type is refused, the secret and the saved half", async () => {
  const older = await generateX25519Identity();
  const olderKey = await identityToRecipient(older);
  await expect(readSecret(older.toLowerCase())).rejects.toThrow("older type");
  await expect(lock(zip, olderKey)).rejects.toThrow("older type");
  await saveKey(dir, olderKey);
  await expect(savedKey(dir)).rejects.toThrow("older type");
});

test("only the secret half of the same key passes the proof", async () => {
  await prove(key, secret);
  await expect(prove(key, await generateHybridIdentity())).rejects.toThrow(
    "FAILED",
  );
});

test("a saved key is never replaced, and damage isn't taken for no key", async () => {
  expect(await savedKey(dir)).toBeUndefined();
  await saveKey(dir, key);
  expect(await savedKey(dir)).toBe(key);
  const other = await identityToRecipient(await generateHybridIdentity());
  await expect(saveKey(dir, other)).rejects.toThrow("wasn't saved");
  expect(await savedKey(dir)).toBe(key);
  expect(fingerprint(key)).toMatch(/^([0-9a-f]{4} ){3}[0-9a-f]{4}$/);
  expect(fingerprint(key)).not.toBe(fingerprint(other));
  const file = path.join(dir, ".tsws-backup", "key.json");
  const last = key.endsWith("q") ? "p" : "q";
  const wrong = [secret, key.slice(0, -1) + last, key.slice(0, -1)];
  const keys = wrong.map((bad) => JSON.stringify({ key: bad }));
  for (const text of ["{", "{}", ...keys]) {
    writeFileSync(file, text);
    await expect(savedKey(dir)).rejects.toThrow("damaged");
  }
});

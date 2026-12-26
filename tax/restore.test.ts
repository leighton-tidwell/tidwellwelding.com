import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { restore } from "./restore.mjs";
import { importMainKey, type Place, seal } from "./seal.mjs";

const SECRET = "Invented W-9 of Test Person, 987-65-4321";
const place: Place = {
  person: "person-1",
  record: "record-1",
  version: 1,
  revision: "2024-03",
  kind: "full",
};
const newHex = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");

let dir: string;
let hex: string;
let args: string[];

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "w9-restore-"));
  hex = newHex();
  const { sealedFile, wrappedKey } = await seal(
    new TextEncoder().encode(SECRET),
    place,
    await importMainKey(3, hex),
  );
  writeFileSync(path.join(dir, "sealed"), sealedFile);
  writeFileSync(path.join(dir, "wrapped"), wrappedKey);
  writeFileSync(path.join(dir, "original"), SECRET);
  args = ["--sealed", path.join(dir, "sealed")];
  args.push("--wrapped-key", path.join(dir, "wrapped"));
  for (const [name, value] of Object.entries(place)) {
    args.push(`--${name}`, String(value));
  }
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Runs the tool on a made-up terminal, and types `typed` when it asks. */
async function run(argv: string[], typed: string) {
  const raw: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (on: boolean) => raw.push(on),
  });
  const output = new PassThrough();
  let shown = "";
  output.on("data", (chunk) => {
    shown += chunk;
    if (String(chunk).startsWith("Main key number")) {
      // The terminal must have stopped showing keys before the question.
      expect(raw).toEqual([true]);
      input.write(typed);
    }
  });
  const code = await restore(argv, input, output);
  for (const secret of [hex, typed.trim(), "987", "Test Person"]) {
    if (secret) expect(shown).not.toContain(secret);
  }
  return { code, shown, raw };
}

test("the right offline key opens the file, and nothing is written", async () => {
  const { code, shown, raw } = await run(args, `${hex}\n`);
  expect(shown).toBe(
    "Main key number 3: \nOK: the file opened and is exactly what was sealed.\n",
  );
  expect(code).toBe(0);
  expect(raw).toEqual([true, false]);
  expect(readdirSync(dir).sort()).toEqual(["original", "sealed", "wrapped"]);
});

test("a key typed in groups with spaces works", async () => {
  const groups = hex.match(/.{4}/g)?.join(" ");
  expect((await run(args, `${groups}\n`)).code).toBe(0);
});

test("--original compares the opened file with it", async () => {
  const original = path.join(dir, "original");
  const same = await run([...args, "--original", original], `${hex}\n`);
  expect(same.code).toBe(0);
  expect(same.shown).toContain("is the same as the original");

  writeFileSync(original, `${SECRET}.`);
  const other = await run([...args, "--original", original], `${hex}\n`);
  expect(other.code).toBe(1);
  expect(other.shown).toContain("FAILED: the file opened, but");
});

test("--write saves the opened file for this user only, never over another", async () => {
  const target = path.join(dir, "opened");
  expect((await run([...args, "--write", target], `${hex}\n`)).code).toBe(0);
  expect(readFileSync(target, "utf8")).toBe(SECRET);
  expect(statSync(target).mode & 0o777).toBe(0o600);

  writeFileSync(target, "mine");
  expect((await run([...args, "--write", target], `${hex}\n`)).code).toBe(1);
  expect(readFileSync(target, "utf8")).toBe("mine");
});

test("a save that fails halfway leaves no part of the form behind", async () => {
  const handle = await open(path.join(dir, "original"));
  const fileHandle = Object.getPrototypeOf(handle);
  await handle.close();
  const target = path.join(dir, "opened");
  const full = vi
    .spyOn(fileHandle, "writeFile")
    .mockImplementationOnce(async function (this: typeof handle) {
      await this.write(SECRET.slice(0, 20));
      expect(existsSync(target)).toBe(true);
      throw new Error("No space left.");
    });
  const { code, shown } = await run([...args, "--write", target], `${hex}\n`);
  expect(full).toHaveBeenCalledTimes(1);
  full.mockRestore();
  expect(code).toBe(1);
  expect(shown).toContain("The file opened, but was not saved.");
  expect(existsSync(target)).toBe(false);
});

test("a wrong key or wrong detail fails, and writes nothing", async () => {
  const target = path.join(dir, "opened");
  const write = [...args, "--write", target];
  const wrongKey = await run(write, `${newHex()}\n`);
  const wrongPerson = await run([...write, "--person", "person-2"], `${hex}\n`);
  for (const { code, shown } of [wrongKey, wrongPerson]) {
    expect(code).toBe(1);
    expect(shown).toContain("FAILED: the file did not open.");
  }
  expect(existsSync(target)).toBe(false);
});

test("a key of the wrong length, or none, is refused without showing it", async () => {
  // Ctrl+C is \x03. A key over two lines counts as its first line only.
  for (const typed of [
    `${hex.slice(2)}\n`,
    `${hex.slice(0, 32)}\n${hex.slice(32)}\n`,
    "\n",
    "\x03",
  ]) {
    const { code, shown } = await run(args, typed);
    expect(code).toBe(2);
    expect(shown).toContain("must be exactly 64 characters");
    expect(shown).not.toContain(hex.slice(32));
  }
});

test("a key in the command or through a pipe is refused, and not repeated", async () => {
  for (const extra of [[hex], ["--main-key", hex], [`--${hex}`]]) {
    const { code, shown } = await run([...args, ...extra], "");
    expect(code).toBe(2);
    expect(shown).toContain("Never put the main key in the command.");
  }
  // As a real process, so that a warning from Node itself is seen too.
  const piped = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "restore.mjs"), ...args],
    { input: `${hex}\n`, encoding: "utf8" },
  );
  expect(piped.status).toBe(2);
  expect(piped.stdout + piped.stderr).toBe(
    "Run this in a terminal and type the key when asked.\n",
  );
});

test("missing options and files that can't be used stop before the question", async () => {
  const wrapped = path.join(dir, "wrapped");
  writeFileSync(path.join(dir, "blank"), new Uint8Array(64));
  writeFileSync(path.join(dir, "main-key"), hex);
  for (const argv of [
    args.slice(2),
    [...args, "--original", ""],
    [...args, "--write", ""],
    [...args, "--wrapped-key", path.join(dir, "blank")],
    [...args, "--wrapped-key", path.join(dir, "main-key")],
    [...args, "--sealed", path.join(dir, "none")],
    [...args, "--wrapped-key", path.join(dir, "original")],
  ]) {
    const { code, shown } = await run(argv, "");
    expect(code).toBe(2);
    expect(shown).not.toContain("Main key number");
    expect(shown).not.toContain(wrapped);
  }
});

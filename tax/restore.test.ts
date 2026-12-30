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

/**
 * Runs the tool on a made-up terminal, and types `typed` when it asks. When it
 * says how to leave, does `atEnd` and then presses Ctrl+C.
 */
async function run(
  argv: string[],
  typed: string,
  atEnd: (input: PassThrough) => void = () => {},
) {
  const raw: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (on: boolean) => raw.push(on),
  });
  const output = new PassThrough();
  let shown = "";
  let hiddenAtEnd = Promise.resolve(true);
  output.on("data", (chunk) => {
    shown += chunk;
    if (String(chunk).startsWith("Main key number")) {
      // The terminal must have stopped showing keys before the question.
      expect(raw).toEqual([true]);
      input.write(typed);
    }
    if (String(chunk).startsWith("Press Ctrl+C to leave.")) {
      atEnd(input);
      hiddenAtEnd = new Promise((resolve) => {
        setImmediate(() => {
          resolve(raw.at(-1) === true);
          input.write("\x03");
        });
      });
    }
  });
  const code = await restore(argv, input, output);
  // Whatever was typed after the answer was still hidden.
  expect(await hiddenAtEnd).toBe(true);
  for (const secret of [hex, typed.trim(), "987", "Test Person"]) {
    if (secret) expect(shown).not.toContain(secret);
  }
  return { code, shown, raw };
}

test("the right offline key opens the file, and nothing is written", async () => {
  const { code, shown, raw } = await run(args, `${hex}\n`);
  expect(shown).toBe(
    "Main key number 3: \nOK: the file opened and is exactly what was sealed.\nPress Ctrl+C to leave.\n",
  );
  expect(code).toBe(0);
  expect(raw).toEqual([true, false]);
  expect(readdirSync(dir).sort()).toEqual(["original", "sealed", "wrapped"]);
});

test("a form of the fixed sealed size is compared and saved byte for byte", async () => {
  const sealed = path.join(dir, "sealed");
  const original = path.join(dir, "original");
  const target = path.join(dir, "opened");
  // Ends in zeros, which belong to the form and not to the filling.
  const form = Buffer.from(`${SECRET}\0\0\0`);
  const mainKey = await importMainKey(3, hex);
  const { sealedFile, wrappedKey } = await seal(form, place, mainKey);
  expect(sealedFile.length).toBe(1_048_604);
  writeFileSync(sealed, sealedFile);
  writeFileSync(path.join(dir, "wrapped"), wrappedKey);
  writeFileSync(original, form);
  const argv = [...args, "--original", original, "--write", target];

  const opened = await run(argv, `${hex}\n`);
  expect(opened.shown).toContain("OK: the file opened and is the same");
  expect(opened.code).toBe(0);
  expect(readFileSync(target).equals(form)).toBe(true);
  rmSync(target);

  const damaged = sealedFile.slice();
  damaged[500_000]! ^= 1;
  for (const [stored, key] of [
    [sealedFile, newHex()],
    [damaged, hex],
    [sealedFile.slice(0, -1), hex],
  ] as const) {
    writeFileSync(sealed, stored);
    const { code, shown } = await run(argv, `${key}\n`);
    expect(code).toBe(1);
    expect(shown).toContain("FAILED: the file did not open.");
    expect(existsSync(target)).toBe(false);
  }
});

test("a key typed in groups with spaces works", async () => {
  const groups = hex.match(/.{4}/g)?.join(" ");
  expect((await run(args, `${groups}\n`)).code).toBe(0);
});

test("a key over several lines works, and says when more is needed", async () => {
  const lines = hex.match(/.{16}/g) ?? [];
  for (const typed of [`${lines.join("\n")}\n`, `\r${lines.join("\r\r")}\r`]) {
    const { code, shown } = await run(args, typed);
    expect(code).toBe(0);
    expect(shown).toContain("Not 64 characters yet.");
    for (const line of lines) expect(shown).not.toContain(line);
  }
});

test("typing stays hidden after the answer, until Ctrl+C", async () => {
  const wrong = `x${hex.slice(1)}`;
  for (const [typed, answer] of [
    [hex, "OK:"],
    [newHex(), "FAILED:"],
    [wrong, "must be exactly 64 characters"],
  ] as const) {
    const { shown, raw } = await run(args, `${typed}\n`, (input) =>
      input.write(`${hex.slice(0, 32)}\n${hex.slice(32)}\n`),
    );
    expect(shown).toContain(answer);
    expect(shown.endsWith("Press Ctrl+C to leave.\n")).toBe(true);
    expect(shown).not.toContain(hex.slice(32));
    expect(raw).toEqual([true, false]);
  }
});

test("Ctrl+Z at the question does nothing", async () => {
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  try {
    const { code, raw } = await run(args, `\x1a${hex}\n`);
    expect(kill).not.toHaveBeenCalled();
    expect(raw).toEqual([true, false]);
    expect(code).toBe(0);
  } finally {
    kill.mockRestore();
  }
});

test("Ctrl+D does nothing, between lines and after the answer", async () => {
  const [first, second] = [hex.slice(0, 32), hex.slice(32)];
  const between = await run(args, `\x04${first}\n\x04${second}\n`);
  expect(between.code).toBe(0);
  const after = await run(args, `${hex}\n`, (input) =>
    input.write(`\x04${first}\n`),
  );
  expect(after.code).toBe(0);
  expect(after.raw).toEqual([true, false]);
});

test("typing is hidden again after the tool was paused from outside", async () => {
  const { code, raw } = await run(args, `${hex}\n`, () =>
    process.emit("SIGCONT"),
  );
  // Really set again: off and on, then off when it ends.
  expect(raw).toEqual([true, false, true, false]);
  expect(code).toBe(0);
  expect(process.listenerCount("SIGCONT")).toBe(0);
});

test("a Node version that is too old is refused before anything else", () => {
  for (const version of ["24.1.0", "9.11.2"]) {
    // The oldest ones have no parseArgs in node:util either.
    const pretend = `
      import { registerHooks } from "node:module";
      Object.defineProperty(process, "versions", { value: { ...process.versions, node: "${version}" } });
      registerHooks({
        resolve: (name, context, next) =>
          name === "node:util"
            ? { url: "data:text/javascript,", shortCircuit: true }
            : next(name, context),
      });`;
    const old = spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(pretend)}`,
        path.join(import.meta.dirname, "restore.mjs"),
        ...args,
      ],
      { input: "", encoding: "utf8" },
    );
    expect(old.stdout + old.stderr).toBe(
      'Not checked. This needs Node 26 or newer. "node --version" shows yours.\n',
    );
    expect(old.status).toBe(2);
  }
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
  // Ctrl+C is \x03.
  for (const typed of [
    `${hex.slice(2)}\n\x03`,
    `${hex}00\n`,
    `${hex.slice(0, 32)}\n${hex.slice(32)}\x03`,
    "\n\x03",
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

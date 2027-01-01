import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
  generateHybridIdentity,
  generateX25519Identity,
  identityToRecipient,
} from "age-encryption";
import { afterEach, beforeEach, expect, test } from "vitest";
import { backup } from "./backup.mts";
import { fingerprint, savedKey, saveKey } from "./key.mts";
import { exportEntries, zipOf } from "./made-up.ts";
import type { Source } from "./source.mts";

let dir: string;
let place: string;
let secret: string;
let key: string;

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "backup-test-")));
  place = path.join(dir, "place");
  mkdirSync(place);
  secret = await generateHybridIdentity();
  key = await identityToRecipient(secret);
});
afterEach(() => rmSync(dir, { recursive: true }));

type Options = {
  /** What to type when a question with this text shows. "\x03" is Ctrl+C. */
  answers?: [question: string, typed: (shown: string) => string][];
  isTTY?: boolean;
  outputIsTTY?: boolean;
  now?: string;
  signal?: AbortSignal;
  exportZip?: (source: Source, signal: AbortSignal) => Promise<Buffer>;
};

/** Runs the command on a made-up terminal, and at its end presses Ctrl+C. */
async function run(args: string[], options: Options = {}) {
  const raw: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: options.isTTY ?? true,
    setRawMode: (on: boolean) => raw.push(on),
  });
  const output = Object.assign(new PassThrough(), {
    isTTY: options.outputIsTTY ?? true,
  });
  const answers = [...(options.answers ?? [])];
  const sources: Source[] = [];
  let shown = "";
  let seen = 0;
  output.on("data", (chunk) => {
    shown += chunk;
    const [question, typed] = answers[0] ?? [];
    if (question && typed && shown.indexOf(question, seen) >= 0) {
      seen = shown.length;
      answers.shift();
      // The terminal stopped showing what is typed before it asked.
      expect(raw.at(-1)).toBe(true);
      input.write(typed(shown));
    } else if (String(chunk).startsWith("Press Ctrl+C to leave.")) {
      expect(raw.at(-1)).toBe(true);
      input.write("\x03");
    }
  });
  const code = await backup(args, {
    input,
    output,
    env: {
      NODE_ENV: "test",
      CONVEX_SELF_HOSTED_URL: "http://localhost:3210",
      CONVEX_SELF_HOSTED_ADMIN_KEY: "made-up-key",
    },
    home: dir,
    now: () => new Date(options.now ?? "2026-12-29T12:00:00Z"),
    signal: options.signal ?? new AbortController().signal,
    exportZip: async (source, signal) => {
      sources.push(source);
      return options.exportZip?.(source, signal) ?? zipOf(exportEntries());
    },
  });
  expect(shown).not.toContain("made-up-key");
  expect(shown).not.toContain("Test Person");
  return { code, shown, sources, unasked: answers.length };
}

const typeSecret: Options = {
  answers: [["Secret key: ", () => `${secret}\n`]],
};

test("a backup is made, checked and opened, and names no person", async () => {
  await saveKey(dir, key);
  const made = await run(["make", "--place", place]);
  expect(made.code).toBe(0);
  expect(made.sources).toEqual([
    { url: "http://localhost:3210", adminKey: "made-up-key" },
  ]);
  expect(made.shown).toContain(`Key ${fingerprint(key)}.`);
  expect(made.shown).toContain("4 tables, 4 rows, 1 files");
  const [name] = readdirSync(place);
  expect(name).toBe("set-2026-12-29T12-00-00-000Z");
  const number = made.shown.match(/for your log: ([0-9a-f]{64})/)![1]!;

  const set = ["check", "--set", path.join(place, name!), "--sha256", number];
  const checked = await run(set);
  expect(checked.code).toBe(0);
  expect(checked.shown).toContain("It wasn't opened.");
  const opened = await run([...set, "--open"], typeSecret);
  expect(opened.code).toBe(0);
  expect(opened.shown).toContain("the same as its list");
  expect(opened.shown).not.toContain(secret);
});

test("without a proven key no backup is made", async () => {
  const { code, shown, sources } = await run(["make", "--place", place]);
  expect(code).toBe(2);
  expect(shown).toContain("There is no key yet.");
  expect(sources).toEqual([]);
});

test("a refused place, address or date stops before anything is exported", async () => {
  await saveKey(dir, key);
  mkdirSync(path.join(dir, "repo", ".git"), { recursive: true });
  const inRepo = await run(["make", "--place", path.join(dir, "repo")]);
  const live = ["make", "--place", place, "--live", "happy-otter-123"];
  const early = await run(live, { now: "2026-12-31T23:59:59.999Z" });
  expect(inRepo).toMatchObject({ code: 2, sources: [] });
  expect(early).toMatchObject({ code: 2, sources: [] });
  expect(early.shown).toContain("no live backup before January 1, 2027");
  expect(readdirSync(place)).toEqual([]);
});

test("an export that fails or is cut off leaves nothing that looks good", async () => {
  await saveKey(dir, key);
  const zip = zipOf(exportEntries());
  for (const exportZip of [
    async () => zip.subarray(0, -30),
    async () => {
      throw new Error("secret detail");
    },
  ]) {
    const { code, shown } = await run(["make", "--place", place], {
      exportZip,
    });
    expect(code).toBeGreaterThan(0);
    expect(shown).not.toContain("OK");
    expect(shown).not.toContain("secret detail");
  }
  expect(readdirSync(place)).toEqual([]);
});

test("a stop during the export reaches it and leaves nothing", async () => {
  await saveKey(dir, key);
  const stop = new AbortController();
  let heard = false;
  const { code, shown } = await run(["make", "--place", place], {
    signal: stop.signal,
    exportZip: async (_, signal) => {
      stop.abort();
      heard = signal.aborted;
      return zipOf(exportEntries());
    },
  });
  expect(heard).toBe(true);
  expect(code).toBe(2);
  expect(shown).toMatch(/\nStopped\.\n$/);
  expect(readdirSync(place)).toEqual([]);
});

test("a stop from outside takes the new key off the screen and ends the command", async () => {
  const stop = new AbortController();
  const { code, shown } = await run(["new-key"], {
    signal: stop.signal,
    answers: [
      ["see the key once.", () => "\n"],
      [
        "It isn't shown again.",
        () => {
          stop.abort();
          return "";
        },
      ],
    ],
  });
  expect(code).toBe(2);
  expect(shown.endsWith("\x1b[?1049l\nStopped.\n")).toBe(true);
  expect(await savedKey(dir)).toBeUndefined();
});

test("a new key is saved only after it was typed back from paper", async () => {
  let paper = "";
  const { code, shown, unasked } = await run(["new-key"], {
    answers: [
      ["see the key once.", () => "\n"],
      [
        "It isn't shown again.",
        (screen) => {
          const rows = screen.match(/Secret key:\n\n([\s\S]*?)\n\n/)![1]!;
          paper = rows.replace(/\s/g, "");
          return "\n";
        },
      ],
      ["from the paper: ", () => `${secret}\n`], // Another key's paper.
      ["Try again", () => `${paper.toLowerCase()}\n`],
    ],
  });
  expect(code).toBe(0);
  expect(unasked).toBe(0);
  // The whole key of the post-quantum type was on the screen.
  expect(paper).toMatch(/^AGE-SECRET-KEY-PQ-1[A-Z0-9]{58}$/);
  const saved = await savedKey(dir);
  expect(saved).toBe(await identityToRecipient(paper));
  expect(shown).toContain(`Key ${fingerprint(saved!)} is saved.`);
  expect(shown).not.toContain("age1"); // The long half is never shown.
  // Only on the second screen, and no part of it in the saved file.
  const [before, rest] = shown.split("\x1b[?1049h") as [string, string];
  const after = rest.split("\x1b[?1049l")[1]!;
  expect(before + after).not.toContain(paper.slice(0, 5));
  const file = path.join(dir, ".tsws-backup", "key.json");
  expect(readFileSync(file, "utf8")).not.toContain(paper);

  const again = await run(["new-key"]);
  expect(again.code).toBe(2);
  expect(again.shown).toContain("There is a key already");
});

test("Ctrl+C before the key was typed back saves nothing", async () => {
  const { code } = await run(["new-key"], {
    answers: [
      ["see the key once.", () => "\n"],
      ["It isn't shown again.", () => "\n"],
      ["from the paper: ", () => "\x03"],
    ],
  });
  expect(code).toBe(2);
  expect(await savedKey(dir)).toBeUndefined();
});

test("the proof says OK only for the secret half of the saved key", async () => {
  await saveKey(dir, key);
  const right = await run(["prove-key"], typeSecret);
  expect(right).toMatchObject({ code: 0 });
  expect(right.shown).toContain("OK: this secret key opens");
  secret = await generateHybridIdentity();
  const wrong = await run(["prove-key"], typeSecret);
  expect(wrong).toMatchObject({ code: 1 });
  expect(wrong.shown).not.toContain("OK");
});

test("a secret key of the older type is refused as soon as it is typed", async () => {
  await saveKey(dir, key);
  await run(["make", "--place", place]);
  const set = path.join(place, readdirSync(place)[0]!);
  secret = await generateX25519Identity();
  for (const args of [["prove-key"], ["check", "--set", set, "--open"]]) {
    const { code, shown } = await run(args, typeSecret);
    expect(code).toBe(1);
    expect(shown).toContain("That key is of an older type");
    expect(shown).not.toContain("characters yet");
    expect(shown).not.toContain("OK");
  }
});

test("a saved key of the older type stops every command, before any export", async () => {
  const older = await identityToRecipient(await generateX25519Identity());
  const file = path.join(dir, ".tsws-backup", "key.json");
  mkdirSync(path.dirname(file));
  writeFileSync(file, JSON.stringify({ key: older }));
  for (const args of [["make", "--place", place], ["prove-key"], ["new-key"]]) {
    const { code, shown, sources } = await run(args);
    expect(code).toBe(2);
    expect(shown).toContain("The saved key is of an older type");
    expect(sources).toEqual([]);
  }
  expect(readdirSync(place)).toEqual([]);
});

test("a set can be checked also when the saved key is damaged", async () => {
  await saveKey(dir, key);
  await run(["make", "--place", place]);
  const set = path.join(place, readdirSync(place)[0]!);
  writeFileSync(path.join(dir, ".tsws-backup", "key.json"), "{");
  expect(await run(["check", "--set", set])).toMatchObject({ code: 0 });
  expect(await run(["make", "--place", place])).toMatchObject({
    code: 2,
    sources: [],
  });
});

test("a new key never goes to a file or another program", async () => {
  const { code, shown } = await run(["new-key"], {
    outputIsTTY: false,
    answers: [["see the key once.", () => "\n"]],
  });
  expect(code).toBe(2);
  expect(shown).toBe("Run this in a terminal and type the key when asked.\n");
  expect(await savedKey(dir)).toBeUndefined();
});

test("the secret key is never read from a pipe", async () => {
  await saveKey(dir, key);
  const { code, shown } = await run(["prove-key"], { isTTY: false });
  expect(code).toBe(2);
  expect(shown).toContain("Run this in a terminal");
});

test.each([
  [[]],
  [["toString"]],
  [["make"]],
  [["make", "--place", ""]],
  [["check"]],
  [["check", "--set", "x", "--sha256", ""]],
  [["prove-key", "AGE-SECRET-KEY-1MADEUP"]],
])("%j only shows how to use it", async (args) => {
  const { code, shown } = await run(args);
  expect(code).toBe(2);
  expect(shown).toContain("It is one of:");
  expect(shown).not.toContain("MADEUP");
});

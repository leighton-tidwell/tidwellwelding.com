#!/usr/bin/env node
// Makes and checks encrypted backups of the database and its files. How to use
// it: docs/backups.md. The secret key is only ever typed at a hidden prompt.
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { generateHybridIdentity, identityToRecipient } from "age-encryption";
import { hiddenPrompt, type Input, type Prompt } from "./ask.mts";
import {
  fingerprint,
  prove,
  readSecret,
  SECRET_LENGTH,
  savedKey,
  saveKey,
} from "./key.mts";
import { withMemoryDisk } from "./memory-disk.mts";
import { checkPlace, type List, openSet, readSet, writeSet } from "./set.mts";
import { convex, liveSource, localSource, type Source } from "./source.mts";
import { attempt, Stop } from "./stop.mts";

const USAGE = `Something in the command is missing or not known. It is one of:
  node backup/backup.mts new-key
  node backup/backup.mts prove-key
  node backup/backup.mts make --place FOLDER [--live DEPLOYMENT]
  node backup/backup.mts check --set FOLDER [--sha256 SHA-256] [--open]
Never put the secret key in the command. You are asked for it.`;

export type Surroundings = {
  input: Input;
  output: NodeJS.WritableStream & { isTTY?: boolean };
  env: NodeJS.ProcessEnv;
  home: string;
  now: () => Date;
  signal: AbortSignal;
  /** The export as a ZIP. Tests hand in a made-up one. */
  exportZip: (source: Source, signal: AbortSignal) => Promise<Buffer>;
};

/** Returns the exit code: 0 done, 1 checked and wrong, 2 not done or not finished. */
export async function backup(
  args: string[],
  at: Surroundings,
): Promise<number> {
  let prompt: Prompt | undefined;
  const left = new AbortController();
  const signal = AbortSignal.any([at.signal, left.signal]);
  const say = (text: string) => at.output.write(`${text}\n`);
  /** Undefined only after Ctrl+C or a stop from outside: the command ends. */
  const ask = async (question: string, length: number) => {
    // Output that goes to a file or another program would keep a new key.
    if (!at.input.isTTY || !at.output.isTTY) {
      throw new Stop(2, "Run this in a terminal and type the key when asked.");
    }
    prompt ??= hiddenPrompt(at.input, at.output, at.signal, () => left.abort());
    const typed = await prompt.ask(question, length);
    if (typed === undefined) throw new Stop(2, "\nStopped.");
    return typed;
  };

  let exitCode = 0;
  try {
    await command(args, { ...at, signal }, say, ask);
  } catch (error) {
    const stop =
      error instanceof Stop
        ? error
        : new Stop(2, signal.aborted ? "Stopped." : "Not done.");
    say(stop.message);
    exitCode = stop.exitCode;
  }
  await prompt?.left();
  return exitCode;
}

async function command(
  args: string[],
  at: Surroundings,
  say: (text: string) => void,
  ask: (question: string, length: number) => Promise<string>,
): Promise<void> {
  const options = await attempt(2, USAGE, () => {
    const [name = "", ...rest] = args;
    const known = {
      "new-key": {},
      "prove-key": {},
      make: { place: { type: "string" }, live: { type: "string" } },
      check: {
        set: { type: "string" },
        sha256: { type: "string" },
        open: { type: "boolean" },
      },
    } as const;
    if (!Object.hasOwn(known, name)) throw new Error("another command");
    const { values } = parseArgs({
      args: rest,
      options: known[name as keyof typeof known],
    }) as { values: Record<string, string | boolean | undefined> };
    const { place = "", live, set = "", sha256, open } = values;
    // An empty value counts as missing, or "--sha256 ''" would compare nothing.
    if (Object.values(values).includes("")) throw new Error("empty");
    if ((name === "make" && !place) || (name === "check" && !set)) {
      throw new Error("missing");
    }
    return { name, place, live, set, sha256, open } as {
      name: keyof typeof known;
      place: string;
      live?: string;
      set: string;
      sha256?: string;
      open?: boolean;
    };
  });
  if (options.name === "check") {
    const set = await readSet(options.set, options.sha256);
    say(`Whole set, made ${set.complete.madeAt}. SHA-256: ${set.sha256}`);
    say(`Locked with key ${set.complete.key}.`);
    if (!options.sha256) say("Compare the SHA-256 with your own log.");
    if (!options.open) return say("OK: not damaged. It wasn't opened.");
    const typed = await ask("Secret key: ", SECRET_LENGTH);
    const { list } = await openSet(set, await readSecret(typed));
    say(summary(list));
    return say("OK: the set opened and is the same as its list.");
  }
  const saved = await savedKey(at.home);
  if (options.name === "new-key") {
    if (saved) {
      throw new Stop(2, `There is a key already: ${fingerprint(saved)}.`);
    }
    return newKey(at, say, ask);
  }

  if (!saved) throw new Stop(2, "There is no key yet. Run new-key first.");
  say(`Key ${fingerprint(saved)}. Compare it with the one on paper.`);
  if (options.name === "prove-key") {
    await prove(
      saved,
      await readSecret(await ask("Secret key: ", SECRET_LENGTH)),
    );
    return say("OK: this secret key opens what the saved key locks.");
  }

  const source = options.live
    ? liveSource(options.live, at.now())
    : localSource(at.env);
  const place = await checkPlace(options.place);
  const started = at.now(); // Everything until now is in the export.
  const zip = await at.exportZip(source, at.signal);
  at.signal.throwIfAborted();
  const kind = "live" in source ? "live" : "local";
  const set = await writeSet(place, zip, saved, kind, started);
  say(summary(set.list));
  say(`SHA-256 for your log: ${set.sha256}`);
  say(`OK: a complete copy is in ${set.folder}`);
  say(
    "If a sync service watches that folder, check there that it is uploaded.",
  );
}

const CLEAR_SCREEN = "\x1b[?1049h\x1b[2J\x1b[H";
const BACK = "\x1b[?1049l";

/** Shows a new secret key once, and saves its other half once it is typed back. */
async function newKey(
  { output, home }: Surroundings,
  say: (text: string) => void,
  ask: (question: string, length: number) => Promise<string>,
): Promise<void> {
  await ask("Get a pen and paper. Press Enter to see the key once.", 0);
  const secret = await generateHybridIdentity();
  const key = await identityToRecipient(secret);
  const groups = secret.match(/.{1,5}/g) ?? [];
  const rows = [0, 4, 8, 12].map((i) => groups.slice(i, i + 4).join("  "));
  // A second screen: the terminal doesn't keep it for scrolling back.
  output.write(`${CLEAR_SCREEN}Secret key:\n\n${rows.join("\n")}\n\n`);
  output.write(`Fingerprint: ${fingerprint(key)}\n\n`);
  try {
    await ask("Write both down, then press Enter. It isn't shown again.", 0);
  } finally {
    output.write(BACK);
  }
  let question = "Now type the secret key from the paper: ";
  for (;;) {
    const typed = await ask(question, SECRET_LENGTH);
    try {
      await prove(key, await readSecret(typed));
      break;
    } catch {
      question =
        "That isn't the key. Try again, or press Ctrl+C, throw the paper away and start over: ";
    }
  }
  await saveKey(home, key);
  say(`OK: the paper is right. Key ${fingerprint(key)} is saved.`);
}

function summary({ tables, files, zip }: List): string {
  const counts = Object.values(tables);
  const rows = counts.reduce((sum, count) => sum + count, 0);
  const megabytes = (zip.size / 1e6).toFixed(1);
  return `${counts.length} tables, ${rows} rows, ${Object.keys(files).length} files, ${megabytes} MB.`;
}

async function exportZip(source: Source, signal: AbortSignal): Promise<Buffer> {
  return withMemoryDisk(tmpdir(), async (folder) => {
    signal.throwIfAborted();
    const zip = path.join(folder, "export.zip");
    const args = ["export", "--include-file-storage", "--path", zip];
    await convex(args, source, folder, signal);
    return attempt(2, "Convex made no export. Try again later.", () =>
      readFile(zip),
    );
  });
}

if (import.meta.main) {
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(name, () => stop.abort());
  }
  process.exitCode = await backup(process.argv.slice(2), {
    input: process.stdin,
    output: process.stdout,
    env: process.env,
    home: homedir(),
    now: () => new Date(),
    signal: stop.signal,
    exportZip,
  });
}

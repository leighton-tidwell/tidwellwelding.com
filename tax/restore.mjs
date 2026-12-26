#!/usr/bin/env node
// Proves that the owner's offline copy of a main key still opens a sealed
// made-up W-9. How to run it: docs/w9-restore.md.
//
// It prints fixed sentences only: never the key, a file name, an argument or
// anything from a file. The key is typed at a hidden prompt; there is no other
// way to give it, because an option or a pipe would end up in shell history.
import { open, readFile, rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

// Checked before the two imports below, which an old Node can't load.
const OLDEST_NODE = 26;
if (Number.parseInt(process.versions.node, 10) < OLDEST_NODE) {
  console.error(
    `Not checked. This needs Node ${OLDEST_NODE} or newer. "node --version" shows yours.`,
  );
  process.exit(2);
}
const { parseArgs } = await import("node:util");
const { importMainKey, mainKeyNumber, unseal } = await import("./seal.mts");

const KEY_LENGTH = 64;
const REQUIRED = "sealed wrapped-key person record version revision kind";
const OPTIONAL = "original write";

const USAGE = `Something in the command is missing or not known. It needs:
  node tax/restore.mjs --sealed FILE --wrapped-key FILE --person ID --record ID
    --version NUMBER --revision REVISION --kind full|hidden
    [--original FILE] [--write NEW-FILE]
Never put the main key in the command. You are asked for it.`;

/** An end that isn't "OK". Only these messages are ever shown. */
class Stop extends Error {
  constructor(exitCode, message) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** Runs `work`; any error in it becomes this message, and its own is dropped. */
async function attempt(exitCode, message, work) {
  try {
    return await work();
  } catch {
    throw new Stop(exitCode, message);
  }
}

/** Returns the exit code: 0 opened and matches, 1 it doesn't, 2 not tried. */
export async function restore(args, input, output) {
  let prompt;
  const ask = (question) => {
    prompt = askHidden(input, output, question);
    return prompt.answer;
  };
  let exitCode = 0;
  try {
    output.write(`${await check(args, input.isTTY, ask)}\n`);
  } catch (error) {
    const stop = error instanceof Stop ? error : new Stop(2, "Not checked.");
    output.write(`${stop.message}\n`);
    exitCode = stop.exitCode;
  }
  await prompt?.left();
  return exitCode;
}

async function check(args, isTerminal, ask) {
  const options = await attempt(2, USAGE, () => {
    const names = `${REQUIRED} ${OPTIONAL}`.split(" ");
    const { values } = parseArgs({
      args,
      options: Object.fromEntries(names.map((n) => [n, { type: "string" }])),
    });
    // An empty name counts as missing, or "--original ''" would compare nothing.
    const missing = REQUIRED.split(" ").some((name) => !values[name]);
    if (missing || Object.values(values).includes("")) throw new Error();
    return values;
  });
  if (!isTerminal) {
    throw new Stop(2, "Run this in a terminal and type the key when asked.");
  }

  const read = (name) =>
    attempt(2, "One of the files can't be read. Check the file names.", () =>
      readFile(name),
    );
  const sealedFile = await read(options.sealed);
  const wrappedKey = await read(options["wrapped-key"]);
  const original = options.original && (await read(options.original));
  const number = await attempt(
    2,
    "The wrapped key file is not a wrapped key.",
    () => mainKeyNumber(wrappedKey),
  );

  const typed = await ask(`Main key number ${number}: `);
  const mainKey = await attempt(
    2,
    "The main key must be exactly 64 characters, only 0 to 9 and a to f.",
    () => importMainKey(number, typed),
  );
  const file = await attempt(
    1,
    "FAILED: the file did not open. The key, a file or a detail is wrong.",
    () => {
      const { person, record, revision, kind } = options;
      const version = Number(options.version);
      const place = { person, record, version, revision, kind };
      return unseal(sealedFile, wrappedKey, place, [mainKey]);
    },
  );
  if (original && !original.equals(file)) {
    throw new Stop(1, "FAILED: the file opened, but differs from --original.");
  }
  if (options.write) {
    await attempt(
      1,
      "The file opened, but was not saved. Check the new file name and the free space.",
      () => writeNew(options.write, file),
    );
  }
  return original
    ? "OK: the file opened and is the same as the original."
    : "OK: the file opened and is exactly what was sealed.";
}

/** Only this user may read it. An existing file is never replaced or removed. */
async function writeNew(name, file) {
  const handle = await open(name, "wx", 0o600);
  try {
    await handle.writeFile(file);
    await handle.close();
  } catch (error) {
    await handle.close().catch(() => {});
    await rm(name, { force: true }); // No part of the form stays behind.
    throw error;
  }
}

/**
 * Reads the key without showing it, over as many lines as it takes. Everything
 * typed stays hidden until the user leaves with Ctrl+C, also after the answer.
 */
function askHidden(input, output, question) {
  const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() });
  const lines = createInterface({
    input,
    output: nowhere,
    terminal: true,
    historySize: 0,
  });
  lines.on("SIGTSTP", () => {}); // Ctrl+Z does nothing here.
  // Nor does Ctrl+D: readline gets the same `key` next, now without a name.
  input.prependListener("keypress", (_text, key) => {
    if (key.ctrl && key.name === "d") key.name = "";
  });
  // Paused from outside and back (`fg`): the shell has reset the terminal. Off
  // first, because Node skips a mode that it thinks is already on.
  const hideAgain = () => {
    input.setRawMode(false);
    input.setRawMode(true);
  };
  process.on("SIGCONT", hideAgain);
  let open = true;
  const closed = new Promise((resolve) => {
    lines.once("close", () => {
      open = false;
      process.off("SIGCONT", hideAgain);
      resolve();
    });
  });
  const answer = new Promise((resolve) => {
    let typed = "";
    lines.on("line", (line) => {
      if (typed.length >= KEY_LENGTH) return;
      typed += line.replace(/\s/g, "");
      output.write("\n");
      if (typed.length >= KEY_LENGTH) resolve(typed);
      else {
        output.write("Not 64 characters yet. Go on, or press Ctrl+C to stop: ");
      }
    });
    closed.then(() => {
      if (typed.length < KEY_LENGTH) output.write("\n");
      resolve("");
    });
  });
  output.write(question);
  const left = () => {
    if (open) output.write("Press Ctrl+C to leave.\n");
    return closed;
  };
  return { answer, left };
}

if (import.meta.main) {
  process.exitCode = await restore(
    process.argv.slice(2),
    process.stdin,
    process.stdout,
  );
}

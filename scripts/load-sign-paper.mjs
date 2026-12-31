#!/usr/bin/env node
// Loads one paper on the live site: node scripts/load-sign-paper.mjs
// It asks for everything it needs. How and when: docs/onboarding-load-paper.md
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { isKeyFor, LIVE_URL, loadSignPaper } from "./lib/load-sign-paper.mjs";

const ANSWERS = {
  accepted: "Accepted.",
  refused: "Refused. The reason is in `signLoads`.",
  unclear:
    "No clear answer. The paper may or may not be loaded. Run this once more. After two tries: stop, delete the key, and look at `signLoads`.",
};

/** Why it can't start here, if there is a reason. */
export function whyNotStart({ env, args, isTerminal }) {
  const isWrong = (name) =>
    name === "CI" || name === "GITHUB_ACTIONS" || name.startsWith("NODE_");
  const setting = Object.keys(env).find(isWrong);
  if (setting) return `${setting} is set.`;
  if (args.length > 0) return "it takes no arguments.";
  if (!isTerminal) return "it needs a real terminal.";
}

/** Asks questions in a terminal. A hidden answer isn't shown while typing. */
export function openTerminal(input, output) {
  let isHidden = false;
  const shown = new Writable({
    write(chunk, _encoding, done) {
      if (!isHidden) output.write(chunk);
      done();
    },
  });
  Object.defineProperty(shown, "columns", { get: () => output.columns });
  const lines = createInterface({
    input,
    output: shown,
    terminal: true,
    historySize: 0,
  });
  // Ctrl+C or Ctrl+D ends the question that is open.
  const closed = new AbortController();
  lines.once("close", () => closed.abort());
  return {
    close: () => lines.close(),
    async ask(question, { hidden = false } = {}) {
      if (!hidden) return lines.question(question, { signal: closed.signal });
      output.write(question);
      isHidden = true;
      try {
        return await lines.question("", { signal: closed.signal });
      } finally {
        isHidden = false;
        output.write("\n");
      }
    },
  };
}

/** Asks, checks the answers and loads the paper. Gives the exit code. */
export async function run({ ask, print, load = loadSignPaper }) {
  const stop = (why) => {
    print(`Stopped: ${why} Nothing was sent.`);
    return 1;
  };
  const file = (await ask("File: ")).trim();
  const sha256 = (await ask("SHA-256 the owner said yes to: ")).trim();
  if (!/^[0-9a-f]{64}$/.test(sha256)) return stop("that isn't a SHA-256.");
  if (path.basename(file) !== `${sha256}.pdf`) {
    return stop("the file must be named after its SHA-256, with .pdf.");
  }
  const yesOn = (await ask("Day of the owner's yes (YYYY-MM-DD): ")).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(yesOn)) {
    return stop("that isn't a day like 2027-01-02.");
  }
  // It can't be changed once the paper is loaded.
  const again = await ask("The day of the owner's yes once more: ");
  if (again.trim() !== yesOn) return stop("the two days aren't the same.");
  const typedName = (await ask("Your name: ")).trim();
  if (!typedName) return stop("your name is missing.");
  const lost = await ask(
    'Store a lost file again? Type "yes", or leave empty: ',
  );

  print(`Site: ${LIVE_URL}`);
  const key = (await ask("Deploy key (not shown): ", { hidden: true })).trim();
  if (!isKeyFor(LIVE_URL, key)) return stop("that isn't a key of this site.");

  const answer = await load({
    ...{ site: LIVE_URL, key, path: file, sha256, yesOn, typedName },
    // Next to the paper, with the same name.
    wordsPath: `${file.slice(0, -".pdf".length)}.json`,
    storeLostFileAgain: lost.trim() === "yes",
  });
  print(ANSWERS[answer]);
  return answer === "accepted" ? 0 : 1;
}

/** Starts a script by hand: `run` gets the questions and says the exit code. */
export async function start(run) {
  const reason = whyNotStart({
    env: process.env,
    args: [...process.execArgv, ...process.argv.slice(2)],
    isTerminal: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  });
  process.exitCode = 1;
  if (reason) {
    console.log(`Stopped: ${reason} Nothing was sent.`);
    return;
  }
  const terminal = openTerminal(process.stdin, process.stdout);
  try {
    process.exitCode = await run({ ask: terminal.ask, print: console.log });
  } catch {
    // Only a question can end up here, so the call wasn't made yet.
    console.log("\nStopped. Nothing was sent.");
  } finally {
    terminal.close();
  }
}

if (import.meta.main) await start(run);

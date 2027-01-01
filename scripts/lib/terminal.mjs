// For a script that a person starts by hand in a terminal, such as
// scripts/withdraw-sign-paper.mjs.
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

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

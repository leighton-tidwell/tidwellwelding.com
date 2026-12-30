#!/usr/bin/env node
// Withdraws one paper on the live site: node scripts/withdraw-sign-paper.mjs
// It asks for everything it needs. How and when: docs/onboarding-withdraw-paper.md
import { isKeyFor, LIVE_URL } from "./lib/load-sign-paper.mjs";
import { withdrawSignPaper } from "./lib/withdraw-sign-paper.mjs";
import { start } from "./load-sign-paper.mjs";

const WARNING =
  "This blocks the file for good, in every version that has it. Nothing undoes it. To use the paper again it needs a visible change, such as a new edition, also when only the statement or the audience was wrong.";

/** What it says for each answer. */
function wordsFor({ result, openTasks, signatures }) {
  if (result === "accepted") {
    return [
      "Accepted. The file is blocked.",
      `Open tasks with this file: ${openTasks}`,
      `Saved signatures on this file: ${signatures}`,
      "Now write it in the private record outside the database: the SHA-256, the version, the date, the reason and who decided.",
    ];
  }
  if (result === "refused") {
    return ["Refused. The reason is in `signWithdrawTries`."];
  }
  return [
    "No clear answer. The file may or may not be blocked. Run this once more: a second time changes nothing. After two tries: stop, delete the key, and look at `signWithdrawTries`.",
  ];
}

/** Asks, checks the answers and withdraws the paper. Gives the exit code. */
export async function run({ ask, print, withdraw = withdrawSignPaper }) {
  const stop = (why) => {
    print(`Stopped: ${why} Nothing was sent.`);
    return 1;
  };
  const sha256 = (await ask("SHA-256 the owner decided to withdraw: ")).trim();
  if (!/^[0-9a-f]{64}$/.test(sha256)) return stop("that isn't a SHA-256.");
  const version = (
    await ask("Version ID, or leave empty if it was never published: ")
  ).trim();
  const typedName = (await ask("Your name: ")).trim();
  if (!typedName) return stop("your name is missing.");
  print(WARNING);
  const sure = await ask('Type "withdraw" to go on: ');
  if (sure.trim() !== "withdraw") return stop('you didn\'t type "withdraw".');

  print(`Site: ${LIVE_URL}`);
  const key = (await ask("Deploy key (not shown): ", { hidden: true })).trim();
  if (!isKeyFor(LIVE_URL, key)) return stop("that isn't a key of this site.");

  const answer = await withdraw({
    ...{ site: LIVE_URL, key, sha256, typedName },
    ...(version && { version }),
  });
  for (const line of wordsFor(answer)) print(line);
  return answer.result === "accepted" ? 0 : 1;
}

if (import.meta.main) await start(run);

#!/usr/bin/env node
// Puts a made-up consent wording, with a mark that makes it count as checked,
// into convex/lib/consent.ts of this checkout. For the local stack, and for
// previews, which are paused: never commit the result.
//
//   node scripts/test-wording.mjs <command...>  only while the command runs
//   node scripts/test-wording.mjs --keep        for a checkout that is thrown away
//
// The real wording and mark stay in the file under another name, so taking the
// test wording out again needs no backup and keeps every other edit.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(root, "convex/lib/consent.ts");
// One file per run that needs the test wording now, named after its process.
const runs = path.join(root, ".logs/test-wording");
const run = path.join(runs, `${process.pid}`);

const VERSION = "TEST-1";
const WORDING =
  "TEST WORDING, not for real use. I agree to sign this test document on this screen. Nothing signed here counts.";
const SHA256 = createHash("sha256").update(WORDING).digest("hex");

/** Each start of a declaration, and what stands there with the test wording. */
const SWAPS = [
  [
    "const CURRENT: Text =",
    `const CURRENT: Text = {
  version: "${VERSION}",
  wording:
    "${WORDING}",
};
const CURRENT_SET_ASIDE: Text =`,
  ],
  [
    "const CHECKED: Mark | null =",
    `const CHECKED: Mark | null = {
  version: "${VERSION}",
  date: "never",
  sha256: "${SHA256}",
  checkedBy: "Nobody: this is TEST WORDING",
};
const CHECKED_SET_ASIDE: Mark | null =`,
  ],
];

function fail(message) {
  console.error(`[test-wording] ${message}`);
  process.exit(1);
}

/** The file without the test wording. Stops if it isn't built as expected. */
function real() {
  let text = readFileSync(file, "utf8");
  for (const [before, after] of SWAPS) text = text.replace(after, () => before);
  const fits = SWAPS.every(([before]) => text.split(before).length === 2);
  if (!fits || /TEST WORDING|_SET_ASIDE/.test(text)) {
    fail(
      "convex/lib/consent.ts doesn't look as expected, so it was left as it is. If it holds TEST WORDING, take that out by hand; otherwise update SWAPS in scripts/test-wording.mjs.",
    );
  }
  return text;
}

/** Replaces the file in one step, so that a hard stop never leaves half of it. */
function save(text) {
  if (text === readFileSync(file, "utf8")) return;
  const draft = `${run}.draft`;
  mkdirSync(runs, { recursive: true });
  writeFileSync(draft, text);
  renameSync(draft, file);
}

function putIn() {
  let text = real();
  for (const [before, after] of SWAPS) text = text.replace(before, () => after);
  save(text);
}

/** Whether another run still needs it. One that was killed doesn't count. */
const neededByOthers = () =>
  existsSync(runs) &&
  readdirSync(runs).some((pid) => {
    if (!/^\d+$/.test(pid) || pid === `${process.pid}`) return false;
    const ps = spawnSync("ps", ["-p", pid, "-o", "command="]);
    return `${ps.stdout}`.includes("test-wording.mjs");
  });

function takeOut() {
  rmSync(run, { force: true });
  if (neededByOthers()) return;
  save(real());
  if (neededByOthers()) putIn(); // one that started just now
}

const [command, ...args] = process.argv.slice(2);
if (!command) fail("Give a command to run, or --keep.");
if (command === "--keep") {
  putIn();
  console.log("[test-wording] This checkout now has the TEST WORDING.");
} else {
  let child;
  // Taken out only when the command has stopped: `convex dev` pushes each change.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => child.kill(signal));
  }
  real(); // stops here, before anything is written, if the file is unexpected
  mkdirSync(runs, { recursive: true });
  writeFileSync(run, "");
  putIn();
  child = spawn(command, args, { stdio: "inherit" });
  child.on("error", () => {
    takeOut();
    fail(`"${command}" could not be started.`);
  });
  child.on("exit", (code) => {
    takeOut();
    process.exit(code ?? 1);
  });
}

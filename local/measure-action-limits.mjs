// A measurement, never merged: calls convex/actionLimits.ts on a PR preview,
// one call at a time, and prints what it answers. The log is public, so only
// numbers, versions, exit codes and fixed words go in, never an error's text.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const CALL_MS = 60_000;
const WAIT_MS = 5 * 60_000;
const SMALL_MACHINE_MB = 1024;
/** After a failed call: longer than its child can live, so none overlap. */
const AFTER_FAILURE_MS = 30_000;

/** Of a failed call's error, only which of these are in it is printed. */
const ERROR_WORDS = [
  "only on a preview",
  "Uncaught Error",
  "InternalServerError",
  "couldn't be completed",
  "try again later",
  "transient error",
  "out of memory",
  "memory",
  "timed out",
  "SIGKILL",
  "signal: killed",
  "Runtime.ExitError",
  "Runtime.OutOfMemory",
  "Runtime.",
  "exited",
  "could not find function",
];

/** Runs `convex run` in a process group of its own, so all of it can be ended. */
function convexRun(previewName, args) {
  return new Promise((resolve) => {
    const child = spawn(
      "pnpm",
      [
        "exec",
        "convex",
        "run",
        "--preview-name",
        previewName,
        "actionLimits:run",
        JSON.stringify(args),
      ],
      { detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    const stop = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // It ended just now.
      }
      child.stdout.destroy();
      child.stderr.destroy();
      done(null);
    }, CALL_MS);
    const done = (exitCode) => {
      clearTimeout(stop);
      resolve({ exitCode, timedOut, stdout, stderr });
    };
    child.on("error", () => done(null));
    child.on("close", done);
  });
}

/** A string is printed only if it looks like a version, a code or a word. */
const short = (_key, value) =>
  typeof value !== "string" || /^[\w. -]{1,40}$/.test(value)
    ? value
    : "[left out]";

/** `stop` says why no further call may follow. */
async function call(previewName, mode) {
  const startedAt = Date.now();
  const ran = await convexRun(previewName, { mode });
  const took = `measure: ${mode}, ${Date.now() - startedAt} ms:`;
  if (ran.exitCode === 0) {
    try {
      const answer = JSON.parse(JSON.parse(ran.stdout));
      console.log(took, JSON.stringify(answer, short));
      if (answer.stillThere) return { stop: "a child may still be there" };
      return { answer };
    } catch {
      return { stop: "a call answered, but not with our JSON" };
    }
  }
  const { exitCode, timedOut, stderr } = ran;
  const failed = {
    exitCode,
    timedOut,
    errorWords: ERROR_WORDS.filter((word) =>
      stderr.toLowerCase().includes(word.toLowerCase()),
    ),
    errorLength: stderr.length,
    filledMb: Number([...stderr.matchAll(/filledMb=(\d+)/g)].at(-1)?.[1] ?? 0),
  };
  console.log(took, "the call failed", JSON.stringify(failed));
  if (timedOut) return { stop: "a call never ended" };
  await sleep(AFTER_FAILURE_MS);
  return {};
}

/** Never throws: a failed call is an answer too, and seeding goes on. */
export async function measure(previewName) {
  const startedAt = Date.now();
  let machineMb = null;
  while (true) {
    const { answer, stop } = await call(previewName, "info");
    if (stop) return console.log(`measure: stopped, ${stop}`);
    machineMb = answer?.machineMb ?? machineMb;
    if (machineMb !== null && machineMb <= SMALL_MACHINE_MB) break;
    if (Date.now() - startedAt > WAIT_MS) break;
    await sleep(30_000);
  }
  if (machineMb === null) return console.log("measure: stopped, no answer");
  const small = machineMb <= SMALL_MACHINE_MB;
  if (!small) console.log("measure: only a larger machine, memory not filled");
  const modes = ["ordinary", "ordinary", "memory", "ordinary", "loop"];
  for (const mode of [...modes, "ordinary"]) {
    if (mode === "memory" && !small) continue;
    let ran = await call(previewName, mode);
    // A larger machine can still answer in between, and it fills nothing.
    while (ran.answer?.skipped && Date.now() - startedAt < WAIT_MS) {
      await sleep(15_000);
      ran = await call(previewName, mode);
    }
    if (ran.stop) return console.log(`measure: stopped, ${ran.stop}`);
  }
}

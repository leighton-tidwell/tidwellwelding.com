// A measurement, never merged: calls convex/actionLimits.ts on a PR preview,
// one call at a time, and prints what it answers. The log is public, so only
// numbers, versions, exit codes and our own messages go in.
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const CALL_MS = 60_000;
const WAIT_MS = 5 * 60_000;
const SMALL_MACHINE_MB = 1024;

/** The end of what the command said, without the two secrets this step has. */
function tidy(text = "") {
  let out = text;
  for (const name of ["CONVEX_DEPLOY_KEY", "SEED_OWNER_PASSWORD"]) {
    const secret = process.env[name];
    if (secret) out = out.replaceAll(secret, "[removed]");
  }
  return out.trim().split("\n").slice(-6).join(" | ").slice(-900);
}

async function call(previewName, mode) {
  const startedAt = Date.now();
  const seconds = () => ((Date.now() - startedAt) / 1000).toFixed(1);
  const running = promisify(execFile)(
    "pnpm",
    [
      "exec",
      "convex",
      "run",
      "--preview-name",
      previewName,
      "actionLimits:run",
      JSON.stringify({ mode }),
    ],
    { encoding: "utf8", timeout: CALL_MS },
  );
  running.child.stdin?.end();
  try {
    const { stdout } = await running;
    const answer = JSON.parse(JSON.parse(stdout));
    console.log(`measure: ${mode}, ${seconds()} s:`, JSON.stringify(answer));
    return answer;
  } catch (err) {
    console.log(
      `measure: ${mode}, ${seconds()} s: the call failed,`,
      `exit code ${err.code}, stopped by us ${Boolean(err.killed)}:`,
      tidy(err.stderr),
    );
    return null;
  }
}

/** Never throws: a failed call is an answer too, and seeding goes on. */
export async function measure(previewName) {
  const startedAt = Date.now();
  let small = false;
  while (!small) {
    const answer = await call(previewName, "info");
    small = answer !== null && answer.machineMb <= SMALL_MACHINE_MB;
    if (small || Date.now() - startedAt > WAIT_MS) break;
    await sleep(30_000);
  }
  if (!small) console.log("measure: only a machine with more memory answered");
  const modes = ["ordinary", "ordinary", "memory", "ordinary", "loop"];
  for (const mode of [...modes, "ordinary"]) {
    if (mode === "memory" && !small) continue;
    await call(previewName, mode);
  }
}

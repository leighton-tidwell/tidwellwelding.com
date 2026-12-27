import { spawnSync } from "node:child_process";
import path from "node:path";

/** Run an internal Convex function on the backend under test. */
export function convexRun(fn: string, args: Record<string, unknown>): unknown {
  // E2E_CONVEX_FLAGS targets a remote backend, e.g. "--preview-name pr-12".
  const flags = process.env.E2E_CONVEX_FLAGS?.split(" ").filter(Boolean) ?? [];
  const { error, status, stdout } = spawnSync(
    "npx",
    ["convex", "run", ...flags, fn, JSON.stringify(args)],
    {
      cwd: path.join(__dirname, "..", ".."),
      encoding: "utf8",
    },
  );
  // Short on purpose: the function's name says which call to run by hand.
  // `error` also covers a call cut off for printing too much, which can exit 0.
  if (error || status !== 0) {
    throw new Error(`convex run ${fn} failed (exit ${status})`);
  }
  // The return value is all of stdout, and nothing at all when it is null; logs
  // and warnings go to stderr.
  return JSON.parse(stdout || "null");
}

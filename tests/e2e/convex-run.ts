import { execFileSync } from "node:child_process";
import path from "node:path";

/** Run an internal Convex function on the backend under test. */
export function convexRun(fn: string, args: Record<string, unknown>): unknown {
  // E2E_CONVEX_FLAGS targets a remote backend, e.g. "--preview-name pr-12".
  const flags = process.env.E2E_CONVEX_FLAGS?.split(" ").filter(Boolean) ?? [];
  const out = execFileSync(
    "npx",
    ["convex", "run", ...flags, fn, JSON.stringify(args)],
    {
      cwd: path.join(__dirname, "..", ".."),
      encoding: "utf8",
    },
  );
  // The return value is all of stdout, and nothing at all when it is null; logs
  // and warnings go to stderr.
  return JSON.parse(out || "null");
}

import { spawnSync } from "node:child_process";
import path from "node:path";

const ROOT = path.join(__dirname, "..", "..");

/** The backend `make e2e` starts, and nothing else. A deploy key counts for more
 * than the address, so with one of these set the command would go elsewhere. */
export const isLocalBackend = () =>
  !process.env.E2E_CONVEX_FLAGS &&
  !process.env.CONVEX_DEPLOY_KEY &&
  !process.env.CONVEX_DEPLOYMENT_TOKEN &&
  /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/.test(
    process.env.CONVEX_SELF_HOSTED_URL ?? "",
  );

/** Any other Convex command, on the local backend only. Gives what it printed,
 * and undefined when it failed. */
export function convexLocal(...command: string[]): string | undefined {
  if (!isLocalBackend()) throw new Error("This is for a local backend only.");
  const { status, stdout } = spawnSync("npx", ["convex", ...command], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return status === 0 ? stdout.trim() : undefined;
}

/** The newest 5,000 rows of a table. A failure doesn't show any of them. */
export function localRows<Row>(table: string): Row[] {
  const rows = convexLocal("data", table, "--format=json", "--limit=5000");
  if (rows === undefined) throw new Error(`convex data ${table} failed`);
  return JSON.parse(rows || "[]");
}

/** Run an internal Convex function on the backend under test. */
export function convexRun(fn: string, args: Record<string, unknown>): unknown {
  // E2E_CONVEX_FLAGS targets a remote backend, e.g. "--preview-name pr-12".
  const flags = process.env.E2E_CONVEX_FLAGS?.split(" ").filter(Boolean) ?? [];
  const { error, status, stdout } = spawnSync(
    "npx",
    ["convex", "run", ...flags, fn, JSON.stringify(args)],
    {
      cwd: ROOT,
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

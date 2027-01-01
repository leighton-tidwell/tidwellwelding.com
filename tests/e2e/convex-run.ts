import { spawnSync } from "node:child_process";
import path from "node:path";

const ROOT = path.join(__dirname, "..", "..");
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/;

/** Stops a run that isn't set up the way `make e2e` does it. The Playwright
 * config calls this before every run except `make smoke`. */
export function assertLocalBackend() {
  const wrong = [
    ...["CONVEX_SELF_HOSTED_URL", "NEXT_PUBLIC_CONVEX_URL"]
      .filter((name) => !LOCAL.test(process.env[name] ?? ""))
      .map((name) => `${name} is not a local address`),
    ...["CONVEX_DEPLOY_KEY", "CONVEX_DEPLOYMENT_TOKEN", "E2E_CONVEX_FLAGS"]
      .filter((name) => process.env[name])
      .map((name) => `${name} is set`),
  ];
  if (wrong.length > 0) {
    throw new Error(
      `The browser tests run against a local backend only: ${wrong.join(", ")}. Use \`make e2e\`.`,
    );
  }
}

/** Every Convex command of the tests goes through here. */
function convex(command: string[]) {
  assertLocalBackend();
  return spawnSync("npx", ["convex", ...command], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    // Empty, as in the Makefile: only the local address counts.
    env: {
      ...process.env,
      CONVEX_DEPLOY_KEY: "",
      CONVEX_DEPLOYMENT_TOKEN: "",
      CONVEX_DEPLOYMENT: "",
    },
  });
}

/** Any Convex command but `run`. Gives what it printed, and undefined when it
 * failed. */
export function convexLocal(...command: string[]): string | undefined {
  const { status, stdout } = convex(command);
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
  const { error, status, stdout } = convex(["run", fn, JSON.stringify(args)]);
  // Short on purpose: the function's name says which call to run by hand.
  // `error` also covers a call cut off for printing too much, which can exit 0.
  if (error || status !== 0) {
    throw new Error(`convex run ${fn} failed (exit ${status})`);
  }
  // The return value is all of stdout, and nothing at all when it is null; logs
  // and warnings go to stderr.
  return JSON.parse(stdout || "null");
}

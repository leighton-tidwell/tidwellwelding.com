import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexLocal, convexRun } from "../tests/e2e/convex-run";

const root = path.join(__dirname, "..");
const LOCAL = {
  CONVEX_SELF_HOSTED_URL: "http://127.0.0.1:1",
  NEXT_PUBLIC_CONVEX_URL: "http://127.0.0.1:1",
  CONVEX_DEPLOY_KEY: "",
  CONVEX_DEPLOYMENT_TOKEN: "",
  E2E_CONVEX_FLAGS: "",
  E2E_BASE_URL: "",
};
const MADE_UP = "made-up-value";
const ELSEWHERE = "https://made-up.invalid";
const LOOKS_LOCAL = "http://127.0.0.1:1.made-up.invalid";
const REFUSED: [string, string, string | undefined][] = [
  ["CONVEX_DEPLOY_KEY", "set", MADE_UP],
  ["CONVEX_DEPLOYMENT_TOKEN", "set", MADE_UP],
  ["E2E_CONVEX_FLAGS", "set", MADE_UP],
  ["CONVEX_SELF_HOSTED_URL", "elsewhere", ELSEWHERE],
  ["CONVEX_SELF_HOSTED_URL", "only local at the start", LOOKS_LOCAL],
  ["CONVEX_SELF_HOSTED_URL", "missing", undefined],
  ["NEXT_PUBLIC_CONVEX_URL", "elsewhere", ELSEWHERE],
  ["NEXT_PUBLIC_CONVEX_URL", "only local at the start", LOOKS_LOCAL],
  ["NEXT_PUBLIC_CONVEX_URL", "missing", undefined],
];

/** Loads the real Playwright config. `--list` runs no test and no server. */
function list(env: Record<string, string | undefined>, ...files: string[]) {
  const { status, stdout, stderr } = spawnSync(
    path.join(root, "node_modules/.bin/playwright"),
    ["test", "--list", ...files],
    { cwd: root, encoding: "utf8", env: { ...process.env, ...LOCAL, ...env } },
  );
  return { ok: status === 0, said: stdout + stderr };
}

describe("the browser tests", () => {
  test.each(REFUSED)("don't start with %s %s", (name, _, value) => {
    const { ok, said } = list({ [name]: value });
    expect(ok).toBe(false);
    expect(said).toContain(name);
    expect(said).toContain("Use `make e2e`");
    expect(said).not.toMatch(/made-up/);
    expect(said).not.toContain(".spec.ts:");
  });

  test("start with the settings of `make e2e`, not without them", () => {
    const { ok, said } = list({});
    expect(ok).toBe(true);
    expect(said).toContain("admin.setup.ts:");
    expect(said).toContain("quote.spec.ts:");
    const none = Object.keys(LOCAL).map((name) => [name, undefined]);
    expect(list(Object.fromEntries(none)).ok).toBe(false);
  });

  test("only read when they check a deployed site", () => {
    const site = { E2E_BASE_URL: ELSEWHERE, CONVEX_SELF_HOSTED_URL: undefined };
    const { ok, said } = list(site);
    expect(ok).toBe(true);
    const files = said.match(/[\w-]+\.(spec|setup)\.ts(?=:)/g);
    expect([...new Set(files)].sort()).toEqual([
      "seo.spec.ts",
      "smoke.spec.ts",
    ]);
    expect(list(site, "tests/e2e/quote.spec.ts").ok).toBe(false);
  });
});

describe("a Convex command of the tests", () => {
  let tmp: string;
  const calls = () => {
    const file = path.join(tmp, "calls");
    return existsSync(file)
      ? readFileSync(file, "utf8").trim().split("\n")
      : [];
  };

  // A stand-in `npx` that writes down what it was given.
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "local-backend-"));
    const npx = path.join(tmp, "npx");
    writeFileSync(
      npx,
      `#!/bin/bash
       echo "$* [\${CONVEX_DEPLOY_KEY-unset}] [\${CONVEX_DEPLOYMENT_TOKEN-unset}] [\${CONVEX_DEPLOYMENT-unset}]" >> "${tmp}/calls"`,
    );
    chmodSync(npx, 0o755);
    for (const [name, value] of Object.entries(LOCAL)) vi.stubEnv(name, value);
    vi.stubEnv("PATH", `${tmp}:${process.env.PATH}`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tmp, { recursive: true });
  });

  test("gets both credentials and the deployment empty, never unset", () => {
    for (const name of [
      "CONVEX_DEPLOY_KEY",
      "CONVEX_DEPLOYMENT_TOKEN",
      "CONVEX_DEPLOYMENT",
    ]) {
      vi.stubEnv(name, undefined);
    }
    convexRun("made:up", {});
    convexLocal("env", "get", "MADE_UP");
    expect(calls()).toEqual([
      "convex run made:up {} [] [] []",
      "convex env get MADE_UP [] [] []",
    ]);
  });

  test.each(REFUSED)("isn't run with %s %s", (name, _, value) => {
    vi.stubEnv(name, value);
    expect(() => convexRun("made:up", {})).toThrow(name);
    expect(() => convexLocal("env", "list")).toThrow(name);
    expect(calls()).toEqual([]);
  });

  test("is started by the shared helper only", () => {
    const e2e = path.join(root, "tests/e2e");
    const starters = readdirSync(e2e, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
      .filter((file) =>
        readFileSync(path.join(e2e, file), "utf8").includes("child_process"),
      );
    expect(starters).toEqual(["convex-run.ts"]);
  });
});

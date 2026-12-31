import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";

// The real scripts, on a copy of the repo's folders outside the repo.
const copy = mkdtempSync(path.join(tmpdir(), "consent-wording-"));
for (const dir of ["convex", "scripts", "src/lib"]) {
  cpSync(dir, path.join(copy, dir), { recursive: true });
}
symlinkSync(path.resolve("node_modules"), path.join(copy, "node_modules"));
afterAll(() => rmSync(copy, { recursive: true, force: true }));

const committed = readFileSync("convex/lib/consent.ts", "utf8");
const file = path.join(copy, "convex/lib/consent.ts");
const beside = path.join(copy, "convex/lib/consent.tsx");
const read = () => readFileSync(file, "utf8");
const node = (script: string, ...args: string[]) =>
  spawnSync("node", [`scripts/${script}.mjs`, ...args], {
    cwd: copy,
    encoding: "utf8",
  });
const put = (...args: string[]) => node("test-wording", ...args);
beforeEach(() => {
  rmSync(beside, { force: true });
  writeFileSync(file, committed);
});

/** The committed file with one change, which has to be there to make. */
function changed(from: string, to: string) {
  expect(committed).toContain(from);
  return committed.replace(from, () => to);
}

describe("the production check", () => {
  const check = () => node("check-consent-wording");

  test("passes on the committed wording", () => {
    expect(check()).toMatchObject({
      status: 0,
      stdout: "The consent wording is the reviewed one.\n",
      stderr: "",
    });
  });

  test.each<[string, () => void]>([
    ["the test wording with its mark", () => put("--keep")],
    [
      "another text without those words",
      () => writeFileSync(file, changed("I agree to receive", "I receive")),
    ],
    [
      "one changed character",
      () =>
        writeFileSync(file, changed("with the company.", "with the company")),
    ],
    [
      "another version with the right text",
      () => writeFileSync(file, changed('version: "2"', 'version: "3"')),
    ],
    ["a missing file", () => rmSync(file)],
    ["a broken file", () => writeFileSync(file, `${committed}\n}`)],
    [
      "the right text in the file, but another one given",
      () =>
        writeFileSync(
          file,
          `${committed}\nCURRENT.wording = "I agree to everything.";`,
        ),
    ],
    [
      "another text once it is deployed",
      () =>
        writeFileSync(
          file,
          `${committed}\nif (process.env.NODE_ENV === "production") CURRENT.wording = "Another";`,
        ),
    ],
    [
      "the right text shown, but another one to sign",
      () =>
        writeFileSync(
          file,
          changed(
            "function checkedWording(): Promise<Wording> {",
            'function checkedWording() {\n  return await withSha256({ version: "2", wording: "Another" });',
          ),
        ),
    ],
    [
      "another text given with the reviewed SHA-256",
      () =>
        writeFileSync(
          file,
          changed(
            "function currentWording(): Promise<Wording> {",
            'function currentWording() {\n  return { ...(await withSha256(CURRENT)), wording: "Another" };',
          ),
        ),
    ],
    [
      "another file that Convex finds first",
      () => writeFileSync(beside, changed("I agree to receive", "I receive")),
    ],
    [
      "a file that ends the check itself",
      () => writeFileSync(file, `${committed}\nprocess.exit(0);`),
    ],
  ])("stops on %s", (_, change) => {
    change();
    expect(check()).toMatchObject({
      status: 1,
      stdout: "",
      stderr: expect.stringMatching(
        /^::error::Stopped before the deploy: .*\n$/,
      ),
    });
  });
});

describe("the test wording", () => {
  test("counts as checked, and a second run changes nothing", async () => {
    expect(put("--keep").status).toBe(0);
    const once = read();
    const consent = await import(/* @vite-ignore */ file);
    const given = await consent.checkedWording();
    expect(given).toEqual(await consent.currentWording());
    expect(given.wording).toMatch(/^TEST WORDING/);
    expect(given.version).not.toMatch(/^\s*\d+\s*$/);

    expect(put("--keep").status).toBe(0);
    expect(read()).toBe(once);
    expect(committed).not.toMatch(/TEST WORDING|_SET_ASIDE/);
  });

  test("the file isn't written again when nothing changes", () => {
    // `convex dev` would push again on every write.
    expect(put("--keep").status).toBe(0);
    // The time too: Linux can give a rewritten file the same inode again.
    utimesSync(file, 0, 0);
    const { ino } = statSync(file);
    expect(put("--keep").status).toBe(0);
    expect(statSync(file)).toMatchObject({ ino, mtimeMs: 0 });
  });

  test.each([
    ["no wording where it should be", "const CURRENT: Text", "const NOW: Text"],
    ["no mark where it should be", "const CHECKED: Mark", "const DONE: Mark"],
    [
      "two marks",
      "/** The mark",
      "const CHECKED: Mark | null = null;\n/** The mark",
    ],
    ["other test wording", "I agree to receive", "TEST WORDING"],
  ])("a file with %s is refused and left as it is", (_, from, to) => {
    const unexpected = changed(from, to);
    writeFileSync(file, unexpected);
    for (const args of [["--keep"], ["touch", "started"]]) {
      expect(put(...args)).toMatchObject({
        status: 1,
        stderr: expect.stringContaining("doesn't look as expected"),
      });
      expect(read()).toBe(unexpected);
    }
    expect(existsSync(path.join(copy, "started"))).toBe(false);
  });

  test("is there only while the command runs, and other edits are kept", () => {
    writeFileSync(file, `${committed}// before\n`);
    const during =
      'grep -c "TEST WORDING, not" $0; echo "// during" >> $0; exit 7';
    expect(put("sh", "-c", during, file)).toMatchObject({
      status: 7,
      stdout: "1\n",
    });
    expect(read()).toBe(`${committed}// before\n// during\n`);
    expect(put("no-such-command").status).toBe(1);
    expect(read()).toBe(`${committed}// before\n// during\n`);
  });

  test("is taken out when the command deletes .logs", () => {
    expect(put("rm", "-r", path.join(copy, ".logs")).status).toBe(0);
    expect(read()).toBe(committed);
  });

  /** A run that goes on until it is stopped. */
  async function start() {
    const args = ["scripts/test-wording.mjs", "sleep", "50"];
    const run = spawn("node", args, { cwd: copy, stdio: "ignore" });
    const ended = new Promise((resolve) => run.on("exit", resolve));
    const mine = path.join(copy, ".logs/test-wording", `${run.pid}`);
    await vi.waitFor(
      () => {
        expect(existsSync(mine)).toBe(true);
        expect(read()).toContain("TEST WORDING");
      },
      { timeout: 20_000 },
    );
    return async (signal: NodeJS.Signals) => {
      run.kill(signal);
      await ended;
    };
  }

  test.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
    "is taken out on %s",
    async (signal) => {
      const stop = await start();
      await stop(signal);
      expect(read()).toBe(committed);
    },
  );

  test("stays while another run needs it, and goes after a hard stop", async () => {
    const stop = await start();
    expect(put("true").status).toBe(0);
    expect(read()).toContain("TEST WORDING");
    await stop("SIGKILL");
    expect(read()).toContain("TEST WORDING");
    expect(put("true").status).toBe(0);
    expect(read()).toBe(committed);
  });
});

describe("where the scripts run", () => {
  const workflow = (name: string) =>
    readFileSync(`.github/workflows/${name}.yml`, "utf8");

  test("the check runs in the deploy job, before any key or deploy", () => {
    const [, job = ""] = workflow("deploy-production").split("\n  deploy:\n");
    const steps = job.split(/\n {6}- /);
    const at = steps.findIndex((s) =>
      /^ {8}run: node scripts\/check-consent-wording\.mjs$/m.test(s),
    );
    const install = steps.findIndex((s) => s.includes("pnpm install"));
    expect(install).toBeGreaterThan(0);
    expect(at).toBeGreaterThan(install);
    // The step has no condition, env or shell of its own.
    expect(steps[at]).not.toMatch(/^ {8}(if|env|continue-on-error|shell):/m);
    // One earlier step gets the keys: it only looks whether they are there.
    const before = steps.slice(0, at + 1);
    const looks = before.filter((s) =>
      s.startsWith("name: Check the live keys are set\n"),
    );
    expect(looks).toHaveLength(1);
    expect(looks.join()).not.toMatch(/\b(npx|pnpm|node|curl)\b/);
    expect(before.filter((s) => !looks.includes(s)).join()).not.toMatch(
      /secrets\.|convex (deploy|run)|wrangler/,
    );
    const later = steps.slice(at + 1).join();
    expect(later).toMatch(/npx convex deploy/);
    // A step with one of these also runs after a failed check.
    expect(later).not.toMatch(/\bif:.*(always|failure|cancelled)\(/);
  });

  test("build:cf starts with the check", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(scripts["build:cf"]).toMatch(
      /^node scripts\/check-consent-wording\.mjs && /,
    );
  });

  test("only the local stack puts the test wording in", () => {
    const using = [
      ...readdirSync(".github/workflows").map((f) => `.github/workflows/${f}`),
      "Makefile",
      "package.json",
    ].filter((name) => readFileSync(name, "utf8").includes("test-wording"));
    expect(using).toEqual(["Makefile"]);
    const pushes = readFileSync("Makefile", "utf8")
      .replaceAll("\\\n", "")
      .split("\n")
      .filter((line) => /convex (deploy|dev)\b/.test(line));
    expect(pushes).toHaveLength(2);
    for (const line of pushes) {
      expect(line).toContain(
        "exec env CONVEX_DEPLOY_KEY= CONVEX_DEPLOYMENT_TOKEN= node scripts/test-wording.mjs ",
      );
    }
  });
});

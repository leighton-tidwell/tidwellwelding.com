import { spawnSync } from "node:child_process";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LIVE_URL, type loadSignPaper } from "./lib/load-sign-paper.mjs";
import { openTerminal, run, whyNotStart } from "./load-sign-paper.mjs";

const SCRIPT = path.join(__dirname, "load-sign-paper.mjs");
const SHA256 = "a".repeat(64);
const FILE = `/made-up/${SHA256}.pdf`;
const KEY = "prod:resilient-mockingbird-325|made-up-secret";

afterEach(() => vi.unstubAllEnvs());

describe("where it starts", () => {
  test("only in a real terminal, without arguments and such settings", () => {
    const here = { env: { PATH: "/bin" }, args: [], isTerminal: true };
    expect(whyNotStart(here)).toBeUndefined();
    expect(whyNotStart({ ...here, isTerminal: false })).toBe(
      "it needs a real terminal.",
    );
  });

  test.each([
    "CI",
    "GITHUB_ACTIONS",
    "NODE_OPTIONS",
    "NODE_EXTRA_CA_CERTS",
    "NODE_TLS_REJECT_UNAUTHORIZED",
    "NODE_DEBUG",
    "NODE_USE_ENV_PROXY",
  ])("not with %s set, also when it is empty", (name) => {
    for (const value of ["1", ""]) {
      const env = { PATH: "/bin", [name]: value };
      expect(whyNotStart({ env, args: [], isTerminal: true })).toBe(
        `${name} is set.`,
      );
    }
  });

  // The file itself, as a person starts it.
  test.each<[string, Record<string, string>, string[], string[]]>([
    ["CI is set.", { CI: "1" }, [], []],
    ["NODE_DEBUG is set.", { NODE_DEBUG: "none" }, [], []],
    ["it takes no arguments.", {}, [], [KEY]],
    ["it takes no arguments.", {}, ["--no-warnings"], []],
    ["it needs a real terminal.", {}, [], []],
  ])("started by hand, it stops: %s", (why, env, before, after) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [...before, SCRIPT, ...after],
      // The program's own type wants NODE_ENV, which would stop it.
      { env: env as unknown as NodeJS.ProcessEnv, encoding: "utf8" },
    );
    expect(stdout).toBe(`Stopped: ${why} Nothing was sent.\n`);
    expect(stderr).toBe("");
    expect(status).toBe(1);
  });
});

/** Answers the questions in turn, and keeps what the person sees. */
function person(change: Record<string, string> = {}) {
  const answers: Record<string, string> = {
    "File: ": FILE,
    "SHA-256 the owner said yes to: ": SHA256,
    "Day of the owner's yes (YYYY-MM-DD): ": "2027-01-10",
    "The day of the owner's yes once more: ": "2027-01-10",
    "Your name: ": "Test Person",
    'Store a lost file again? Type "yes", or leave empty: ': "",
    "Deploy key (not shown): ": KEY,
    ...change,
  };
  const seen: string[] = [];
  const hidden: string[] = [];
  const load = vi.fn<typeof loadSignPaper>(async () => "accepted");
  const start = () =>
    run({
      ask: async (question: string, { hidden: isHidden = false } = {}) => {
        seen.push(question);
        if (isHidden) hidden.push(question);
        return answers[question] ?? expect.fail(`Unknown: ${question}`);
      },
      print: (line: string) => seen.push(line),
      load,
    });
  return { seen, hidden, load, start };
}

describe("what it asks and sends", () => {
  test("it names the site before it asks for the key, hidden, and sends once", async () => {
    // Settings that point somewhere else change nothing.
    for (const name of [
      "CONVEX_URL",
      "NEXT_PUBLIC_CONVEX_URL",
      "CONVEX_SELF_HOSTED_URL",
    ]) {
      vi.stubEnv(name, "https://example.com");
    }
    vi.stubEnv("CONVEX_DEPLOY_KEY", "prod:made-up|other");
    const { seen, hidden, load, start } = person();
    expect(await start()).toBe(0);
    expect(seen).toEqual([
      "File: ",
      "SHA-256 the owner said yes to: ",
      "Day of the owner's yes (YYYY-MM-DD): ",
      "The day of the owner's yes once more: ",
      "Your name: ",
      'Store a lost file again? Type "yes", or leave empty: ',
      `Site: ${LIVE_URL}`,
      "Deploy key (not shown): ",
      "Accepted.",
    ]);
    expect(hidden).toEqual(["Deploy key (not shown): "]);
    expect(load.mock.calls).toEqual([
      [
        {
          site: LIVE_URL,
          key: KEY,
          path: FILE,
          wordsPath: `/made-up/${SHA256}.json`,
          sha256: SHA256,
          yesOn: "2027-01-10",
          typedName: "Test Person",
          storeLostFileAgain: false,
        },
      ],
    ]);
  });

  test.each([
    ["yes", true],
    [" yes ", true],
    ["y", false],
    ["Yes", false],
    ["no", false],
    ["", false],
  ])("a lost file is only stored again after yes: %j", async (typed, on) => {
    const { load, start } = person({
      'Store a lost file again? Type "yes", or leave empty: ': typed,
    });
    await start();
    expect(load).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ storeLostFileAgain: on }),
    );
  });

  test.each([
    ["SHA-256 the owner said yes to: ", "a".repeat(63)],
    ["SHA-256 the owner said yes to: ", "A".repeat(64)],
    ["SHA-256 the owner said yes to: ", "b".repeat(64)],
    ["File: ", "/made-up/contract.pdf"],
    ["File: ", ""],
    ["Your name: ", " "],
    ["Day of the owner's yes (YYYY-MM-DD): ", ""],
    ["Day of the owner's yes (YYYY-MM-DD): ", "Jan 10, 2027"],
    ["Day of the owner's yes (YYYY-MM-DD): ", "2027-01-01"],
    ["The day of the owner's yes once more: ", ""],
    ["Deploy key (not shown): ", "tsws-local|made-up-secret"],
    ["Deploy key (not shown): ", "prod:made-up-animal-1|made-up-secret"],
    ["Deploy key (not shown): ", ""],
  ])(
    "a wrong answer stops it, with nothing sent: %s%s",
    async (question, typed) => {
      const { seen, load, start } = person({ [question]: typed });
      expect(await start()).toBe(1);
      expect(load).not.toHaveBeenCalled();
      expect(seen.at(-1)).toMatch(/^Stopped: .* Nothing was sent\.$/);
      expect(seen.join("\n")).not.toMatch(/made-up/);
    },
  );

  test.each<["refused" | "unclear", string]>([
    ["refused", "Refused. The reason is in `signLoads`."],
    [
      "unclear",
      "No clear answer. The paper may or may not be loaded. Run this once more. After two tries: stop, delete the key, and look at `signLoads`.",
    ],
  ])("%s has its own fixed words", async (answer, words) => {
    const { seen, load, start } = person();
    load.mockResolvedValue(answer);
    expect(await start()).toBe(1);
    expect(seen.at(-1)).toBe(words);
    expect(seen.join("\n")).not.toMatch(/made-up/);
  });
});

describe("typing in the terminal", () => {
  function terminal() {
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    output.on("data", (chunk) => {
      shown += chunk;
    });
    return { input, shown: () => shown, ...openTerminal(input, output) };
  }

  test("a hidden answer is taken and never shown, the next one is shown", async () => {
    const { input, shown, ask, close } = terminal();
    const key = ask("Key: ", { hidden: true });
    input.write(`${KEY}\r`);
    expect(await key).toBe(KEY);
    const name = ask("Name: ");
    // The arrow asks for the answer before it.
    input.write("\u001b[ATest Person\r");
    expect(await name).toBe("Test Person");
    close();
    expect(shown()).toContain("Key: ");
    expect(shown()).toContain("Test Person");
    expect(shown()).not.toMatch(/made-up|secret/);
  });

  test.each([
    ["Ctrl+C", "\u0003"],
    ["Ctrl+D", "\u0004"],
  ])("%s ends the question", async (_, pressed) => {
    for (const hidden of [false, true]) {
      const { input, ask } = terminal();
      const answer = ask("Key: ", { hidden });
      input.write(pressed);
      await expect(answer).rejects.toThrow();
    }
  });
});

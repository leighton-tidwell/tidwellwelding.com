import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import { LIVE_URL } from "./lib/load-sign-paper.mjs";
import type { withdrawSignPaper } from "./lib/withdraw-sign-paper.mjs";
import { run } from "./withdraw-sign-paper.mjs";

const SHA256 = "a".repeat(64);
const KEY = "prod:resilient-mockingbird-325|made-up-secret";
const WHICH = "SHA-256 the owner decided to withdraw: ";
const VERSION = "Version ID, or leave empty if it was never published: ";
const SURE = 'Type "withdraw" to go on: ';
const KEY_QUESTION = "Deploy key (not shown): ";
const WARNING =
  "This blocks the file for good, in every version that has it. Nothing undoes it. To use the paper again it needs a visible change, such as a new edition, also when only the statement or the audience was wrong.";

describe("where it starts", () => {
  // The file itself, as a person starts it.
  test.each<[string, Record<string, string>, string[], string[]]>([
    ["CI is set.", { CI: "1" }, [], []],
    ["NODE_DEBUG is set.", { NODE_DEBUG: "none" }, [], []],
    ["it takes no arguments.", {}, [], [KEY]],
    ["it takes no arguments.", {}, ["--no-warnings"], []],
    ["it needs a real terminal.", {}, [], []],
  ])("started by hand, it stops: %s", (why, env, before, after) => {
    const script = path.join(__dirname, "withdraw-sign-paper.mjs");
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [...before, script, ...after],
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
    [WHICH]: ` ${SHA256} `,
    [VERSION]: " madeupversion ",
    "Your name: ": "Test Person",
    [SURE]: "withdraw",
    [KEY_QUESTION]: KEY,
    ...change,
  };
  const seen: string[] = [];
  const hidden: string[] = [];
  const withdraw = vi.fn<typeof withdrawSignPaper>(async () => ({
    ...{ result: "accepted", openTasks: 3, signatures: 2 },
  }));
  const start = () =>
    run({
      ask: async (question: string, { hidden: isHidden = false } = {}) => {
        seen.push(question);
        if (isHidden) hidden.push(question);
        return answers[question] ?? expect.fail(`Unknown: ${question}`);
      },
      print: (line: string) => seen.push(line),
      withdraw,
    });
  return { seen, hidden, withdraw, start };
}

describe("what it asks, sends and says", () => {
  test("it warns before it asks for the key, hidden, sends once and gives both numbers", async () => {
    const { seen, hidden, withdraw, start } = person();
    expect(await start()).toBe(0);
    expect(seen).toEqual([
      WHICH,
      VERSION,
      "Your name: ",
      WARNING,
      SURE,
      `Site: ${LIVE_URL}`,
      KEY_QUESTION,
      "Accepted. The file is blocked.",
      "Open tasks with this file: 3",
      "Saved signatures on this file: 2",
      "Now write it in the private record outside the database: the SHA-256, the version, the date, the reason and who decided.",
    ]);
    expect(hidden).toEqual([KEY_QUESTION]);
    expect(withdraw.mock.calls).toEqual([
      [
        {
          site: LIVE_URL,
          key: KEY,
          sha256: SHA256,
          version: "madeupversion",
          typedName: "Test Person",
        },
      ],
    ]);
  });

  test("an empty version isn't sent", async () => {
    const { withdraw, start } = person({ [VERSION]: " " });
    await start();
    expect(withdraw.mock.calls[0]?.[0]).not.toHaveProperty("version");
  });

  test.each([
    [WHICH, "a".repeat(63)],
    [WHICH, "A".repeat(64)],
    [WHICH, ""],
    ["Your name: ", " "],
    [SURE, ""],
    [SURE, "yes"],
    [SURE, "Withdraw"],
    [KEY_QUESTION, "tsws-local|made-up-secret"],
    [KEY_QUESTION, "prod:made-up-animal-1|made-up-secret"],
    [KEY_QUESTION, ""],
  ])(
    "a wrong answer stops it, with nothing sent: %s%s",
    async (question, typed) => {
      const { seen, withdraw, start } = person({ [question]: typed });
      expect(await start()).toBe(1);
      expect(withdraw).not.toHaveBeenCalled();
      expect(seen.at(-1)).toMatch(/^Stopped: .* Nothing was sent\.$/);
      expect(seen.join("\n")).not.toMatch(/made-up/);
    },
  );

  test.each<["refused" | "unclear", string]>([
    ["refused", "Refused. The reason is in `signWithdrawTries`."],
    [
      "unclear",
      "No clear answer. The file may or may not be blocked. Run this once more: a second time changes nothing. After two tries: stop, delete the key, and look at `signWithdrawTries`.",
    ],
  ])("%s has its own fixed words", async (result, words) => {
    const { seen, withdraw, start } = person();
    withdraw.mockResolvedValue({ result });
    expect(await start()).toBe(1);
    expect(seen.slice(-2)).toEqual([KEY_QUESTION, words]);
  });
});

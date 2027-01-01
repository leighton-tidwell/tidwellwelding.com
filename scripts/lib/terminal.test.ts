import { PassThrough } from "node:stream";
import { describe, expect, test } from "vitest";
import { openTerminal, whyNotStart } from "./terminal.mjs";

const KEY = "prod:resilient-mockingbird-325|made-up-secret";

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

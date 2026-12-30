import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { nameFault, refusalFor, sameName, tidyName } from "./sign-paper";

/** Sentences the server sends, from the files that hold them. */
const serverWords = [
  "signing",
  "consent",
  "onboarding",
  "../signing",
  "../papers",
]
  .map((file) => readFileSync(`convex/lib/${file}.ts`, "utf8"))
  .join("\n");

/** The task was read again after the refusal, and isn't signed. */
const READ = { notSigned: true, wasUnclear: false };
/** The same, but an earlier try can still be running. */
const STILL_RUNNING = { notSigned: true, wasUnclear: true };
/** Nobody could read the task again. */
const NOT_READ = { notSigned: false, wasUnclear: false };

test.each([
  ["That password is incorrect.", "password"],
  ["Too many password tries. Try again later.", "password"],
  ["Give your password again.", "password"],
  ["Open the document first.", "paper"],
  ["The statement has changed. Read it again.", "paper"],
  ["That isn't the document you have to sign. Open it again.", "paper"],
  ["The consent wording has changed. Read it again.", "consent"],
  ["Signing here is off. Ask the office for paper.", "paused"],
  [
    "The wording to agree to before signing is still a draft. Ask the office for paper.",
    "paused",
  ],
  ["Type your name.", "name"],
  [
    "The name has a hidden character in it. Type it instead of pasting it.",
    "name",
  ],
  [
    "Type your name instead of pasting it, with one ordinary space between its parts and none before or after.",
    "name",
  ],
  [
    "The name has a character that can't be printed. Type it without that, or ask the office for paper.",
    "name",
  ],
  ["Something changed just now. Try again.", "here"],
])("the server still says %j, for the %s", (words, at) => {
  // Whole, as the server has it: a part of a sentence would match no refusal.
  expect(serverWords).toContain(JSON.stringify(words));
  expect(refusalFor(words, READ).at).toBe(at);
});

test("after an unclear answer nothing says that no signature was saved", () => {
  const nothing = "Not signed. No signature was saved.";
  const off = "Signing here is off. Ask the office for paper.";
  const file = "The document's file has changed. Tell the office.";
  expect(serverWords).toContain(JSON.stringify(file));
  expect(refusalFor(off, READ).help).toBe(nothing);
  expect(refusalFor(file, READ).title).toBe(nothing);
  // A name to put right says only what is wrong with it.
  const long = "Keep the name to 100 characters or fewer.";
  expect(refusalFor(long, READ)).toEqual({ at: "name", title: long });
  for (const unsure of [STILL_RUNNING, NOT_READ]) {
    expect(refusalFor(off, unsure)).toMatchObject({
      at: "paused",
      title: "Signing here is paused.",
      help: undefined,
    });
    expect(refusalFor(file, unsure)).toEqual({
      at: "here",
      title: "Something is wrong with this document. Please tell the office.",
    });
  }
});

test("a reason that says nothing was signed says so only when that is sure", () => {
  const reasons = [
    ...serverWords.matchAll(/(["`])(This can't be signed here.*)\1,?$/gm),
  ].map(([, , words = ""]) => words);
  expect(reasons).toHaveLength(3);
  for (const reason of reasons) {
    expect(reason).toContain(" Nothing was signed. Tell the office.");
    expect(refusalFor(reason, READ).help).toBe(reason);
    for (const unsure of [STILL_RUNNING, NOT_READ]) {
      expect(refusalFor(reason, unsure)).toEqual({
        at: "here",
        title: reason.replace(" Nothing was signed.", ""),
        help: "Open this document again to see whether it was signed.",
        toList: true,
      });
    }
  }
});

test("an unknown error, or a task that isn't open, depends on the task itself", () => {
  const unknown =
    "Something went wrong. Open this document again to see whether it was signed.";
  const notOpen = "That task is not open for you.";
  for (const words of [unknown, notOpen]) {
    expect(serverWords).toContain(JSON.stringify(words));
    expect(refusalFor(words, NOT_READ)).toEqual({
      at: "here",
      title: unknown,
      unclear: true,
      toList: true,
    });
  }
  expect(refusalFor(unknown, READ)).toMatchObject({
    title: "Not signed yet.",
    unclear: true,
  });
  expect(refusalFor(notOpen, READ).title).toBe(
    "This task was closed while you had it open.",
  );
});

test.each<[name: string, fault: string | RegExp, alike?: string]>([
  ["Zoë O’Example-Łuk", ""],
  ["李", ""],
  ["", "Type your full name."],
  ["12 !", "Type your full name."],
  ["Sam\u200bExample", /hidden character/, "Sam\u{1D159}Example"],
  ["a".repeat(100), ""],
  ["a".repeat(101), /100 characters or fewer/],
  // Counted as people see them: each is two marks here, one on paper.
  ["e\u0301".repeat(100), ""],
])("the name %j", (name, fault, alike = name) => {
  for (const typed of [name, alike]) {
    if (fault) expect(nameFault(typed)).toMatch(fault);
    else expect(nameFault(typed)).toBe("");
  }
});

test("names are the same but for spaces, capitals and accents typed apart", () => {
  expect(tidyName("  Sam \u00a0 Example ")).toBe("Sam Example");
  expect(sameName("zoe\u0308 o’example", "ZOË O'Example")).toBe(true);
  expect(sameName("Sam Example", "Sam B. Example")).toBe(false);
});

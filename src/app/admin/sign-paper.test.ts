import { expect, test } from "vitest";
import { nameFault } from "./sign-paper";

test.each([
  ["Zoë O’Example-Łuk", ""],
  ["李", ""],
  ["", "Type your full name."],
  ["12 !", "Type your full name."],
  ["Sam\u200bExample", /hidden character/],
  ["a".repeat(100), ""],
  ["a".repeat(101), /100 characters or fewer/],
  // Counted as people see them: each is two marks here, one on paper.
  ["e\u0301".repeat(100), ""],
])("the name %j", (name, fault) => {
  if (fault) expect(nameFault(name)).toMatch(fault);
  else expect(nameFault(name)).toBe("");
});

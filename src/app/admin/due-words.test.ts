import { expect, test } from "vitest";
import { dueOf } from "./due-words";

test.each([
  ["2026-12-30", "late", "Was due Dec 30, 2026"],
  ["2026-12-31", "today", "Today"],
  ["2027-01-01", "later", "Until Jan 1, 2027"],
  [undefined, "none", "No date"],
])("on Dec 31, 2026 a task due %s is %s", (dueOn, kind, words) => {
  expect(dueOf(dueOn, "2026-12-31")).toEqual({ kind, words });
});

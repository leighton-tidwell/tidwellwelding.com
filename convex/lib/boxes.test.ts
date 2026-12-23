import { expect, test } from "vitest";
import { sameBox } from "./boxes";

test.each([
  ["phone", "817 555 0142", "(817) 555-0142", true],
  ["phone", "1 817 555 0142", "(817) 555-0142", true],
  ["phone", "817 555 0143", "(817) 555-0142", false],
  ["notes", "Gap 1.5 in", "Gap 15 in", false],
  ["notes", "Weld ", "Weld", true],
  ["notes", "", undefined, true],
  ["taxable", false, undefined, false],
])("in %s, %j and %j read the same: %s", (box, a, b, same) => {
  expect(sameBox(box, a, b)).toBe(same);
});

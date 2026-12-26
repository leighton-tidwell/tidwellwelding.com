import { expect, test } from "vitest";
import { initials } from "./monogram";

test.each([
  ["Mabel Testerman", "MT"],
  ["Mabel Ann Testerman", "MA"],
  ["Wally", "W"],
  ["(Wally) & “Sam” O'Sample", "WS"],
  ["Östen Ångman", "ÖÅ"],
  // A letter that takes two places in the text.
  ["𐐨da 𐐩ster", "𐐀𐐁"],
  ["(…)", ""],
])("the initials of %s are %s", (name, mark) => {
  expect(initials(name)).toBe(mark);
});

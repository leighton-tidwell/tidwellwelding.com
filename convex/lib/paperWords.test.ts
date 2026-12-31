import { describe, expect, test } from "vitest";
import { testWords } from "../testPaper.setup";
import { areWords, dayAt, wordsSha256 } from "./paperWords";

const words = testWords("one");
const withWords = (change: Partial<Record<keyof typeof words, string>>) =>
  areWords({ ...words, ...change });

describe("the SHA-256 of a paper's words", () => {
  // The list in signPapers.ts depends on this. Worked out outside this code.
  test("is over a JSON list of the six, in a fixed order", async () => {
    expect(await wordsSha256(words)).toBe(
      "f49ecb34cde459da2ef58c02afad99384a7b333cd3c630c9d3dfc435975ea1db",
    );
    const turned = Object.fromEntries(Object.entries(words).reverse());
    expect(await wordsSha256(turned as typeof words)).toBe(
      await wordsSha256(words),
    );
  });

  test("is another one when a text moves from one word to the next", async () => {
    const moved = { ...words, title: "Test paper", editionLabel: "one1.0" };
    expect(await wordsSha256(moved)).not.toBe(await wordsSha256(words));
  });
});

describe("words that can be used", () => {
  test("both acts, and texts as long as a signature page takes", () => {
    expect(withWords({ act: "agreed" })).toBe(true);
    expect(withWords({ title: "T".repeat(120) })).toBe(true);
    expect(withWords({ title: "T".repeat(121) })).toBe(false);
    expect(withWords({ editionLabel: "1".repeat(50) })).toBe(true);
    expect(withWords({ editionLabel: "1".repeat(51) })).toBe(false);
    expect(withWords({ statement: "a ".repeat(1000).trim() })).toBe(true);
    expect(withWords({ statement: "a ".repeat(1001).trim() })).toBe(false);
  });

  test.each(["title", "editionLabel", "statement"] as const)(
    "%s: not empty, no space around it, nothing hidden or unprintable",
    (name) => {
      for (const bad of [
        "",
        " ",
        " Paper",
        "Paper\n",
        "Pa\u200bper",
        "Pa\u202eper",
        "Pa\tper",
        "Pa\rper",
        "Pa\u2028per",
        "\u540d",
      ]) {
        expect(withWords({ [name]: bad }), JSON.stringify(bad)).toBe(false);
      }
    },
  );

  test("only the statement may have more than one line", () => {
    expect(withWords({ statement: "One.\n\nTwo." })).toBe(true);
    expect(withWords({ title: "One\nTwo" })).toBe(false);
    expect(withWords({ title: "One  Two" })).toBe(false);
    expect(withWords({ editionLabel: "1\n0" })).toBe(false);
  });

  test.each([
    { act: "" },
    { act: "Received" },
    { audience: "both" },
    { audience: "employee" },
    { editionDate: "" },
    { editionDate: "2027-13-01" },
    { editionDate: "Jan 2, 2027" },
  ])("no other act, audience or day: %j", (change) => {
    expect(withWords(change)).toBe(false);
  });
});

test("a day is midnight UTC of a real one that a page can print", () => {
  expect(dayAt("2027-01-02")).toBe(Date.UTC(2027, 0, 2));
  expect(dayAt("2028-02-29")).toBe(Date.UTC(2028, 1, 29));
  expect(dayAt("1900-01-01")).toBe(Date.UTC(1900, 0, 1));
  expect(dayAt("2100-12-31")).toBe(Date.UTC(2100, 11, 31));
  for (const none of ["2027-02-29", "1899-12-31", "2101-01-01", "2027-1-2"]) {
    expect(dayAt(none), none).toBeUndefined();
  }
});

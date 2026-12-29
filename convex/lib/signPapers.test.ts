import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, test } from "vitest";
import { sha256Hex } from "../auth";
import { testPaper } from "../testPaper.setup";
import {
  areSoundLists,
  isSha256,
  MAX_PAPER_BYTES,
  MAX_PAPER_PAGES,
  REAL_PAPERS,
  type SignPaper,
  TEST_PAPERS,
} from "./signPapers";

const print = (digit: string) => digit.repeat(64);
/** A made-up entry. */
const paper = (change: Partial<SignPaper> = {}): SignPaper => ({
  original: print("a"),
  cleaned: print("b"),
  bytes: 1,
  pages: 1,
  ...change,
});
const other = paper({ original: print("c"), cleaned: print("d") });

describe("a list of papers", () => {
  test("is sound when empty, with one paper and with two", () => {
    expect(areSoundLists([], [])).toBe(true);
    expect(areSoundLists([paper()], [])).toBe(true);
    expect(areSoundLists([], [paper()])).toBe(true);
    expect(areSoundLists([paper(), other], [])).toBe(true);
    expect(areSoundLists([paper()], [other])).toBe(true);
  });

  test.each([
    ["empty", ""],
    ["one character short", "a".repeat(63)],
    ["one character long", "a".repeat(65)],
    ["in capitals", "A".repeat(64)],
    ["not hex", "g".repeat(64)],
    ["with a space before it", ` ${"a".repeat(63)}`],
    ["with a line break after it", `${"a".repeat(64)}\n`],
    ["base64, as storage may give it", `${"a".repeat(43)}=`],
  ])("a SHA-256 that is %s is refused in either place", (_, bad) => {
    expect(isSha256(bad)).toBe(false);
    for (const entry of [paper({ original: bad }), paper({ cleaned: bad })]) {
      expect(areSoundLists([entry], [])).toBe(false);
      expect(areSoundLists([], [entry])).toBe(false);
    }
  });

  test.each<[string, SignPaper]>([
    ["the same paper", paper()],
    ["the same original", { ...other, original: paper().original }],
    ["the same cleaned file", { ...other, cleaned: paper().cleaned }],
    ["an original that is a cleaned file", { ...other, original: print("b") }],
    ["a cleaned file that is an original", { ...other, cleaned: print("a") }],
  ])("no two entries may share a SHA-256: %s", (_, second) => {
    expect(areSoundLists([paper(), second], [])).toBe(false);
    expect(areSoundLists([], [paper(), second])).toBe(false);
    // Nor one entry in each list.
    expect(areSoundLists([paper()], [second])).toBe(false);
  });

  test("a cleaned file is never its own original", () => {
    const same = paper({ original: print("b") });
    expect(areSoundLists([same], [])).toBe(false);
    expect(areSoundLists([], [same])).toBe(false);
  });

  test.each<[keyof SignPaper, number]>([
    ["bytes", 4_194_304],
    ["pages", 150],
  ])("%s: up to %i, a whole number above 0", (field, most) => {
    const sound = (value: number) =>
      areSoundLists([paper({ [field]: value })], []);
    expect(sound(most)).toBe(true);
    expect(sound(most + 1)).toBe(false);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(sound(bad), String(bad)).toBe(false);
    }
    expect({ bytes: MAX_PAPER_BYTES, pages: MAX_PAPER_PAGES }).toHaveProperty(
      field,
      most,
    );
  });
});

describe("the lists as they are", () => {
  test("can be used, also with the real one emptied or one paper longer", () => {
    expect(areSoundLists(REAL_PAPERS, TEST_PAPERS)).toBe(true);
    expect(areSoundLists([], TEST_PAPERS)).toBe(true);
    expect(areSoundLists([...REAL_PAPERS, paper()], TEST_PAPERS)).toBe(true);
  });

  test("each test paper is a file `testPaper` makes", async () => {
    const made = [
      ["one", 2],
      ["two", 3],
    ] as const;
    const entries = await Promise.all(
      made.map(async ([name, pages]) => {
        const file = testPaper(name, pages);
        const pdf = await PDFDocument.load(file, {
          parseSpeed: ParseSpeeds.Fastest,
        });
        return {
          original: await sha256Hex(
            testPaper(`${name}, original`, pages).buffer,
          ),
          cleaned: await sha256Hex(file.buffer),
          bytes: file.byteLength,
          pages: pdf.getPageCount(),
        };
      }),
    );
    expect(TEST_PAPERS).toEqual(entries);
  });
});

/** The backend's own code and the site's, without tests and what only they use. */
const sources = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>(
      [
        "../**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "../../src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
      ],
      // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
      {
        query: "?raw",
        import: "default",
        eager: true,
        exhaustive: true,
      } as { query: "?raw"; import: "default"; eager: true },
    ),
  ).filter(([file]) => !/\.(test|setup)\.tsx?$/.test(file)),
);
const filesNaming = (word: string) =>
  Object.keys(sources)
    .filter((file) => sources[file]?.includes(word))
    .sort();

describe("nothing loads a paper or gives one out", () => {
  test("only the cleanup looks at drafts, and only whether there is one", () => {
    expect(filesNaming("signDrafts")).toEqual([
      "../schema.ts",
      "../uploads.ts",
    ]);
    const uploads = sources["../uploads.ts"] ?? "";
    expect(uploads.match(/.*\bdraft\b.*/g)?.map((l) => l.trim())).toEqual([
      "const draft = await ctx.db",
      "if (paper || signed || draft) inUse.add(_id);",
    ]);
    expect(uploads).not.toMatch(/\b(insert|patch|replace)\b/);
  });

  test("nothing adds a record of a try or reads the lists", () => {
    expect(filesNaming("signLoads")).toEqual(["../schema.ts"]);
    const lists = ["./signPapers.ts"];
    expect(filesNaming("REAL_PAPERS")).toEqual(lists);
    expect(filesNaming("TEST_PAPERS")).toEqual(lists);
  });
});

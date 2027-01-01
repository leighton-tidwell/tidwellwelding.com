import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, test } from "vitest";
import { demoAgreement, words } from "../../local/demo-agreement.mjs";
import { sha256Hex } from "../auth";
import { BIGGEST, testPaper, testWords } from "../testPaper.setup";
import { wordsSha256 } from "./paperWords";
import {
  areSoundLists,
  isSha256,
  MAX_PAPER_BYTES,
  MAX_PAPER_PAGES,
  MAX_REAL_PAPER_BYTES,
  MAX_REAL_PAPER_PAGES,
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
  words: print("e"),
  ...change,
});
const other = paper({
  original: print("c"),
  cleaned: print("d"),
  words: print("f"),
});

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
  ])("a SHA-256 that is %s is refused in all three places", (_, bad) => {
    expect(isSha256(bad)).toBe(false);
    for (const place of ["original", "cleaned", "words"]) {
      const entry = paper({ [place]: bad });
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
    ["the same words", { ...other, words: paper().words }],
  ])(
    "no two entries may share a SHA-256, of a file or of words: %s",
    (_, second) => {
      expect(areSoundLists([paper(), second], [])).toBe(false);
      expect(areSoundLists([], [paper(), second])).toBe(false);
      // Nor one entry in each list.
      expect(areSoundLists([paper()], [second])).toBe(false);
    },
  );

  test("a cleaned file is never its own original", () => {
    const same = paper({ original: print("b") });
    expect(areSoundLists([same], [])).toBe(false);
    expect(areSoundLists([], [same])).toBe(false);
  });

  const oneReal = (entry: SignPaper) => areSoundLists([entry], []);
  const oneTest = (entry: SignPaper) => areSoundLists([], [entry]);
  test.each<[string, number, number, typeof oneReal]>([
    ["bytes", 4_194_304, MAX_PAPER_BYTES, oneTest],
    ["pages", 150, MAX_PAPER_PAGES, oneTest],
    ["bytes of a real paper", 131_072, MAX_REAL_PAPER_BYTES, oneReal],
    ["pages of a real paper", 10, MAX_REAL_PAPER_PAGES, oneReal],
  ])("%s: up to %i, a whole number above 0", (name, most, named, isSound) => {
    const field = name.startsWith("bytes") ? "bytes" : "pages";
    const sound = (value: number) => isSound(paper({ [field]: value }));
    expect(sound(most)).toBe(true);
    expect(sound(most + 1)).toBe(false);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(sound(bad), String(bad)).toBe(false);
    }
    expect(named).toBe(most);
  });

  test("one real paper over a limit makes both lists useless", () => {
    const big = { bytes: 4_194_304, pages: 150 };
    expect(areSoundLists([other], [paper(big)])).toBe(true);
    for (const change of [{ bytes: 131_073 }, { pages: 11 }]) {
      const over = { ...other, ...change };
      expect(areSoundLists([over], [paper()])).toBe(false);
      expect(areSoundLists([paper(), over], [])).toBe(false);
    }
  });
});

describe("the lists as they are", () => {
  test("can be used, also with the real one emptied or one paper longer", () => {
    expect(areSoundLists(REAL_PAPERS, TEST_PAPERS)).toBe(true);
    expect(areSoundLists([], TEST_PAPERS)).toBe(true);
    expect(areSoundLists([...REAL_PAPERS, paper()], TEST_PAPERS)).toBe(true);
  });

  test("each test paper matches its file and words", async () => {
    const made = [
      ["one", 2],
      ["two", 3],
      [BIGGEST, 1],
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
          words: await wordsSha256(testWords(name)),
        };
      }),
    );
    const demo = await demoAgreement();
    entries.push({
      original: await sha256Hex(
        new Uint8Array(await demoAgreement(true)).buffer,
      ),
      cleaned: await sha256Hex(new Uint8Array(demo).buffer),
      bytes: demo.byteLength,
      pages: (await PDFDocument.load(demo)).getPageCount(),
      words: await wordsSha256(words),
    });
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

describe("only the job in paperLoading.ts loads a paper, and only paperLook.ts gives one out", () => {
  const job = sources["../paperLoading.ts"] ?? "";

  // That ../paperWithdrawing.ts writes none is in the next block.
  test("only the job and uploading write drafts, one helper reads them to show, and the cleanup only sees whether there is one", () => {
    expect(filesNaming("signDrafts")).toEqual([
      "../paperLoading.ts",
      "../paperUpload.ts",
      "../paperWithdrawing.ts",
      "../schema.ts",
      "../uploads.ts",
      "./paperDrafts.ts",
    ]);
    expect(sources["./paperDrafts.ts"]).not.toMatch(
      /\b(insert|patch|replace|delete|storage)\b|db\[/,
    );
    const uploads = sources["../uploads.ts"] ?? "";
    expect(uploads.match(/.*\bdraft\b.*/g)?.map((l) => l.trim())).toEqual([
      "const draft = await ctx.db",
      "if (paper || signed || draft) inUse.add(_id);",
    ]);
    expect(uploads).not.toMatch(/\b(insert|patch|replace)\b/);
  });

  test("only the job adds a record of a try, and only the jobs and one helper read the lists", () => {
    expect(filesNaming("signLoads")).toEqual([
      "../paperLoading.ts",
      "../schema.ts",
    ]);
    const lists = ["../paperLoading.ts", "./paperJobs.ts", "./signPapers.ts"];
    expect(filesNaming("REAL_PAPERS")).toEqual(lists);
    expect(filesNaming("TEST_PAPERS")).toEqual(lists);
    expect(filesNaming("listedPaper(")).toEqual([
      "./paperDrafts.ts",
      "./paperJobs.ts",
    ]);
  });

  test("no other backend code names the job", () => {
    expect(filesNaming("loadPaper")).toEqual(["../paperLoading.ts"]);
    expect(filesNaming("paperLoading")).toEqual([
      "../_generated/api.d.ts",
      "../schema.ts",
    ]);
    // Only looking and publishing ask for a draft, or for the sample of one.
    // onboardingCatalog.ts names the type of one, to save it as a task.
    expect(filesNaming("paperDrafts")).toEqual([
      "../_generated/api.d.ts",
      "../paperLook.ts",
      "../paperPublishing.ts",
      "./onboardingCatalog.ts",
    ]);
    expect(filesNaming("paperSample")).toEqual([
      "../_generated/api.d.ts",
      "../paperLook.ts",
      "../paperPublishing.ts",
    ]);
  });

  test("only the sample gets the band that says it is one, after the copy is made", () => {
    // Cleaning a file makes one too, and throws it away. The rules for uploads
    // only read drawing code in the same way.
    expect(filesNaming("sample-band")).toEqual([
      "../../src/lib/signed-pdf/clean-original.ts",
      "../../src/lib/signed-pdf/drawing-code.ts",
      "../paperSample.ts",
    ]);
    // Only the rules for uploads clean one. A comment about the limits names it.
    expect(filesNaming("clean-original")).toEqual([
      "../../src/lib/signed-pdf/limits.ts",
      "../../src/lib/signed-pdf/upload-rules.ts",
    ]);
    // A comment in the schema names it.
    expect(filesNaming("upload-rules")).toEqual([
      "../paperCleaning.ts",
      "../schema.ts",
    ]);
    expect(
      sources["../paperSample.ts"]?.match(/await (finish|add)\w+/g),
    ).toEqual(["await finishSignedPdf", "await addSampleBand"]);
  });

  test("showing a paper adds one look and does nothing else, and the sample is saved nowhere", () => {
    // Publishing reads them. That it writes nothing itself is held below.
    expect(filesNaming("signLooks")).toEqual([
      "../paperLook.ts",
      "../paperPublishing.ts",
      "../schema.ts",
    ]);
    const look = sources["../paperLook.ts"] ?? "";
    const parts = look.split('ctx.db.insert("signLooks", ');
    expect(parts).toHaveLength(2);
    for (const code of [parts.join(""), sources["../paperSample.ts"]]) {
      expect(code).not.toMatch(
        /\b(insert|patch|replace|delete|store|getUrl|generateUploadUrl)\b|db\[|storage\[|\b(console|scheduler|fetch)\b/,
      );
    }
  });

  test("publishing saves nothing itself, and only it has the one function that does", () => {
    const publishing = sources["../paperPublishing.ts"] ?? "";
    expect(publishing.match(/\bmakePaperTask\(/g)).toHaveLength(1);
    expect(publishing).not.toMatch(
      /\b(insert|patch|replace|delete|storage|getUrl|generateUploadUrl)\b|db\[|\b(console|scheduler|fetch)\b/,
    );
    // The schema names it in comments.
    expect(filesNaming("makePaperTask")).toEqual([
      "../paperPublishing.ts",
      "../schema.ts",
      "./onboardingCatalog.ts",
    ]);
  });

  test("the job adds one draft and one record, moves a draft to a new file, removes only the file it just stored, and does nothing else", () => {
    let rest = job;
    for (const form of [
      'ctx.db.insert("signDrafts", ',
      'ctx.db.insert("signLoads", ',
      "ctx.db.patch(draft._id, { storageId })",
      "ctx.storage.store(",
      "ctx.storage.delete(storageId)",
    ]) {
      const parts = rest.split(form);
      expect(parts, form).toHaveLength(2);
      rest = parts.join("");
    }
    expect(rest).not.toMatch(
      /\b(insert|patch|replace|delete|store|getUrl|generateUploadUrl)\b|db\[|storage\[/,
    );
    expect(rest).not.toMatch(
      /\b(console|scheduler|fetch|run(Query|Mutation|Action))\b/,
    );
    // `storageId` is an argument of `problemWith`, and the file just stored.
    expect(job.match(/\b(const|let|var) storageId\b.*/g)).toEqual([
      "const storageId = await ctx.storage.store(",
    ]);
    // Nor does the other code that reads a draft's file.
    expect(sources["../paperSample.ts"]?.match(/ctx\.\w+\.\w+/g)).toEqual([
      "ctx.storage.get",
    ]);
  });
});

describe("only the job in paperWithdrawing.ts withdraws a paper, and nothing undoes it", () => {
  const job = sources["../paperWithdrawing.ts"] ?? "";

  test("only the job writes a withdrawal, and one helper reads it", () => {
    expect(filesNaming("signWithdrawals")).toEqual([
      "../paperWithdrawing.ts",
      "../schema.ts",
      "./growOnly.ts",
      "./paperJobs.ts",
    ]);
    expect(sources["./paperJobs.ts"]).not.toMatch(
      /\b(insert|patch|replace|delete)\b|db\[/,
    );
    expect(filesNaming("signWithdrawTries")).toEqual([
      "../paperWithdrawing.ts",
      "../schema.ts",
    ]);
  });

  test("loading, showing, publishing, bringing back, filling lists, giving, opening, signing, a starter key and reading a file all ask that helper", () => {
    // Showing and publishing ask it about the paper itself in paperDrafts.ts.
    expect(filesNaming("isWithdrawn(")).toEqual([
      "../onboarding.ts",
      "../paperLoading.ts",
      "../paperPublishing.ts",
      "../paperUpload.ts",
      "../paperWithdrawing.ts",
      "../starterTasks.ts",
      "./fileAttempts.ts",
      "./onboardingAssign.ts",
      "./onboardingUsualLists.ts",
      "./paperDrafts.ts",
      "./paperJobs.ts",
      "./signing.ts",
    ]);
    // `isWithdrawn` asks this one. paperState.ts shows the day, and stops
    // offering to bring the document back.
    expect(filesNaming("withdrawnAt(")).toEqual([
      "../paperState.ts",
      "./paperJobs.ts",
    ]);
  });

  test("no other backend code names the job", () => {
    expect(filesNaming("withdrawPaper")).toEqual(["../paperWithdrawing.ts"]);
    expect(filesNaming("paperWithdrawing")).toEqual([
      "../_generated/api.d.ts",
      "../schema.ts",
    ]);
  });

  test("the withdrawing job adds one withdrawal and one record, and does nothing else", () => {
    let rest = job;
    for (const form of [
      'ctx.db.insert("signWithdrawals", ',
      'ctx.db.insert("signWithdrawTries", ',
    ]) {
      const parts = rest.split(form);
      expect(parts, form).toHaveLength(2);
      rest = parts.join("");
    }
    expect(rest).not.toMatch(
      /\b(insert|patch|replace|delete|storage|getUrl|generateUploadUrl)\b|db\[/,
    );
    expect(rest).not.toMatch(
      /\b(console|scheduler|fetch|run(Query|Mutation|Action))\b/,
    );
  });
});

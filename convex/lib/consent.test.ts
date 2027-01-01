import { describe, expect, test } from "vitest";
import * as consent from "./consent";

const { checkedWording, currentWording, refuseDraft } = consent;

const DRAFT = {
  data: "The wording to agree to before signing is still a draft. Ask the office for paper.",
};

test("version 2 is exactly the expected wording, character for character", async () => {
  // From `shasum -a 256`, not from our own code.
  const sha256 =
    "ccf86011f964dc0df9faf49238b989b4e4155bca0c93d1b3bbbd07bfd4452af6";
  expect(await currentWording()).toMatchObject({ version: "2", sha256 });
});

test("the current wording counts as checked, whatever is passed in", async () => {
  const current = await currentWording();
  expect(await checkedWording()).toEqual(current);
  // @ts-expect-error It takes no arguments.
  expect(await checkedWording(TEXT, MARK)).toEqual(current);
  // @ts-expect-error It takes no arguments.
  expect(await checkedWording(TEXT, null)).toEqual(current);
});

const TEXT = {
  version: "test-1",
  wording:
    "TEST WORDING, not for real use. I agree to sign the “Exámple” papers here.",
};
const MARK = {
  version: "test-1",
  date: "2027-03-15",
  // From `shasum -a 256`, not from our own code.
  sha256: "091017f310d6fea6ca744c3c9c7efe70f58f08874767317190159654e3ab31a0",
  checkedBy: "Wanda Exámple",
};

describe("refuseDraft", () => {
  test("a wording with its own full mark passes", async () => {
    const { sha256 } = MARK;
    expect(await refuseDraft(TEXT, MARK)).toEqual({ ...TEXT, sha256 });
  });

  const changed = { ...TEXT, wording: TEXT.wording.replace("agree", "agree ") };
  test.each([
    ["no mark", TEXT, null],
    ["one character more, with the old mark", changed, MARK],
    ["another version, with the old mark", { ...TEXT, version: "2" }, MARK],
    ...["", " "].map((version): [string, typeof TEXT, object] => [
      `version "${version}", in the mark too`,
      { ...TEXT, version },
      { ...MARK, version },
    ]),
    ...Object.keys(MARK).flatMap((part): [string, typeof TEXT, object][] => [
      [`a mark with ${part} empty`, TEXT, { ...MARK, [part]: "" }],
      [`a mark with ${part} blank`, TEXT, { ...MARK, [part]: " " }],
      [`a mark without ${part}`, TEXT, { ...MARK, [part]: undefined }],
    ]),
  ])("a draft is refused: %s", async (_, text, mark) => {
    await expect(refuseDraft(text, mark)).rejects.toMatchObject(DRAFT);
  });

  // Anywhere else it could be given a mark that nobody made.
  test("only consent.ts and this test use it", () => {
    const sources = import.meta.glob<string>(
      [
        "../../**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        // Installed, built or written by a run. Git leaves these out too.
        "!../../{node_modules,.next,.open-next,.wrangler,out,build,coverage,test-results,playwright-report}/**",
        // Whole other copies of this repo.
        "!../../.claude/worktrees/**",
      ],
      // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
      {
        query: "?raw",
        import: "default",
        eager: true,
        exhaustive: true,
      } as { query: "?raw"; import: "default"; eager: true },
    );
    const naming = (word: RegExp) =>
      Object.keys(sources)
        .filter((file) => sources[file]?.match(word))
        .sort();
    // The glob leaves out this file itself.
    expect(naming(/refuseDraft/)).toEqual(["./consent.ts"]);
    // Nor can another file reach it without its name, through the whole module.
    const path = /\/consent(\.js|\.ts)?["'`]/g;
    expect(naming(path)).toEqual([
      // The deploy check, the local test wording and their test.
      "../../scripts/check-consent-wording.mjs",
      "../../scripts/consent-wording.test.ts",
      "../../scripts/test-wording.mjs",
      // The cleaning, run by hand: how long the wording makes the signature pages.
      "../../src/lib/signed-pdf/clean-original.test.ts",
      "../../src/lib/signed-pdf/clean-original.ts",
      "../_generated/api.d.ts",
      "../lockGate.test.ts",
      "../paperPublishing.test.ts",
      "../paperPublishing.ts",
      "../paperSample.ts",
      "../paperTurn.test.ts",
      "../papersSign.test.ts",
      "../signing.ts",
      "../taxForms.test.ts",
      "../taxForms.ts",
      "../testing.setup.ts",
      "./paperTrial.ts",
      "./readyToSign.test.ts",
      "./signing.ts",
    ]);
    const signing = sources["../signing.ts"] ?? "";
    expect(signing.match(path)).toHaveLength(1);
    expect(signing).toContain(
      'import { currentWording } from "./lib/consent";',
    );
    const saving = sources["./signing.ts"] ?? "";
    expect(saving.match(path)).toHaveLength(1);
    expect(saving).toContain('import { checkedWording } from "./consent";');
    // Without arguments: only the wording in consent.ts, with its own mark.
    // Before a signature, and again when it is saved.
    expect(saving.match(/checkedWording\(.*/g)).toEqual([
      "checkedWording();",
      "checkedWording();",
    ]);
    // Publishing takes the checked one too, and never the draft.
    const publishing = sources["../paperPublishing.ts"] ?? "";
    expect(publishing.match(path)).toHaveLength(1);
    expect(publishing).toContain(
      'import { checkedWording } from "./lib/consent";',
    );
    expect(publishing.match(/checkedWording\(.*/g)).toEqual([
      "checkedWording();",
    ]);
    // A W-9 too.
    const taxForms = sources["../taxForms.ts"] ?? "";
    expect(taxForms.match(path)).toHaveLength(1);
    expect(taxForms).toContain(
      'import { checkedWording } from "./lib/consent";',
    );
    expect(taxForms.match(/checkedWording\(.*/g)).toEqual([
      "checkedWording().catch(() => null);",
    ]);
  });
});

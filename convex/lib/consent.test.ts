import { describe, expect, test } from "vitest";
import * as consent from "./consent";

const { checkedWording, currentWording, refuseDraft } = consent;

const DRAFT = {
  data: "The wording to agree to before signing is still a draft. Ask the office for paper.",
};

test("version 1 is exactly the expected wording, character for character", async () => {
  // From `shasum -a 256`, not from our own code.
  const sha256 =
    "e762af3a17164efe8ae7e0a872a5e837e09ec6fbc106c230f1938ed8936cf969";
  expect(await currentWording()).toMatchObject({ version: "1", sha256 });
});

test("the real wording is a draft, whatever is passed in", async () => {
  await expect(checkedWording()).rejects.toMatchObject(DRAFT);
  // Fits as the wording and as its mark, in either place.
  const mark = { ...MARK, ...(await currentWording()) };
  // @ts-expect-error It takes no arguments.
  await expect(checkedWording(mark, mark)).rejects.toMatchObject(DRAFT);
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
        "../../*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
        "../../{convex,src,local,scripts,tax,tests}/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
      ],
      { query: "?raw", import: "default", eager: true },
    );
    const naming = (word: RegExp) =>
      Object.keys(sources)
        .filter((file) => word.test(sources[file] ?? ""))
        .sort();
    // The glob leaves out this file itself.
    expect(naming(/refuseDraft/)).toEqual(["./consent.ts"]);
    // Nor can another file reach it without its name, through the whole module.
    // The scripts put in the test wording and check the real one before a deploy.
    expect(naming(/(lib|["'`]\.{1,2})\/consent(\.js|\.ts)?["'`]/)).toEqual([
      "../../scripts/check-consent-wording.mjs",
      "../../scripts/consent-wording.test.ts",
      "../../scripts/test-wording.mjs",
      "../_generated/api.d.ts",
      "../signing.ts",
    ]);
    expect(sources["../signing.ts"]).toContain(
      'import { currentWording } from "./lib/consent";',
    );
  });
});

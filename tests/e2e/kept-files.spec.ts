import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Doc } from "../../convex/_generated/dataModel";
import { testPaper, testWords } from "../../convex/testPaper.setup";
import { loadSignPaper } from "../../scripts/lib/load-sign-paper.mjs";
import { convexRun, isLocalBackend, localRows } from "./convex-run";

/**
 * @live: the cleanup of refused uploads keeps the file of a loaded paper. It
 * runs against the local stack, where the paper, the file and the cleanup are
 * the real ones.
 */
test.describe.configure({ timeout: 120_000 });

type StoredFile = { _id: string; _creationTime: number };
const storedFiles = () => localRows<StoredFile>("_storage");

/** A file nothing holds, sent the way the quote form sends one. */
async function upload(): Promise<string> {
  const url = convexRun("uploads:generateUploadUrl", {
    sessionId: `kept-files-${Date.now()}`,
  });
  const response = await fetch(String(url), { method: "POST", body: "TEST" });
  if (!response.ok) throw new Error(`upload failed (${response.status})`);
  return (await response.json()).storageId;
}

test(
  "a cleanup leaves a loaded paper's file and deletes the one next to it",
  {
    tag: "@live",
  },
  async ({ browserName: _browser }, testInfo) => {
    if (!isLocalBackend()) throw new Error("This is for a local backend only.");
    const bytes = testPaper("one", 2);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const path = testInfo.outputPath("paper.pdf");
    await writeFile(path, bytes);
    const wordsPath = testInfo.outputPath("words.json");
    await writeFile(wordsPath, JSON.stringify(testWords("one")));
    const answer = await loadSignPaper({
      site: process.env.CONVEX_SELF_HOSTED_URL ?? "",
      key: process.env.CONVEX_SELF_HOSTED_ADMIN_KEY ?? "",
      path,
      wordsPath,
      sha256,
      // The same in every run, or a paper that is there already is refused.
      yesOn: "2026-12-01",
      typedName: "Test",
      storeLostFileAgain: false,
    });
    expect(answer).toBe("accepted");
    const paper = localRows<Doc<"signDrafts">>("signDrafts").find(
      (draft) => draft.sha256 === sha256,
    )?.storageId;
    const loose = await upload();
    const before = storedFiles();
    // Compared here, so no failure shows an id.
    const has = (files: StoredFile[], id?: string) =>
      files.some(({ _id }) => _id === id);
    expect(has(before, paper), "the paper's file is stored").toBe(true);
    expect(has(before, loose), "the other file is stored").toBe(true);

    // The cleanup leaves every file over an hour old, so on a stack that loaded
    // this paper earlier the rest would pass whatever holds the file.
    const madeAt = before.find(({ _id }) => _id === paper)?._creationTime ?? 0;
    test.skip(
      !process.env.CI && madeAt < Date.now() - 55 * 60_000,
      "This stack loaded the paper too long ago. Run it on a new one.",
    );

    convexRun("uploads:discardFiles", {
      storageIds: [paper, loose],
    });
    const after = storedFiles();
    expect(has(after, loose), "the other file is gone").toBe(false);
    expect(has(after, paper), "the paper's file is still there").toBe(true);
  },
);

import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, type TestInfo, test } from "@playwright/test";
import type { Doc } from "../../convex/_generated/dataModel";
import { BIGGEST, testPaper, testWords } from "../../convex/testPaper.setup";
import { loadSignPaper } from "../../scripts/lib/load-sign-paper.mjs";
import { isLocalBackend, localRows } from "./convex-run";

/**
 * @live: loads made-up papers on the local stack, with the function that
 * scripts/load-sign-paper.mjs calls. It also holds when an earlier run already
 * loaded them.
 */
test.describe.configure({ timeout: 120_000 });

const site = process.env.CONVEX_SELF_HOSTED_URL ?? "";
const key = process.env.CONVEX_SELF_HOSTED_ADMIN_KEY ?? "";

/** Loads one paper this many times at the same moment. */
async function load(name: string, pages: number, times: number, to: TestInfo) {
  if (!isLocalBackend()) throw new Error("This is for a local backend only.");
  const bytes = testPaper(name, pages);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const path = to.outputPath(`${sha256}.pdf`);
  await writeFile(path, bytes);
  const wordsPath = to.outputPath(`${sha256}.json`);
  await writeFile(wordsPath, JSON.stringify(testWords(name)));
  const typedName = `Test ${Date.now()}`;
  const since = Date.now();
  const sent = {
    site,
    key,
    path,
    wordsPath,
    sha256,
    // The same in every run, or a paper that is there already is refused.
    yesOn: "2026-12-01",
    typedName,
    storeLostFileAgain: false,
  };
  const answers = await Promise.all(
    Array.from({ length: times }, () => loadSignPaper(sent)),
  );
  to.annotations.push({
    type: "time",
    description: `${times} at once, ${bytes.byteLength} bytes: ${Date.now() - since} ms`,
  });
  return { answers, sha256, typedName, since };
}

/** The paper's one draft, how many files are the same as its file, and what the
 * tries under this name ended with. Compared here, so no failure shows a row. */
function saved(sha256: string, typedName: string) {
  const drafts = localRows<Doc<"signDrafts">>("signDrafts").filter(
    (draft) => draft.sha256 === sha256,
  );
  const files = localRows<{ _id: string; sha256: string; size: number }>(
    "_storage",
  );
  const file = files.find(({ _id }) => _id === drafts[0]?.storageId);
  return {
    drafts: drafts.length,
    files: files.filter((other) => other.sha256 === file?.sha256).length,
    size: file?.size,
    reasons: localRows<Doc<"signLoads">>("signLoads")
      .filter((row) => row.typedName === typedName && row.sha256 === sha256)
      .map(({ reason }) => reason),
  };
}

/** What the backend says each run of the job took. */
async function usage(since: number): Promise<string[]> {
  const response = await fetch(`${site}/api/stream_function_logs?cursor=0`, {
    headers: { Authorization: `Convex ${key}` },
  });
  const { entries } = (await response.json()) as {
    entries: {
      kind: string;
      identifier?: string;
      timestamp: number;
      executionTime?: number;
      usageStats?: { memoryUsedMb?: number };
    }[];
  };
  return entries
    .filter(
      ({ kind, identifier, timestamp }) =>
        kind === "Completion" &&
        identifier?.startsWith("paperLoading") &&
        timestamp * 1000 >= since - 1000,
    )
    .map(
      ({ executionTime, usageStats }) =>
        `${executionTime} s, ${usageStats?.memoryUsedMb} MB`,
    );
}

test.describe("loading a paper", { tag: "@live" }, () => {
  test("one of 4 MiB is loaded", async ({
    browserName: _browser,
  }, testInfo) => {
    const { answers, sha256, typedName, since } = await load(
      BIGGEST,
      1,
      1,
      testInfo,
    );
    expect(answers).toEqual(["accepted"]);
    const { reasons, ...rest } = saved(sha256, typedName);
    expect(rest).toEqual({ drafts: 1, files: 1, size: 4_194_304 });
    expect(reasons).toHaveLength(1);
    for (const description of await usage(since)) {
      testInfo.annotations.push({ type: "job", description });
    }
  });

  test("the same one twice at the same moment is stored once", async ({
    browserName: _browser,
  }, testInfo) => {
    const { answers, sha256, typedName } = await load("two", 3, 2, testInfo);
    expect(answers).toEqual(["accepted", "accepted"]);
    const { reasons, ...rest } = saved(sha256, typedName);
    expect(rest).toEqual({ drafts: 1, files: 1, size: 510 });
    // On a backend that had it already, neither of them stored it.
    expect(reasons).toHaveLength(2);
    expect(reasons).toContain("already there");
  });
});

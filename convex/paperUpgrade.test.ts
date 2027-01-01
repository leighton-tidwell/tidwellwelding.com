// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { sha256Hex } from "./auth";
import { currentWording } from "./lib/consent";
import { dayAt } from "./lib/paperWords";
// Loaded here because their first load never ends once the timers are fake.
import "./paperCleaning";
import "./signedCopyPdf";
import { approvedConsent, person, saveDocument, setup } from "./testing.setup";
import { testPaper, testWords } from "./testPaper.setup";

const PASSWORD = "a-long-enough-password";
const NOW = Date.UTC(2027, 0, 11, 15);
const file = testPaper("one", 2);
const pages = 2;
const words = testWords("first");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("a document that was loaded and published before there were uploads is still given, opened, signed and copied beside one", async () => {
  const t = setup();
  const owner = await person(t, "owner");
  const worker = await person(t, "employee");
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
  const sha256 = await sha256Hex(file.buffer);
  const bytes = file.byteLength;

  // The rows that loading and publishing saved until then.
  const taskId = await t.run(async (ctx) => {
    await ctx.db.patch(worker.id, { workType: "contractor" });
    const storageId = await ctx.storage.store(new Blob([file]));
    await ctx.db.insert("signDrafts", {
      ...{ storageId, sha256, bytes, pages, words },
      ...{ ownerId: owner.id, loadedAt: NOW, yesOn: "2027-01-10" },
    });
    const { title, audience, editionDate, ...said } = words;
    const id = await saveDocument(ctx, owner.id, {
      ...{ title, audience, kind: "sign" },
      files: { bucket: "signing", file: { key: storageId, sha256, bytes } },
    });
    const versionId = (await ctx.db.get(id))?.currentVersion;
    const day = dayAt(editionDate);
    if (!versionId || day === undefined) throw new Error("not saved");
    await ctx.db.insert("signVersions", {
      ...{ versionId, ...said, editionDate: day, pages },
      ...(await approvedConsent()),
    });
    return id;
  });

  const { token } = owner;
  const uploaded = await t.action(api.paperUpload.upload, {
    ...{ token, attempt: "attempt-1", words: testWords("second") },
    file: testPaper("two", 3).buffer,
  });
  expect(uploaded.result).toBe("saved");

  const given = { token, userId: worker.id, taskId, password: PASSWORD };
  expect(await t.mutation(api.paperGiving.give, given)).toMatchObject({
    result: "given",
  });
  const assignment = await t.run((ctx) =>
    ctx.db.query("onboardingAssignments").first(),
  );
  if (!assignment) throw new Error("not given");
  const mine = { token: worker.token, assignmentId: assignment._id };
  const opened = await t.action(api.papers.open, mine);
  expect(new Uint8Array(opened.file)).toEqual(file);

  // From here the copy's job waits for this clock.
  const now = Date.now() + 1000;
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now });
  await t.mutation(api.signing.confirmPassword, {
    ...{ ...mine, password: PASSWORD },
  });
  const { version, wording } = await currentWording();
  await t.action(api.papers.sign, {
    ...{ ...mine, typedName: "Wanda Example", shownSha256: sha256 },
    ...{ act: words.act, statementSha256: await sha256Hex(words.statement) },
    ...{ consentVersion: version, consentSha256: await sha256Hex(wording) },
  });
  // The copy's own steps are each due a few milliseconds after the last.
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(1000);
    await t.finishInProgressScheduledFunctions();
  }
  const copy = await t.action(api.papers.openSigned, mine);
  if (copy.state !== "ready") throw new Error(copy.state);
  // The signature pages come after the document itself.
  expect(new Uint8Array(copy.file).slice(0, bytes)).toEqual(file);
  expect(copy.file.byteLength).toBeGreaterThan(bytes);
});

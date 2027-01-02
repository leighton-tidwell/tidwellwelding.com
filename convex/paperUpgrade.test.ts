// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { currentWording } from "./lib/consent";
import { dayAt } from "./lib/paperWords";
// Loaded here because their first load never ends once the timers are fake.
import "./paperCleaning";
import "./paperSample";
import "./signedCopyPdf";
import {
  approvedConsent,
  person,
  saveDocument,
  setup,
  type T,
} from "./testing.setup";
import { testPaper, testWords } from "./testPaper.setup";

const PASSWORD = "a-long-enough-password";
const NOW = Date.UTC(2027, 0, 11, 15);
const WITHDRAWN = { data: expect.stringContaining("was withdrawn") };
const file = testPaper("one", 2);
const words = testWords("first");
const otherWords = testWords("second");

let t: T;
let owner: Worker;
let token: string;
let sha256: string;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  t = setup();
  owner = await person(t, "owner");
  token = owner.token;
  sha256 = await sha256Hex(file.buffer);
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** The rows that loading and publishing saved before there were uploads. */
const publishedBefore = () =>
  t.run(async (ctx) => {
    const ownerId = (await ctx.db.query("adminUsers").first())?._id;
    if (!ownerId) throw new Error("no owner");
    const [bytes, pages] = [file.byteLength, 2];
    const storageId = await ctx.storage.store(new Blob([file]));
    await ctx.db.insert("signDrafts", {
      ...{ storageId, sha256, bytes, pages, words },
      ...{ ownerId, loadedAt: NOW, yesOn: "2027-01-10" },
    });
    const { title, audience, editionDate, ...said } = words;
    const taskId = await saveDocument(ctx, ownerId, {
      ...{ title, audience, kind: "sign" },
      files: { bucket: "signing", file: { key: storageId, sha256, bytes } },
    });
    const versionId = (await ctx.db.get(taskId))?.currentVersion;
    const day = dayAt(editionDate);
    if (!versionId || day === undefined) throw new Error("not saved");
    await ctx.db.insert("signVersions", {
      ...{ versionId, ...said, editionDate: day, pages },
      ...(await approvedConsent()),
    });
    return { taskId, versionId };
  });

/** Any role can be a contractor's. */
async function contractor(role: "employee" | "hr" | "manager" | "developer") {
  const worker = await person(t, role);
  await t.run((ctx) => ctx.db.patch(worker.id, { workType: "contractor" }));
  return worker;
}
type Worker = Awaited<ReturnType<typeof contractor>>;
type TaskId = Id<"onboardingTasks">;
/** What the person sends about their task, once they were given it. */
async function give(worker: Worker, taskId: TaskId) {
  const given = { token, userId: worker.id, taskId, password: PASSWORD };
  const answer = await t.mutation(api.paperGiving.give, given);
  expect(answer).toMatchObject({ result: "given" });
  return await taskOf(worker, taskId);
}
const taskOf = (worker: Worker, taskId: TaskId) =>
  t.run(async (ctx) => {
    const assignment = await ctx.db
      .query("onboardingAssignments")
      .withIndex("by_user_task", (q) =>
        q.eq("userId", worker.id).eq("taskId", taskId),
      )
      .unique();
    if (!assignment) throw new Error("not given");
    return { token: worker.token, assignmentId: assignment._id };
  });
type Mine = Awaited<ReturnType<typeof give>>;
const open = async (mine: Mine) =>
  new Uint8Array((await t.action(api.papers.open, mine)).file);
const confirm = (mine: Mine) =>
  t.mutation(api.signing.confirmPassword, { ...mine, password: PASSWORD });
async function sign(mine: Mine, shownSha256 = sha256, said = words) {
  const { version, wording } = await currentWording();
  return await t.action(api.papers.sign, {
    ...{ ...mine, typedName: "Wanda Example", shownSha256, act: said.act },
    statementSha256: await sha256Hex(said.statement),
    ...{ consentVersion: version, consentSha256: await sha256Hex(wording) },
  });
}
/** From here a copy's job waits until `makeCopies`. */
function holdCopies() {
  const now = Date.now() + 1000;
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now });
}
async function makeCopies() {
  // The steps are each due a few milliseconds after the last.
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(1000);
    await t.finishInProgressScheduledFunctions();
  }
  const now = Date.now();
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date"], now });
}
async function copyOf(mine: Mine) {
  const copy = await t.action(api.papers.openSigned, mine);
  if (copy.state !== "ready") throw new Error(copy.state);
  return new Uint8Array(copy.file);
}

test.each(["owner", "developer"] as const)(
  "%s gives themselves the existing agreement, signs once and gets the copy",
  async (role) => {
    const { taskId } = await publishedBefore();
    const by = role === "owner" ? owner : await contractor("developer");
    await t.run((ctx) => ctx.db.patch(by.id, { workType: "contractor" }));
    token = by.token;
    const mine = await give(by, taskId);
    const row = await t.run((ctx) => ctx.db.get(mine.assignmentId));
    expect(row?.assignedBy).toBe(by.id);
    const log = await t.run((ctx) => ctx.db.query("auditLog").collect());
    expect(
      log.find((row) => row.action === "onboarding.assigned"),
    ).toMatchObject({
      actorId: by.id,
      targetId: by.id,
      after: { assignmentId: mine.assignmentId },
    });
    const state = await t.query(api.paperState.document, { token, taskId });
    expect(state?.holders[0]?.userId).toBe(by.id);
    expect(await open(mine)).toEqual(file);
    holdCopies();
    await confirm(mine);
    await sign(mine);
    await makeCopies();
    const copy = await copyOf(mine);
    expect(copy.slice(0, file.byteLength)).toEqual(file);
    expect(copy.byteLength).toBeGreaterThan(file.byteLength);
    await expect(give(by, taskId)).rejects.toThrow("only after it was closed");
  },
);

test("a deny stops giving and both opening and signing a self-given agreement", async () => {
  const { taskId } = await publishedBefore();
  const by = await contractor("developer");
  token = by.token;
  const mine = await give(by, taskId);
  await open(mine);
  await confirm(mine);
  await t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      userId: by.id,
      permission: "onboarding.give.anyone",
      effect: "deny",
      grantedBy: owner.id,
      reason: "Example",
      createdAt: NOW,
    }),
  );
  await expect(give(await contractor("employee"), taskId)).rejects.toThrow(
    "You do not have access",
  );
  await expect(open(mine)).rejects.toThrow("can't open or sign");
  await expect(sign(mine)).rejects.toThrow("can't open or sign");
});

test("a document from before there were uploads goes on beside an uploaded one, until it is withdrawn", async () => {
  // As it is now: one has signed it, and two have it open.
  const first = await publishedBefore();
  const anna = await contractor("employee");
  const ben = await contractor("hr");
  const cleo = await contractor("manager");
  const annas = await give(anna, first.taskId);
  const bens = await give(ben, first.taskId);
  // Given without the step that asks for a password.
  await t.run(async (ctx) => {
    const assignedBy = (await ctx.db.query("adminUsers").first())?._id;
    if (!assignedBy) throw new Error("no owner");
    await ctx.db.insert("onboardingAssignments", {
      ...{ userId: cleo.id, ...first, kind: "sign", order: 0, state: "open" },
      ...{ assignedBy, assignedAt: NOW },
    });
  });
  const cleos = await taskOf(cleo, first.taskId);
  expect(await open(annas)).toEqual(file);
  holdCopies();
  await confirm(annas);
  await sign(annas);
  await makeCopies();
  const annasCopy = await copyOf(annas);
  // The signature pages come after the document itself.
  expect(annasCopy.slice(0, file.byteLength)).toEqual(file);
  expect(annasCopy.byteLength).toBeGreaterThan(file.byteLength);

  // Another one is uploaded, looked at and published.
  const uploaded = await t.action(api.paperUpload.upload, {
    ...{ token, attempt: "attempt-1", words: otherWords },
    file: testPaper("two", 3).buffer,
  });
  if (uploaded.result !== "saved") throw new Error(uploaded.result);
  const seen = await t.action(api.paperLook.check, {
    ...{ token, sha256: uploaded.sha256 },
  });
  const { sampleSha256, wordsSha256 } = seen;
  const second = await t.action(api.paperPublishing.publish, {
    ...{ token, sha256: uploaded.sha256, sampleSha256, wordsSha256 },
    ...{ statementChecked: true, sampleChecked: true, password: PASSWORD },
  });
  if (second.result !== "published") throw new Error(second.result);

  // The first is signed once more, and withdrawn before that copy is made.
  expect(await open(bens)).toEqual(file);
  expect(await open(cleos)).toEqual(file);
  holdCopies();
  await confirm(bens);
  await confirm(cleos);
  await sign(bens);
  const withdrawal = { sha256, version: first.versionId };
  expect(
    await t.mutation(internal.paperWithdrawing.withdrawPaper, {
      ...{ ...withdrawal, typedName: "Wanda Example" },
    }),
  ).toEqual({ result: "accepted", openTasks: 1, signatures: 2 });
  await makeCopies();
  expect((await copyOf(bens)).slice(0, file.byteLength)).toEqual(file);
  expect(await copyOf(annas)).toEqual(annasCopy);

  // Whoever still has it open can go no further, whatever they did before.
  await expect(open(cleos)).rejects.toMatchObject(WITHDRAWN);
  await expect(confirm(cleos)).rejects.toMatchObject(WITHDRAWN);
  await expect(sign(cleos)).rejects.toMatchObject(WITHDRAWN);

  // The other one isn't touched by any of it.
  const other = await give(cleo, second.taskId);
  expect(await open(other)).toEqual(new Uint8Array(seen.file));
  holdCopies();
  await confirm(other);
  await sign(other, uploaded.sha256, otherWords);
  await makeCopies();
  const otherCopy = await copyOf(other);
  expect(otherCopy.slice(0, seen.file.byteLength)).toEqual(
    new Uint8Array(seen.file),
  );
});

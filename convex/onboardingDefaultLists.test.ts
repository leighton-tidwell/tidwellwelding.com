// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { demoAgreement, words } from "../local/demo-agreement.mjs";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { person, setup, type T } from "./testing.setup";

const clock = "How do I clock in and out?";
const approve = "How do I check and approve a week?";
const correct = "How do I fix someone’s time?";
const pay = "How and when you get paid";
const all = [
  "How do I quote a job for a company?",
  "How do I turn a quote into a paid invoice?",
  "How do I do a job for one person?",
  "How do I turn a website request into a quote?",
  "What do I do when plans change?",
  "How do I fix, hide or share something?",
  clock,
  approve,
  correct,
  "How do I write and send a proposal?",
  "How do I bill a job in steps?",
  "How do I archive a job and bring it back?",
];

let t: T;
let owner: Awaited<ReturnType<typeof person>>;
let paper: Id<"onboardingTasks">;
let sha256: string;
const fill = () => t.mutation(internal.onboardingLists.fillMissing, {});
const rows = () => t.run((ctx) => ctx.db.query("onboardingDefaults").collect());
const tasks = () => t.run((ctx) => ctx.db.query("onboardingTasks").collect());
const audit = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("auditLog").collect()).filter(
      (row) => row.action === "settings.onboardingDefaults",
    ),
  );

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  t = setup();
  owner = await person(t, "owner");
  const { id: createdBy, token } = owner;
  vi.stubEnv("ADMIN_OWNER_ID", createdBy);
  vi.stubEnv("CONVEX_CLOUD_URL", "http://localhost:3210");
  await t.run(async (ctx) => {
    for (const name of all)
      await ctx.db.insert("resources", {
        name,
        kind: "video",
        topic: "Other",
        file: `demo/${name}`,
        people: [],
        roles: [],
        createdBy,
        updatedAt: 1,
      });
  });
  await t.mutation(internal.resourceTasks.makeMissing, {});
  const file = new Uint8Array(await demoAgreement()).buffer;
  sha256 = await sha256Hex(file);
  expect(
    await t.mutation(internal.paperLoading.loadPaper, {
      file,
      sha256,
      words,
      yesOn: words.editionDate,
      typedName: "Demo seed",
    }),
  ).toBe("accepted");
  const { wordsSha256, sampleSha256 } = await t.action(api.paperLook.check, {
    token,
    sha256,
  });
  const answer = await t.action(api.paperPublishing.publish, {
    token,
    sha256,
    wordsSha256,
    sampleSha256,
    statementChecked: true,
    sampleChecked: true,
    password: "a-long-enough-password",
  });
  if (answer.result !== "published") throw new Error(answer.result);
  paper = answer.taskId;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("the eight lists in order, once, with nothing given until an invite", async () => {
  expect(await fill()).toEqual({ filled: 8, alreadyThere: 0, left: 0 });
  const titles = new Map((await tasks()).map((task) => [task._id, task.title]));
  const saved = await rows();
  expect(
    Object.fromEntries(
      saved.map((row) => [
        `${row.role} ${row.workType}`,
        row.taskIds.map((id) => titles.get(id)),
      ]),
    ),
  ).toEqual({
    "employee employee": [clock],
    "employee contractor": [pay, clock],
    "manager employee": [clock, approve],
    "manager contractor": [pay, clock, approve],
    "hr employee": [clock, approve, correct],
    "hr contractor": [pay, clock, approve, correct],
    "owner employee": all,
    "owner contractor": all,
  });
  const changes = await audit();
  expect(changes).toHaveLength(8);
  for (const { role, workType, taskIds } of saved) {
    expect(changes).toContainEqual(
      expect.objectContaining({
        before: { role, workType, taskIds: [] },
        after: { role, workType, taskIds },
      }),
    );
  }
  expect(changes.every((row) => !row.actorId)).toBe(true);
  expect(await fill()).toEqual({ filled: 0, alreadyThere: 8, left: 0 });
  expect(await rows()).toEqual(saved);
  expect(await audit()).toEqual(changes);
  const given = () =>
    t.run((ctx) => ctx.db.query("onboardingAssignments").collect());
  expect(await given()).toEqual([]);
  const result = await t.action(api.people.invite, {
    token: owner.token,
    email: "sam@example.com",
    name: "Sam Example",
    role: "employee",
    workType: "contractor",
  });
  expect(result).toMatchObject({
    given: 1,
    notGiven: [{ title: clock, reason: "notReady" }],
  });
  expect((await given()).map((row) => row.taskId)).toEqual([paper]);
});

test("an edit and a deliberate empty list both stay", async () => {
  await fill();
  const lists = (await rows())
    .filter((row) => row.role === "manager")
    .map(({ role, workType, taskIds: were }) => ({
      role,
      workType,
      were,
      entries:
        workType === "employee"
          ? []
          : were.slice(1).map((taskId) => ({ taskId })),
    }));
  await t.mutation(api.onboardingLists.saveLists, {
    token: owner.token,
    lists,
  });
  const before = await rows();
  expect(await fill()).toEqual({ filled: 0, alreadyThere: 8, left: 0 });
  expect(await rows()).toEqual(before);
});

test.each(["missing", "retired", "doubled", "no version"])(
  "a video is %s: retry only the lists that need it",
  async (problem) => {
    const video = (await tasks()).find((task) => task.title === correct);
    if (!video) throw new Error("no video");
    const duplicate = await t.run(async (ctx) => {
      if (problem === "doubled")
        return ctx.db.insert("onboardingTasks", {
          kind: "video",
          title: correct,
          createdBy: owner.id,
          updatedAt: 1,
          active: false,
        });
      await ctx.db.patch(
        video._id,
        problem === "missing"
          ? { title: "Other" }
          : problem === "retired"
            ? { active: false }
            : { currentVersion: undefined },
      );
    });
    expect(await fill()).toEqual({ filled: 4, alreadyThere: 0, left: 4 });
    expect((await rows()).map((row) => row.role).sort()).toEqual([
      "employee",
      "employee",
      "manager",
      "manager",
    ]);
    await t.run(async (ctx) => {
      if (duplicate) await ctx.db.patch(duplicate, { title: "Other" });
      await ctx.db.patch(video._id, {
        title: correct,
        active: true,
        currentVersion: video.currentVersion,
      });
    });
    expect(await fill()).toEqual({ filled: 4, alreadyThere: 4, left: 0 });
  },
);

test.each(["unpublished", "withdrawn"])(
  "the agreement is %s: no partial contractor lists",
  async (problem) => {
    const change = await t.run(async (ctx) => {
      if (problem === "withdrawn") {
        const id = await ctx.db.insert("signWithdrawals", { sha256, at: 1 });
        return { withdrawal: id };
      }
      const signed = await ctx.db.query("signVersions").unique();
      if (!signed) throw new Error("no published version");
      const { _id, _creationTime, ...fields } = signed;
      await ctx.db.delete(_id);
      return { fields };
    });
    expect(await fill()).toEqual({ filled: 5, alreadyThere: 0, left: 3 });
    expect(
      (await rows())
        .filter((row) => row.workType === "contractor")
        .map((row) => row.role),
    ).toEqual(["owner"]);
    await t.run(async (ctx) => {
      if (change.withdrawal !== undefined)
        await ctx.db.delete(change.withdrawal);
      else await ctx.db.insert("signVersions", change.fields);
    });
    expect(await fill()).toEqual({ filled: 3, alreadyThere: 5, left: 0 });
  },
);

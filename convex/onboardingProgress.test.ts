import type { FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  person,
  saveDocument,
  saveDocumentVersion,
  saveGiven,
  setup,
  type T,
} from "./testing.setup";

type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;
type Given = Partial<Doc<"onboardingAssignments">>;
type Rows = FunctionReturnType<typeof api.onboardingProgress.list>;

const NO_ACCESS = "You do not have access to that.";
const SOON = "2027-02-01";
const LATER = "2027-03-01";

let t: T;
let hr: { id: UserId; token: string };
beforeEach(async () => {
  t = setup();
  hr = await person(t, "hr");
});
afterEach(() => vi.unstubAllEnvs());

const filesOf = (key: string) => ({
  bucket: "signing" as const,
  file: { key, sha256: "a".repeat(64), bytes: 1 },
});
const account = (name: string, fields: Partial<Doc<"adminUsers">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      email: `${name}@example.com`,
      name,
      role: "employee",
      status: "active",
      createdAt: 1,
      ...fields,
    }),
  );
const giveTask = (userId: UserId, taskId: TaskId, fields: Given = {}) =>
  t.run(async (ctx) => {
    const id = await saveGiven(ctx, hr.id, userId, taskId);
    await ctx.db.patch(id, fields);
  });
/** Gives somebody a new page to read, saved with `fields`. */
async function give(userId: UserId, title: string, fields: Given = {}) {
  const page = { kind: "acknowledge", audience: "both", title } as const;
  const taskId = await t.run((ctx) =>
    saveDocument(ctx, hr.id, { ...page, files: filesOf(title) }),
  );
  await giveTask(userId, taskId, fields);
}
/** A video that is in Resources, as a task. */
const newVideo = (title: string): Promise<TaskId> =>
  t.run(async (ctx) => {
    const by = { createdBy: hr.id, updatedAt: 1 };
    const resourceId = await ctx.db.insert("resources", {
      ...{ kind: "video", name: title, topic: "Other", roles: [], people: [] },
      ...by,
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ kind: "video", title, resourceId, active: true },
      ...by,
    });
    const currentVersion = await ctx.db.insert("onboardingVersions", {
      ...{ taskId, number: 1, title, createdBy: hr.id, createdAt: 1 },
      ...filesOf(title),
    });
    await ctx.db.patch(taskId, { currentVersion });
    return taskId;
  });
const list = ({ token } = hr) =>
  t.query(api.onboardingProgress.list, { token });
const names = (rows: Rows) => rows.map(({ name }) => name);

describe("who is in it", () => {
  test("the people below the caller, and nobody else", async () => {
    const others = {
      owner: await person(t, "owner"),
      developer: await person(t, "developer"),
      manager: await person(t, "manager"),
      employee: await person(t, "employee"),
    };
    const secondHr = await account("second hr", { role: "hr" });
    const noRole = await account("no role", { role: undefined });
    const ids = Object.values(others).map(({ id }) => id);
    for (const id of [hr.id, secondHr, noRole, ...ids]) await give(id, "Rules");

    expect(names(await list())).toEqual(["employee", "manager", "no role"]);
    expect(names(await list(others.owner))).toEqual([
      "employee",
      "hr",
      "manager",
      "no role",
      "second hr",
    ]);
    expect(names(await list(others.developer))).toEqual([
      "employee",
      "hr",
      "manager",
      "no role",
      "owner",
      "second hr",
    ]);
    await expect(list(others.manager)).rejects.toThrow(NO_ACCESS);
    await expect(list(others.employee)).rejects.toThrow(NO_ACCESS);
  });

  test("nobody without the permission, also not HR", async () => {
    await give(await account("Pat"), "Rules");
    expect(names(await list())).toEqual(["Pat"]);
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        userId: hr.id,
        permission: "onboarding.manage",
        effect: "deny",
        reason: "Somebody else does this now",
        grantedBy: hr.id,
        createdAt: 1,
      }),
    );
    await expect(list()).rejects.toThrow(NO_ACCESS);
  });

  test("the accounts that run signing get nobody extra", async () => {
    const owner = await person(t, "owner");
    const second = await account("second owner", { role: "owner" });
    await give(second, "Agreement", { kind: "sign" });
    vi.stubEnv("ADMIN_OWNER_ID", owner.id);
    const { tasks } = await t.query(api.onboarding.forPerson, {
      token: owner.token,
      userId: second,
    });
    expect(tasks).toHaveLength(1);
    expect(await list(owner)).toEqual([]);
  });

  test("somebody who is only invited, but not an account that is off", async () => {
    const pat = await account("Pat", { status: "invited" });
    const sam = await account("Sam", { workType: "contractor" });
    const off = await account("Off", { status: "deactivated" });
    for (const id of [pat, sam, off]) await give(id, "Rules");
    expect(await list()).toMatchObject([
      { userId: pat, role: "employee", workType: null, invited: true },
      { userId: sam, role: "employee", workType: "contractor", invited: false },
    ]);
  });
});

describe("what it says", () => {
  test("optional tasks count nowhere, and a task that ended any way is done", async () => {
    const pat = await account("Pat");
    const sam = await account("Sam");
    const ended = { by: hr.id, at: 2, reason: "Did this at the other shop" };
    await give(pat, "Rules");
    await give(pat, "Done", { state: "done", finishedAt: 2 });
    await give(pat, "On paper", { state: "paper", ended });
    await give(pat, "Said no", { state: "declined", ended });
    await give(pat, "Closed", { state: "waived", ended });
    await give(pat, "Extra", { required: false, dueOn: SOON });
    await give(pat, "Extra, done", { required: false, state: "done" });
    // Nothing required is open any more.
    await give(sam, "Done", { state: "done", finishedAt: 2 });
    await give(sam, "Extra", { required: false });
    expect(await list()).toEqual([
      {
        userId: pat,
        name: "Pat",
        role: "employee",
        workType: null,
        invited: false,
        left: 1,
        done: 4,
        tasks: [{ title: "Rules", kind: "acknowledge" }],
      },
    ]);
  });

  test("the email address only of people in the list who look the same", async () => {
    const pat = { name: "Pat" };
    const ids = [
      await account("pat.one", pat),
      await account("pat.two", pat),
      await account("pat.manager", { ...pat, role: "manager" }),
      await account("lee.one", { name: "Lee" }),
    ];
    for (const id of ids) await give(id, "Rules");
    // Nothing is open for this one, so Lee is the only Lee in the list.
    await account("lee.two", { name: "Lee" });
    const emails = (rows: Rows) => rows.flatMap(({ email }) => email ?? []);
    const both = ["pat.one@example.com", "pat.two@example.com"];
    expect(emails(await list()).sort()).toEqual(both);

    // Who can't see accounts in People doesn't get them here.
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        ...{ userId: hr.id, permission: "users.read", effect: "deny" },
        ...{ reason: "Example", grantedBy: hr.id, createdAt: 1 },
      }),
    );
    const rows = await list();
    expect(rows).toHaveLength(4);
    expect(JSON.stringify(rows)).not.toContain("@");
  });

  test("three tasks at most, the soonest date first, then in their own order", async () => {
    const pat = await account("Pat");
    await give(pat, "Second without", { order: 9 });
    await give(pat, "First without", { order: 8 });
    await give(pat, "Later", { dueOn: LATER });
    await give(pat, "Past", { state: "done", dueOn: "2027-01-01" });
    await give(pat, "Soon", { dueOn: SOON });
    const [row] = await list();
    expect(row).toMatchObject({ left: 4, done: 1, dueOn: SOON });
    expect(row?.tasks).toEqual([
      { title: "Soon", kind: "acknowledge", dueOn: SOON },
      { title: "Later", kind: "acknowledge", dueOn: LATER },
      { title: "First without", kind: "acknowledge" },
    ]);
  });

  test("the soonest date on top, then who has none, by name", async () => {
    const dates = { Zoe: undefined, Ann: undefined, Max: LATER, Sam: SOON };
    for (const [name, dueOn] of Object.entries(dates)) {
      await give(await account(name), "Rules", { dueOn });
    }
    expect(names(await list())).toEqual(["Sam", "Max", "Ann", "Zoe"]);
  });

  test("a video has the title that the page of the person shows", async () => {
    const pat = await account("Pat");
    for (const [title, fields] of [["A"], ["B", { startedAt: 2 }]] as const) {
      const taskId = await newVideo(title);
      await giveTask(pat, taskId, fields);
      const next = { title: `${title} again`, files: filesOf("next") };
      await t.run((ctx) => saveDocumentVersion(ctx, hr.id, taskId, next));
    }

    const [row] = await list();
    const { tasks } = await t.query(api.onboarding.forPerson, {
      token: hr.token,
      userId: pat,
    });
    expect(row?.tasks.map(({ title }) => title)).toEqual(["A again", "B"]);
    expect(tasks.map(({ title }) => title)).toEqual(["A again", "B"]);
  });
});

test("100 people with 20 tasks each use less than half of what Convex allows", async () => {
  // A video that isn't started takes the most reads.
  const videos: TaskId[] = [];
  for (let i = 0; i < 20; i++) videos.push(await newVideo(`Clip ${i}`));
  for (let i = 0; i < 100; i++) {
    const id = await account(`Person ${i}`);
    await t.run(async (ctx) => {
      for (const taskId of videos) await saveGiven(ctx, hr.id, id, taskId);
    });
  }
  const { rows, used } = await t.run(async (ctx) => {
    const rows = await ctx.runQuery(api.onboardingProgress.list, {
      token: hr.token,
    });
    return { rows, used: await ctx.meta.getTransactionMetrics() };
  });
  expect(rows).toHaveLength(100);
  expect(rows.every(({ left }) => left === 20)).toBe(true);
  for (const [what, { used: count, remaining }] of Object.entries(used)) {
    expect(count, what).toBeLessThan(remaining);
  }
});

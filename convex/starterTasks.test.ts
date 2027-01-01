import { beforeEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import { markReplaced } from "./lib/onboardingCatalog";
import type { StarterKey } from "./lib/starterTasks";
import * as made from "./starterTasks";
import { person, saveDocumentVersion, setup, type T } from "./testing.setup";

type TaskId = Id<"onboardingTasks">;
type Task = Doc<"onboardingTasks">;
type UserId = Id<"adminUsers">;

let t: T;
let owner: Awaited<ReturnType<typeof person>>;
let createdBy: UserId;
beforeEach(async () => {
  t = setup();
  owner = await person(t, "owner");
  createdBy = owner.id;
});

const version = (taskId: TaskId) =>
  t.run((ctx) =>
    ctx.db.insert("onboardingVersions", {
      taskId,
      number: 1,
      title: "Made up",
      bucket: "resources",
      file: { key: "made-up" },
      createdBy,
      createdAt: 1,
    }),
  );
const video = () =>
  t.run((ctx) =>
    ctx.db.insert("resources", {
      kind: "video",
      name: "Made-up video",
      topic: "Other",
      roles: [],
      people: [],
      createdBy,
      updatedAt: 1,
    }),
  );
/** A video gets one in Resources, unless `fields` says which. */
const task = async (kind: Task["kind"], fields: Partial<Task> = {}) => {
  const forVideo =
    kind === "video" && !("resourceId" in fields)
      ? { resourceId: await video() }
      : {};
  return await t.run((ctx) =>
    ctx.db.insert("onboardingTasks", {
      kind,
      title: `A ${kind}`,
      audience: kind === "video" ? undefined : "contractor",
      active: true,
      createdBy,
      updatedAt: 1,
      ...forVideo,
      ...fields,
    }),
  );
};
/** A document with a printed edition. */
const paper = async (kind: "sign" | "acknowledge", fields?: Partial<Task>) => {
  const taskId = await task(kind, fields);
  const versionId = await version(taskId);
  await t.run(async (ctx) => {
    await ctx.db.patch(taskId, { currentVersion: versionId });
    await ctx.db.insert("signVersions", {
      versionId,
      act: kind === "sign" ? "agreed" : "received",
      statement: "Made-up words",
      editionLabel: "1.0",
      editionDate: 1,
      pages: 1,
      consentVersion: "made-up",
      consentSha256: "0".repeat(64),
    });
  });
  return taskId;
};
/** Withdraws the file of a document's current version. */
const withdraw = (taskId: TaskId) =>
  t.run(async (ctx) => {
    const { currentVersion } = (await ctx.db.get(taskId)) ?? {};
    if (!currentVersion) throw new Error("No version");
    const sha256 = "a".repeat(64);
    await ctx.db.patch(currentVersion, {
      file: { key: "made-up", sha256, bytes: 1 },
    });
    await ctx.db.insert("signWithdrawals", {
      sha256,
      ownerId: createdBy,
      at: 1,
    });
  });
const run = (
  key: StarterKey,
  task: (typeof internal.starterTasks.setTask)["_args"]["task"],
  save?: boolean,
) => t.mutation(internal.starterTasks.setTask, { key, task, save });
const VIDEO = { title: "A video", audience: null, edition: null };
/** Sets a video, or clears the key. */
const set = (key: StarterKey, taskId: TaskId | null, save?: boolean) =>
  run(key, taskId && { taskId, ...VIDEO }, save);
const give = async (taskId: TaskId, userId: UserId, required?: boolean) => {
  const versionId = await version(taskId);
  return await t.run((ctx) =>
    ctx.db.insert("onboardingAssignments", {
      userId,
      taskId,
      versionId,
      kind: "video",
      order: 1,
      assignedBy: createdBy,
      assignedAt: 1,
      state: "open",
      required,
    }),
  );
};
const lock = (on: boolean) =>
  t.run((ctx) =>
    ctx.db.insert("shopSettings", {
      key: "onboardingLock",
      onboardingLock: on,
      updatedAt: 1,
    }),
  );
const twoRows = (key: StarterKey, taskIds: TaskId[]) =>
  t.run(async (ctx) => {
    for (const taskId of taskIds) {
      await ctx.db.insert("onboardingStarterTasks", {
        key,
        taskId,
        updatedAt: 1,
      });
    }
  });
const stored = () =>
  t.run(async (ctx) => ({
    rows: (await ctx.db.query("onboardingStarterTasks").collect()).map(
      ({ key, taskId }) => ({ key, taskId }),
    ),
    audit: (await ctx.db.query("auditLog").collect()).filter(({ action }) =>
      action.startsWith("onboarding."),
    ),
  }));
const auditRow = (action: string, recordId: TaskId) => ({
  _id: expect.any(String),
  _creationTime: expect.any(Number),
  at: expect.any(Number),
  action: `onboarding.starterTask.${action}`,
  recordId,
  reason: "by hand",
});

test("it says what it would change, and saves only when asked to", async () => {
  const resourceId = await video();
  const taskId = await task("video", { resourceId });
  const answer = {
    before: [],
    after: {
      taskId,
      ...VIDEO,
      resource: { resourceId, name: "Made-up video" },
    },
    lockOn: false,
    newlyMissing: 0,
  };
  for (const save of [undefined, false]) {
    expect(await run("6A", { taskId }, save)).toEqual({
      ...answer,
      result: "would change, nothing saved",
    });
    expect(await stored()).toEqual({ rows: [], audit: [] });
  }
  expect(await set("6A", taskId, true)).toEqual({ ...answer, result: "saved" });
  expect(await stored()).toEqual({
    rows: [{ key: "6A", taskId }],
    audit: [
      { ...auditRow("set", taskId), after: { key: "6A", taskIds: [taskId] } },
    ],
  });
});

test("another task takes the place of the first, and the same one changes nothing", async () => {
  const one = await task("video", { title: "The old one" });
  const two = await task("video");
  await run("6A", { taskId: one, ...VIDEO, title: "The old one" }, true);
  expect(await set("6A", two)).toMatchObject({
    before: [{ taskId: one, title: "The old one" }],
    after: { taskId: two, title: "A video" },
  });
  expect((await stored()).rows).toEqual([{ key: "6A", taskId: one }]);
  await set("6A", two, true);
  const now = await stored();
  expect(now.rows).toEqual([{ key: "6A", taskId: two }]);
  expect(now.audit).toHaveLength(2);
  expect(now.audit[1]).toEqual({
    ...auditRow("set", two),
    before: { key: "6A", taskIds: [one] },
    after: { key: "6A", taskIds: [two] },
  });
  expect((await set("6A", two, true)).result).toBe("nothing to change");
  expect(await stored()).toEqual(now);
});

test("a document shows its edition, and the W-9 none", async () => {
  const pay = await paper("sign", { audience: "both" });
  expect((await run("pay", { taskId: pay })).after).toEqual({
    taskId: pay,
    title: "A sign",
    audience: "both",
    edition: "1.0",
    resource: null,
  });
  const w9 = await task("taxform", { title: "W-9" });
  const expected = { title: "W-9", audience: "contractor", edition: null };
  const { after, result } = await run(
    "w9",
    { taskId: w9, ...expected, audience: "contractor" },
    true,
  );
  expect(after).toMatchObject(expected);
  expect(result).toBe("saved");
});

test("refused when the task isn't what was expected, or that wasn't said", async () => {
  const taskId = await paper("sign");
  const right = {
    taskId,
    title: "A sign",
    audience: "contractor",
    edition: "1.0",
  } as const;
  for (const [field, wrong, message] of [
    ["title", "a sign", 'The title is "A sign", not "a sign".'],
    ["audience", "both", 'The audience is "contractor", not "both".'],
    ["audience", null, 'The audience is "contractor", not null.'],
    ["edition", "1.1", 'The edition is "1.0", not "1.1".'],
    ["edition", null, 'The edition is "1.0", not null.'],
  ] as const) {
    for (const save of [undefined, true]) {
      await expect(
        run("pay", { ...right, [field]: wrong }, save),
      ).rejects.toThrow(message);
    }
  }
  for (const field of ["title", "audience", "edition"]) {
    await expect(
      run("pay", { ...right, [field]: undefined }, true),
    ).rejects.toThrow(`Say the ${field}`);
  }
  expect(await stored()).toEqual({ rows: [], audit: [] });
  expect((await run("pay", right, true)).result).toBe("saved");
});

test("each key takes only its own kind", async () => {
  const taken: Record<string, string[]> = {};
  for (const key of ["w9", "pay", "safety", "6A", "6B", "6C"] as const) {
    taken[key] = [];
    for (const kind of ["video", "acknowledge", "sign", "taxform"] as const) {
      const made =
        kind === "video" || kind === "taxform" ? task(kind) : paper(kind);
      const answer = await run(key, { taskId: await made }).catch(String);
      if (typeof answer === "string") expect(answer).toContain("wrong kind");
      else taken[key].push(kind);
    }
  }
  const papers = ["acknowledge", "sign"];
  const videos = { "6A": ["video"], "6B": ["video"], "6C": ["video"] };
  expect(taken).toEqual({
    w9: ["taxform"],
    pay: papers,
    safety: papers,
    ...videos,
  });
});

test("refused, saving or not: out of use, for people on payroll, no edition, no video, behind another key", async () => {
  const taken = await task("video");
  const deleted = await video();
  await t.run((ctx) => ctx.db.delete(deleted));
  await set("6A", taken, true);
  const before = await stored();
  const refused: [StarterKey, TaskId, string][] = [
    ["6B", await task("video", { active: false }), "no longer in use"],
    ["pay", await paper("sign", { audience: "employee" }), "for contractors"],
    ["pay", await task("sign"), "has no edition"],
    ["pay", await task("acknowledge"), "has no edition"],
    [
      "6B",
      await task("video", { resourceId: deleted }),
      "has no video in Resources",
    ],
    [
      "6B",
      await task("video", { resourceId: undefined }),
      "has no video in Resources",
    ],
    ["6B", taken, "already behind 6A"],
  ];
  for (const [key, taskId, message] of refused) {
    for (const save of [undefined, true]) {
      await expect(run(key, { taskId }, save)).rejects.toThrow(message);
    }
  }
  expect(await stored()).toEqual(before);
});

test("clearing a key says what it would do first, and takes away only its row", async () => {
  const [one, two] = [await task("video"), await task("video")];
  await set("6A", one, true);
  await set("6B", two, true);
  // A task out of use can still be taken from behind its key.
  await t.run((ctx) => ctx.db.patch(one, { active: false }));
  await give(one, (await person(t, "employee")).id);
  const everythingElse = () =>
    t.run(async (ctx) => [
      await ctx.db.query("onboardingTasks").collect(),
      await ctx.db.query("onboardingVersions").collect(),
      await ctx.db.query("onboardingAssignments").collect(),
    ]);
  const [others, before] = [await everythingElse(), await stored()];
  const cleared = {
    before: [{ taskId: one, title: "A video" }],
    after: null,
    lockOn: false,
    newlyMissing: 0,
  };
  for (const save of [undefined, false]) {
    expect(await set("6A", null, save)).toEqual({
      ...cleared,
      result: "would change, nothing saved",
    });
    expect(await stored()).toEqual(before);
  }
  expect(await set("6A", null, true)).toEqual({ ...cleared, result: "saved" });
  const now = await stored();
  expect(now.rows).toEqual([{ key: "6B", taskId: two }]);
  expect(now.audit).toEqual([
    ...before.audit,
    { ...auditRow("clear", one), before: { key: "6A", taskIds: [one] } },
  ]);
  expect(await everythingElse()).toEqual(others);

  expect(await set("6A", null, true)).toEqual({
    ...cleared,
    before: [],
    result: "nothing to change",
  });
  expect(await stored()).toEqual(now);
});

test("a cleared key can be set again, and its task can go behind another", async () => {
  const taskId = await task("video");
  for (const key of ["6A", "6B", "6A"] as const) {
    await set(key, taskId, true);
    expect((await stored()).rows).toEqual([{ key, taskId }]);
    await set(key, null, true);
  }
});

test("setting or clearing a key that has two rows repairs it", async () => {
  const [one, two] = [await task("video"), await task("video")];
  await twoRows("6A", [one, two]);
  await set("6B", await task("video"), true);
  const other = (await stored()).rows.filter(({ key }) => key === "6B");
  const both = [
    { taskId: one, title: "A video" },
    { taskId: two, title: "A video" },
  ];
  // The first of them is set again: that isn't "nothing to change".
  expect(await set("6A", one)).toMatchObject({
    before: both,
    result: "would change, nothing saved",
  });
  expect((await stored()).rows).toHaveLength(3);
  expect((await set("6A", one, true)).result).toBe("saved");
  let now = await stored();
  expect(now.rows).toEqual([...other, { key: "6A", taskId: one }]);
  expect(now.audit.at(-1)).toEqual({
    ...auditRow("set", one),
    before: { key: "6A", taskIds: [one, two] },
    after: { key: "6A", taskIds: [one] },
  });

  await twoRows("6A", [two]);
  expect((await set("6A", null, true)).before).toEqual(both);
  now = await stored();
  expect(now.rows).toEqual(other);
  expect(now.audit.at(-1)).toEqual({
    ...auditRow("clear", one),
    before: { key: "6A", taskIds: [one, two] },
  });
});

test("it counts who would become missing, and only them", async () => {
  const [old, next] = [await task("video"), await task("video")];
  await set("6B", old, true);
  let number = 0;
  const somebody = async (
    role: Doc<"adminUsers">["role"],
    fields: Partial<Doc<"adminUsers">> = {},
  ) => {
    number += 1;
    const email = `person${number}@example.com`;
    const id = await t.run((ctx) =>
      ctx.db.insert("adminUsers", {
        email,
        role,
        status: "active",
        createdAt: 1,
        ...fields,
      }),
    );
    return { id };
  };
  const had = async (
    role: Doc<"adminUsers">["role"],
    fields: Partial<Doc<"adminUsers">> = {},
    required?: boolean,
  ) => {
    const { id } = await somebody(role, fields);
    await give(old, id, required);
    return id;
  };
  const active = await had("manager");
  const invited = await had("hr", { status: "invited" });
  // None of these has to have it, or had it.
  await had("manager", { status: "deactivated" });
  await had("manager", { workType: "employee" });
  await had("employee");
  await had("owner");
  await had("manager", {}, false);
  await somebody("manager");

  const count = async (taskId: TaskId | null) =>
    (await set("6B", taskId)).newlyMissing;
  expect(await count(next)).toBe(2);
  expect(await count(null)).toBe(2);
  expect(await count(old)).toBe(0);
  await give(next, active);
  expect(await count(next)).toBe(1);
  await give(next, invited);
  expect(await count(next)).toBe(0);
  expect(await count(null)).toBe(2);
  // Behind the key but out of use: they miss it already.
  await t.run((ctx) => ctx.db.patch(old, { active: false }));
  expect(await count(null)).toBe(0);
});

test("of those who have it only as optional, only who finished it becomes missing", async () => {
  const video = await task("video");
  await set("6B", video, true);
  for (const state of ["open", "waived", "done"] as const) {
    const id = await t.run((ctx) =>
      ctx.db.insert("adminUsers", {
        ...{ email: `${state}@example.com`, role: "manager" },
        ...{ status: "active", createdAt: 1 },
      }),
    );
    const given = await give(video, id, false);
    await t.run((ctx) => ctx.db.patch(given, { state }));
  }
  expect((await set("6B", null)).newlyMissing).toBe(1);
});

test("a document counts without any row for a switch", async () => {
  const taskId = await paper("sign");
  const paperNow = {
    taskId,
    title: "A sign",
    audience: "contractor",
    edition: "1.0",
  } as const;
  await run("pay", paperNow, true);
  await give(taskId, (await person(t, "employee")).id);
  await lock(true);
  expect((await set("pay", null)).newlyMissing).toBe(1);
  await expect(set("pay", null, true)).rejects.toThrow("would miss pay");
});

test("a withdrawn document can't be set, and one that is set keeps its key", async () => {
  const [old, next] = [await paper("sign"), await paper("acknowledge")];
  const about = { audience: "contractor", edition: "1.0" } as const;
  await run("pay", { taskId: old, title: "A sign", ...about }, true);
  await give(old, (await person(t, "employee")).id);
  await withdraw(old);
  const before = await stored();
  // Whoever was given it still has the key.
  expect((await run("pay", null)).newlyMissing).toBe(1);
  for (const save of [undefined, true]) {
    await expect(
      run("safety", { taskId: old, title: "A sign", ...about }, save),
    ).rejects.toThrow("already behind pay");
    await expect(
      run("pay", { taskId: old, title: "A sign", ...about }, save),
    ).rejects.toThrow("A sign was withdrawn.");
  }
  expect(await stored()).toEqual(before);
  const another = { taskId: next, title: "A acknowledge", ...about };
  expect((await run("pay", another, true)).result).toBe("saved");
});

test("with the lock on, nobody can become missing by it", async () => {
  const [old, next] = [await task("video"), await task("video")];
  await set("6A", old, true);
  const { id } = await person(t, "employee");
  await give(old, id);
  await lock(true);
  const before = await stored();
  for (const taskId of [next, null]) {
    expect(await set("6A", taskId)).toMatchObject({
      lockOn: true,
      newlyMissing: 1,
      result: "would be refused, nothing saved",
    });
    await expect(set("6A", taskId, true)).rejects.toThrow(
      "1 of the people here would miss 6A",
    );
  }
  expect(await stored()).toEqual(before);
  // The new one is given first, and then the key can move.
  await give(next, id);
  expect((await set("6A", next, true)).result).toBe("saved");
});

test("with the lock off, or not clearly on, it is only counted", async () => {
  const old = await task("video");
  await give(old, (await person(t, "employee")).id);
  const off: (() => Promise<unknown>)[] = [
    async () => {},
    () => lock(false),
    async () => [await lock(true), await lock(true)],
  ];
  for (const change of off) {
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("shopSettings").collect()) {
        await ctx.db.delete(row._id);
      }
    });
    await change();
    await set("6A", old, true);
    expect(await set("6A", null, true)).toMatchObject({
      lockOn: false,
      newlyMissing: 1,
      result: "saved",
    });
  }
});

test("only the function run by hand writes the table, and only the lock and one check also read it", () => {
  const sources = import.meta.glob<string>(
    [
      "./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
      "../{src,scripts,.github}/**/*.{ts,tsx,js,mjs,sh,yml,yaml}",
      "../{Makefile,package.json}",
      "!./_generated/**",
    ],
    // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
    {
      query: "?raw",
      import: "default",
      eager: true,
      exhaustive: true,
    } as { query: "?raw"; import: "default"; eager: true },
  );
  const files = Object.keys(sources).filter(
    (file) => !/\.(test|setup)\.tsx?$/.test(file),
  );
  // The places that are easy to miss are really looked at.
  for (const file of [
    "./crons.ts",
    "../.github/workflows/deploy-production.yml",
    "../Makefile",
  ]) {
    expect(files).toContain(file);
  }
  const naming = files.filter((file) =>
    /starterTasks/i.test(sources[file] ?? ""),
  );
  expect(naming.sort()).toEqual([
    "./lib/onboardingCatalog.ts",
    "./lib/onboardingLockNow.ts",
    "./lib/starterNow.ts",
    "./lib/starterTasks.ts",
    "./schema.ts",
    "./starterTasks.ts",
  ]);
  const catalog =
    sources["./lib/onboardingCatalog.ts"]?.match(/.*starterTasks.*/gi);
  expect(catalog).toEqual(['    .query("onboardingStarterTasks")']);
  const reading = files.filter((file) =>
    /onboardingLock\b(?!")/.test(sources[file] ?? ""),
  );
  expect(reading.sort()).toEqual(["./lib/onboardingLock.ts", "./schema.ts"]);
  expect(sources["./lib/starterTasks.ts"]).not.toMatch(/\bctx\b/);
  for (const file of ["./lib/onboardingLockNow.ts", "./lib/starterNow.ts"]) {
    expect(sources[file]).not.toMatch(/\.(insert|patch|replace|delete)\(/);
  }
  // It writes only its own table.
  const writes = sources["./starterTasks.ts"]?.match(
    /\.(insert|patch|replace|delete)\(.*/g,
  );
  expect(writes).toEqual([
    ".delete(row._id);",
    '.insert("onboardingStarterTasks", { key, taskId, updatedAt });',
  ]);
  const functions = Object.entries(made).map(([name, fn]) => ({
    name,
    internal: "isInternal" in fn && !("isPublic" in fn),
  }));
  expect(functions).toEqual([{ name: "setTask", internal: true }]);
});

test("a finished task still counts as given", async () => {
  const taskId = await task("video");
  await set("6A", taskId, true);
  const given = await give(taskId, (await person(t, "employee")).id);
  await t.run((ctx) => ctx.db.patch(given, { state: "done", finishedAt: 1 }));
  await lock(true);
  expect(await set("6A", null)).toMatchObject({
    newlyMissing: 1,
    result: "would be refused, nothing saved",
  });
  await expect(set("6A", null, true)).rejects.toThrow("would miss 6A");
  expect((await stored()).rows).toEqual([{ key: "6A", taskId }]);
});

test("nobody has a key whose video is gone from Resources", async () => {
  const resourceId = await video();
  const taskId = await task("video", { resourceId });
  await set("6A", taskId, true);
  await give(taskId, (await person(t, "employee")).id);
  await lock(true);
  expect(await set("6A", null)).toMatchObject({ newlyMissing: 1 });
  await t.run((ctx) => ctx.db.delete(resourceId));
  expect(await set("6A", null, true)).toMatchObject({
    newlyMissing: 0,
    result: "saved",
  });
});

describe("while a key points at a task", () => {
  const REFUSED = { data: "This is a starter task. Ask the owner." };
  const everything = () =>
    t.run(async (ctx) => ({
      tasks: await ctx.db.query("onboardingTasks").collect(),
      resources: await ctx.db.query("resources").collect(),
      loose: await ctx.db.query("looseFiles").collect(),
      starters: await ctx.db.query("onboardingStarterTasks").collect(),
      audit: await ctx.db.query("auditLog").collect(),
    }));
  async function refused(call: () => Promise<unknown>) {
    const before = await everything();
    await expect(call()).rejects.toMatchObject(REFUSED);
    expect(await everything()).toEqual(before);
  }
  const retire = (token: string, taskId: TaskId) =>
    t.mutation(api.onboarding.retireTask, { token, taskId });
  const replace = (token: string, oldId: TaskId, newId: TaskId) =>
    t.run(async (ctx) =>
      markReplaced(ctx, await requireSession(ctx, token), oldId, newId),
    );
  const remove = (token: string, id: Id<"resources">) =>
    t.mutation(api.resources.remove, {
      token,
      id,
      typedName: "Made-up video",
    });
  const find = (taskId: TaskId) => t.run((ctx) => ctx.db.get(taskId));
  /** Never locked. */
  const hrOnPayroll = async () => {
    const account = await person(t, "hr");
    await t.run((ctx) => ctx.db.patch(account.id, { workType: "employee" }));
    return account;
  };

  test.each([false, true])(
    "it can't be put out of use, for HR or an owner, with the lock on: %s",
    async (on) => {
      await lock(on);
      const form = await paper("sign");
      const film = await task("video");
      const free = await task("video");
      await twoRows("pay", [form]);
      await twoRows("6A", [film]);
      const hr = await hrOnPayroll();
      for (const { token } of [hr, owner]) {
        for (const taskId of [form, film]) {
          await refused(() => retire(token, taskId));
        }
      }
      // One that no key points at still goes, and so does one that was let go.
      await retire(hr.token, free);
      await set("6A", null, true);
      await retire(hr.token, film);
      for (const taskId of [free, film]) {
        expect(await find(taskId)).toMatchObject({ active: false });
      }

      // The W-9 keeps its own answer.
      const w9 = await task("taxform");
      await twoRows("w9", [w9]);
      const before = await everything();
      await expect(retire(hr.token, w9)).rejects.toMatchObject({
        data: "The W-9 can't be removed.",
      });
      expect(await everything()).toEqual(before);
    },
  );

  test.each([false, true])(
    "it can't be replaced, in use or retired, with the lock on: %s",
    async (on) => {
      await lock(on);
      const { token } = await hrOnPayroll();
      const old = await paper("sign");
      const next = await paper("sign");
      await twoRows("safety", [old]);
      await refused(() => replace(token, old, next));
      await t.run((ctx) => ctx.db.patch(old, { active: false }));
      await refused(() => replace(token, old, next));

      // It may take the place of another one.
      const other = await paper("sign", { active: false });
      await twoRows("pay", [next]);
      await replace(token, other, next);
      expect(await find(other)).toMatchObject({ replacedBy: next });
      await run("safety", null, true);
      await replace(token, old, next);
      expect(await find(old)).toMatchObject({ replacedBy: next });
    },
  );

  test.each([false, true])(
    "its video can't be deleted, in use or retired, with the lock on: %s",
    async (on) => {
      await lock(on);
      const { token } = await hrOnPayroll();
      const resourceId = await video();
      const taskId = await task("video", { resourceId });
      const free = await video();
      await task("video", { resourceId: free });
      await twoRows("6B", [taskId]);
      await refused(() => remove(token, resourceId));
      // The same answer while somebody has it open.
      await give(taskId, (await person(t, "employee")).id, false);
      await refused(() => remove(token, resourceId));
      await t.run((ctx) => ctx.db.patch(taskId, { active: false }));
      await refused(() => remove(token, resourceId));

      await remove(token, free);
      expect((await everything()).resources.map(({ _id }) => _id)).toEqual([
        resourceId,
      ]);
    },
  );

  test("a key with two rows holds both tasks, and two keys hold one", async () => {
    const { token } = await hrOnPayroll();
    const both = [await task("video"), await task("video")];
    await twoRows("6A", both);
    await twoRows("6B", both);
    for (const taskId of both) await refused(() => retire(token, taskId));
  });

  test("one that is out of use can be brought back, and then stays", async () => {
    const { token } = await hrOnPayroll();
    const taskId = await task("video", { active: false });
    await twoRows("6A", [taskId]);
    await t.mutation(api.onboarding.unretireTask, { token, taskId });
    expect(await find(taskId)).toMatchObject({ active: true });
    await refused(() => retire(token, taskId));
  });

  test("a video takes a newer file and a document a new edition, and the keys stay", async () => {
    const { token } = await hrOnPayroll();
    const resourceId = await video();
    const film = await task("video", { resourceId });
    const form = await paper("sign");
    await twoRows("6A", [film]);
    await twoRows("safety", [form]);
    const before = (await everything()).starters;
    const versions = [await find(film), await find(form)].map(
      (row) => row?.currentVersion,
    );

    const file = await t.mutation(api.resources.startUpload, {
      token,
      what: "video",
      size: 9,
    });
    await t.mutation(api.resources.finishUpload, { token, id: file });
    await t.mutation(api.resources.update, {
      token,
      id: resourceId,
      seen: 1,
      name: "Made-up video",
      description: "",
      topic: "Other",
      credit: "",
      roles: [],
      people: [],
      file,
    });
    await t.run((ctx) =>
      saveDocumentVersion(ctx, createdBy, form, {
        title: "A sign",
        files: {
          bucket: "signing",
          file: { key: "made-up-2", sha256: "a".repeat(64), bytes: 9 },
        },
      }),
    );

    const after = [await find(film), await find(form)];
    for (const [at, row] of after.entries()) {
      expect(row?.active).toBe(true);
      expect(row?.currentVersion).toBeDefined();
      expect(row?.currentVersion).not.toBe(versions[at]);
    }
    expect((await everything()).starters).toEqual(before);
    for (const taskId of [film, form]) {
      await refused(() => retire(token, taskId));
    }
  });
});

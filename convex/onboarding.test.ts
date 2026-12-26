import { beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import type { TaskKind } from "./lib/onboarding";
import { addVersion, makeTask, type TaskFiles } from "./lib/onboardingCatalog";
import type { Permission } from "./lib/permissions";
import * as onboarding from "./onboarding";
import { person, setup, type T } from "./testing.setup";

const NO_ACCESS = "You do not have access to that.";
const KINDS: TaskKind[] = ["video", "acknowledge", "sign"];

const pin = (key: string, digit = "a") => ({
  key,
  sha256: digit.repeat(64),
  bytes: 1000,
});
const document = (key = "secret/doc"): TaskFiles => ({
  bucket: "signing",
  file: pin(key),
});
const video = (key = "secret/video"): TaskFiles => ({
  bucket: "resources",
  file: pin(key),
  captions: pin(`${key}-captions`, "b"),
  cover: pin(`${key}-cover`, "c"),
  seconds: 90,
});
const filesFor = (kind: TaskKind, key?: string) =>
  kind === "video" ? video(key) : document(key);

let t: T;
let hr: { id: Id<"adminUsers">; token: string };
beforeEach(async () => {
  t = setup();
  hr = await person(t, "hr");
});

const make = (kind: TaskKind, title = "Welcome", files = filesFor(kind)) =>
  t.run(async (ctx) =>
    makeTask(ctx, await requireSession(ctx, hr.token), { kind, title, files }),
  );
const publish = (
  taskId: Id<"onboardingTasks">,
  title: string,
  files: TaskFiles,
) =>
  t.run(async (ctx) =>
    addVersion(ctx, await requireSession(ctx, hr.token), taskId, {
      title,
      files,
    }),
  );
const rename = (taskId: Id<"onboardingTasks">, title: string) =>
  t.mutation(api.onboarding.renameTask, { token: hr.token, taskId, title });
const retire = (taskId: Id<"onboardingTasks">) =>
  t.mutation(api.onboarding.retireTask, { token: hr.token, taskId });
const unretire = (taskId: Id<"onboardingTasks">) =>
  t.mutation(api.onboarding.unretireTask, { token: hr.token, taskId });

const deny = (permission: Permission) =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      userId: hr.id,
      permission,
      effect: "deny",
      reason: "test",
      grantedBy: hr.id,
      createdAt: 1,
    }),
  );

/** Everything the list of tasks is made of. */
const stored = () =>
  t.run(async (ctx) => ({
    tasks: await ctx.db.query("onboardingTasks").collect(),
    versions: await ctx.db.query("onboardingVersions").collect(),
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    audit: (await ctx.db.query("auditLog").collect()).filter((row) =>
      row.action.startsWith("onboarding."),
    ),
  }));

/** One open and one finished assignment of the task's current version. */
async function assignTwice(taskId: Id<"onboardingTasks">) {
  await t.run(async (ctx) => {
    const task = (await ctx.db.get(taskId)) as Doc<"onboardingTasks">;
    for (const state of ["open", "done"] as const) {
      await ctx.db.insert("onboardingAssignments", {
        userId: hr.id,
        taskId,
        versionId: task.currentVersion as Id<"onboardingVersions">,
        kind: task.kind,
        order: 1,
        assignedBy: hr.id,
        assignedAt: 1,
        state,
        ...(state === "done" ? { finishedAt: 2 } : {}),
      });
    }
  });
}

describe("making a task", () => {
  test.each(KINDS)(
    "%s: the task, its version 1 and one audit row",
    async (kind) => {
      const taskId = await make(kind, "  Welcome  ");
      const { tasks, versions, audit } = await stored();
      expect(tasks).toMatchObject([
        {
          _id: taskId,
          kind,
          title: "Welcome",
          active: true,
          currentVersion: versions[0]?._id,
          createdBy: hr.id,
        },
      ]);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({
        ...filesFor(kind),
        taskId,
        number: 1,
        title: "Welcome",
        createdBy: hr.id,
      });
      expect(audit).toMatchObject([
        {
          actorId: hr.id,
          action: "onboarding.task.created",
          recordId: taskId,
          after: {
            kind,
            title: "Welcome",
            versionId: versions[0]?._id,
            number: 1,
          },
        },
      ]);
    },
  );

  test("a video needs no captions, cover or length, and may name its resource", async () => {
    await make("video", "Bare", { bucket: "resources", file: pin("copy") });
    const resourceId = await resource();
    await make("video", "From a resource", { ...video(), resourceId });
    const { versions } = await stored();
    expect(versions[0]).not.toHaveProperty("captions");
    expect(versions[1]).toMatchObject({ resourceId });
  });
});

const resource = () =>
  t.run((ctx) =>
    ctx.db.insert("resources", {
      kind: "video",
      name: "How to clock in",
      topic: "Time clock",
      file: "resource-file",
      captions: "resource-captions",
      cover: "resource-cover",
      roles: [],
      people: [],
      createdBy: hr.id,
      updatedAt: 1,
    }),
  );

describe("the next version", () => {
  test.each(KINDS)(
    "%s: two in a row leave the earlier ones and every assignment as they were",
    async (kind) => {
      const taskId = await make(kind, "First");
      await assignTwice(taskId);
      const first = await stored();

      const second = await publish(taskId, " Second ", filesFor(kind, "two"));
      const between = await stored();
      const third = await publish(taskId, "Third", filesFor(kind, "three"));
      const after = await stored();

      expect(after.versions.map((v) => v.number)).toEqual([1, 2, 3]);
      expect(JSON.stringify(after.versions[0])).toBe(
        JSON.stringify(first.versions[0]),
      );
      expect(after.versions[1]).toEqual(between.versions[1]);
      expect(after.versions[1]).toMatchObject({
        ...filesFor(kind, "two"),
        _id: second,
        taskId,
        title: "Second",
      });
      expect(after.assignments).toEqual(first.assignments);
      expect(after.tasks).toEqual([
        {
          ...first.tasks[0],
          title: "Third",
          currentVersion: third,
          updatedAt: after.versions[2]?.createdAt,
        },
      ]);
      expect(after.audit.slice(1)).toMatchObject([
        {
          actorId: hr.id,
          action: "onboarding.task.versioned",
          recordId: taskId,
          before: {
            title: "First",
            versionId: first.versions[0]?._id,
            number: 1,
          },
          after: { title: "Second", versionId: second, number: 2 },
        },
        {
          action: "onboarding.task.versioned",
          before: { title: "Second", versionId: second, number: 2 },
          after: { title: "Third", versionId: third, number: 3 },
        },
      ]);
    },
  );

  test("each task counts its own versions", async () => {
    const one = await make("sign", "One");
    await publish(one, "One", document("one-2"));
    const two = await make("sign", "Two");
    await publish(two, "Two", document("two-2"));
    const { versions } = await stored();
    expect(
      versions.filter((v) => v.taskId === two).map((v) => v.number),
    ).toEqual([1, 2]);
  });

  test("a retired task takes none", async () => {
    const taskId = await make("sign");
    await retire(taskId);
    const before = await stored();
    await expect(publish(taskId, "New", document("new"))).rejects.toThrow(
      "That task is retired",
    );
    expect(await stored()).toEqual(before);
  });
});

describe("files that can't belong to the kind", () => {
  const wrong: [string, TaskKind, () => TaskFiles][] = [
    ["a video in signing", "video", () => ({ ...video(), bucket: "signing" })],
    ...(["acknowledge", "sign"] as const).flatMap(
      (kind): [string, TaskKind, () => TaskFiles][] => [
        [
          `${kind} in resources`,
          kind,
          () => ({ ...document(), bucket: "resources" }),
        ],
        [
          `${kind} with captions`,
          kind,
          () => ({ ...document(), captions: pin("x") }),
        ],
        [
          `${kind} with a cover`,
          kind,
          () => ({ ...document(), cover: pin("x") }),
        ],
        [`${kind} with a length`, kind, () => ({ ...document(), seconds: 0 })],
      ],
    ),
    ["no key", "sign", () => document("")],
    [
      "a hash that is not SHA-256",
      "sign",
      () => ({ ...document(), file: { ...pin("x"), sha256: "abc" } }),
    ],
    [
      "a hash in capitals",
      "sign",
      () => ({ ...document(), file: { ...pin("x"), sha256: "A".repeat(64) } }),
    ],
    [
      "a size below zero",
      "sign",
      () => ({ ...document(), file: { ...pin("x"), bytes: -1 } }),
    ],
    [
      "captions with no size",
      "video",
      () => ({ ...video(), captions: { ...pin("x"), bytes: 0 } }),
    ],
    [
      "a hash with more after it",
      "sign",
      () => ({ ...document(), file: { ...pin("x"), sha256: "a".repeat(65) } }),
    ],
    [
      "a size that is no whole number",
      "sign",
      () => ({ ...document(), file: { ...pin("x"), bytes: 1.5 } }),
    ],
    [
      "a length without end",
      "video",
      () => ({ ...video(), seconds: Number.POSITIVE_INFINITY }),
    ],
    ["a negative length", "video", () => ({ ...video(), seconds: -1 })],
    [
      "a length that is no number",
      "video",
      () => ({ ...video(), seconds: NaN }),
    ],
  ];

  test.each(wrong)(
    "%s is refused and writes nothing",
    async (_, kind, files) => {
      const taskId = await make(kind);
      const before = await stored();
      await expect(make(kind, "New", files())).rejects.toThrow();
      await expect(publish(taskId, "New", files())).rejects.toThrow();
      expect(await stored()).toEqual(before);
    },
  );

  test("a document that names a resource is refused", async () => {
    const files = { ...document(), resourceId: await resource() };
    await expect(make("sign", "New", files)).rejects.toThrow("one file");
  });

  test.each(["file", "captions", "cover"] as const)(
    "a resource's own %s is refused, whether or not the resource is named",
    async (part) => {
      const resourceId = await resource();
      const files = { ...video(), [part]: pin(`resource-${part}`) };
      for (const from of [files, { ...files, resourceId }]) {
        await expect(make("video", "New", from)).rejects.toThrow("own copy");
      }
      expect((await stored()).versions).toEqual([]);
    },
  );
});

test.each(["link", "pdf"] as const)(
  "a video task can't come from a %s, but may from a video that is gone",
  async (kind) => {
    const resourceId = await resource();
    await t.run((ctx) => ctx.db.patch(resourceId, { kind }));
    const files = { ...video(), resourceId };
    await expect(make("video", "New", files)).rejects.toThrow("Only a video");
    expect((await stored()).versions).toEqual([]);
    await make("video", "Other", { ...video(), resourceId: await resource() });
    await t.run((ctx) => ctx.db.delete(resourceId));
    await make("video", "New", files);
  },
);

test.each([
  ["overdue", () => 1],
  ["due tomorrow", () => Date.now() + 86_400_000],
])("a file waiting to be deleted is refused: %s", async (_, deleteAt) => {
  await t.run((ctx) =>
    ctx.db.insert("looseFiles", {
      key: "secret/video-cover",
      deleteAt: deleteAt(),
    }),
  );
  await expect(make("video")).rejects.toThrow("own copy");
  expect((await stored()).versions).toEqual([]);
});

describe("renaming", () => {
  test("changes the task's title, no version and no assignment", async () => {
    const taskId = await make("video", "Old");
    await assignTwice(taskId);
    const before = await stored();
    expect(await rename(taskId, "  New ")).toBeNull();
    const after = await stored();
    expect(after.tasks).toEqual([
      {
        ...before.tasks[0],
        title: "New",
        updatedAt: after.tasks[0]?.updatedAt,
      },
    ]);
    expect(after.versions).toEqual(before.versions);
    expect(after.assignments).toEqual(before.assignments);
    expect(after.audit.slice(1)).toMatchObject([
      {
        actorId: hr.id,
        action: "onboarding.task.updated",
        recordId: taskId,
        before: { title: "Old" },
        after: { title: "New" },
      },
    ]);

    await rename(taskId, "New");
    expect(await stored()).toEqual(after);
  });

  test.each(["acknowledge", "sign"] as const)(
    "a document to %s keeps its title",
    async (kind) => {
      const taskId = await make(kind);
      const before = await stored();
      await expect(rename(taskId, "New")).rejects.toThrow(
        "A document's title changes only when a new version is published.",
      );
      expect(await stored()).toEqual(before);
    },
  );

  test.each([
    ["blank", "  ", "Enter a title."],
    ["only marks", "...", "Enter a title."],
    ["too long", "x".repeat(121), "120 characters"],
    ["one that turns the line around", "Safety\u202efdp", "hidden character"],
    ["one with a line break", "Safety\nfirst", "hidden character"],
    ["one with an emoji", "Heat \u26a0\ufe0f", "leave out emoji"],
  ])("a %s title is refused everywhere", async (_, title, message) => {
    const taskId = await make("video");
    const before = await stored();
    await expect(rename(taskId, title)).rejects.toThrow(message);
    await expect(make("sign", title)).rejects.toThrow(message);
    await expect(publish(taskId, title, video("new"))).rejects.toThrow(message);
    expect(await stored()).toEqual(before);
  });
});

test("a title may have 120 characters, not counting spaces around it, also once retired", async () => {
  const taskId = await make("video");
  await retire(taskId);
  const title = "x".repeat(120);
  await rename(taskId, `  ${title}  `);
  expect((await stored()).tasks).toMatchObject([{ title, active: false }]);
});

test.each(KINDS)(
  "retiring a task (%s) keeps its versions and open assignments",
  async (kind) => {
    const taskId = await make(kind);
    await assignTwice(taskId);
    const before = await stored();
    expect(await retire(taskId)).toBeNull();
    const after = await stored();
    expect(after.tasks).toEqual([
      {
        ...before.tasks[0],
        active: false,
        updatedAt: after.tasks[0]?.updatedAt,
      },
    ]);
    expect(after.versions).toEqual(before.versions);
    expect(after.assignments).toEqual(before.assignments);
    expect(after.audit.slice(1)).toMatchObject([
      {
        actorId: hr.id,
        action: "onboarding.task.updated",
        recordId: taskId,
        before: { active: true },
        after: { active: false },
      },
    ]);

    await retire(taskId);
    expect(await stored()).toEqual(after);
  },
);

test.each(KINDS)(
  "a retired task (%s) comes back as it was and takes its next version",
  async (kind) => {
    const taskId = await make(kind);
    await assignTwice(taskId);
    await retire(taskId);
    const before = await stored();
    expect(await unretire(taskId)).toBeNull();
    const after = await stored();
    expect(after.tasks).toEqual([
      {
        ...before.tasks[0],
        active: true,
        updatedAt: after.tasks[0]?.updatedAt,
      },
    ]);
    expect(after.versions).toEqual(before.versions);
    expect(after.assignments).toEqual(before.assignments);
    expect(after.audit.slice(2)).toMatchObject([
      {
        actorId: hr.id,
        action: "onboarding.task.updated",
        recordId: taskId,
        before: { active: false },
        after: { active: true },
      },
    ]);

    await unretire(taskId);
    expect(await stored()).toEqual(after);

    await publish(taskId, "Next", filesFor(kind, "next"));
    expect((await stored()).versions).toMatchObject([
      { taskId, number: 1 },
      { taskId, number: 2 },
    ]);
  },
);

test("a refusal still counts once its document was retired, brought back and given a new version", async () => {
  const taskId = await make("sign");
  await assignTwice(taskId);
  const witness = await person(t, "owner");
  const refused = await t.run(async (ctx) => {
    const rows = await ctx.db.query("onboardingAssignments").collect();
    const open = rows.find((row) => row.state === "open") as (typeof rows)[0];
    await ctx.db.patch(open._id, {
      refusal: {
        by: hr.id,
        at: 2,
        givenOn: 2,
        how: "paper",
        witness: { userId: witness.id },
      },
    });
    return await ctx.db.get(open._id);
  });

  await retire(taskId);
  await expect(publish(taskId, "New", document("new"))).rejects.toThrow(
    "That task is retired",
  );
  await unretire(taskId);
  const versionId = await publish(taskId, "New", document("new"));

  const { tasks, versions } = await stored();
  expect(tasks).toMatchObject([{ _id: taskId, currentVersion: versionId }]);
  expect(versions[1]).toMatchObject({ _id: versionId, taskId });
  const found = await t.run((ctx) =>
    ctx.db
      .query("onboardingAssignments")
      .withIndex("by_user_task", (q) =>
        q.eq("userId", hr.id).eq("taskId", taskId),
      )
      .collect(),
  );
  expect(found.filter((row) => row.refusal)).toEqual([refused]);
});

describe("who may", () => {
  test("without onboarding.manage, nothing works and nothing is written", async () => {
    const tasks = [];
    for (const kind of KINDS) tasks.push({ kind, id: await make(kind) });
    await deny("onboarding.manage");
    const before = await stored();
    for (const { kind, id } of tasks) {
      await expect(make(kind), kind).rejects.toThrow(NO_ACCESS);
      await expect(publish(id, "New", filesFor(kind)), kind).rejects.toThrow(
        NO_ACCESS,
      );
      await expect(rename(id, "New"), kind).rejects.toThrow(NO_ACCESS);
      await expect(retire(id), kind).rejects.toThrow(NO_ACCESS);
      await expect(unretire(id), kind).rejects.toThrow(NO_ACCESS);
    }
    expect(await stored()).toEqual(before);
  });

  test("without onboarding.manage, a task that isn't there gets the same answer", async () => {
    const gone = await make("sign");
    await t.run((ctx) => ctx.db.delete(gone));
    await expect(publish(gone, "New", document())).rejects.toThrow(
      "That task doesn't exist.",
    );
    await deny("onboarding.manage");
    await expect(publish(gone, "New", document())).rejects.toThrow(NO_ACCESS);
    await expect(rename(gone, "New")).rejects.toThrow(NO_ACCESS);
    await expect(retire(gone)).rejects.toThrow(NO_ACCESS);
    await expect(unretire(gone)).rejects.toThrow(NO_ACCESS);
  });

  test("without resources.manage, documents work and new videos don't", async () => {
    const film = await make("video");
    await deny("resources.manage");
    const before = await stored();
    await expect(make("video")).rejects.toThrow(NO_ACCESS);
    await expect(publish(film, "New", video("new"))).rejects.toThrow(NO_ACCESS);
    expect(await stored()).toEqual(before);

    const paper = await make("sign");
    await publish(paper, "Second", document("two"));
    await rename(film, "Renamed");
    await retire(film);
    expect((await stored()).tasks).toMatchObject([
      { title: "Renamed", active: false },
      { title: "Second" },
    ]);
  });

  test("someone signed out, or a worker, can't rename, retire or bring back", async () => {
    const taskId = await make("video");
    const worker = await person(t, "employee");
    const before = await stored();
    for (const [token, message] of [
      ["nobody", "Not signed in."],
      [worker.token, NO_ACCESS],
    ] as const) {
      await expect(
        t.mutation(api.onboarding.renameTask, { token, taskId, title: "New" }),
      ).rejects.toThrow(message);
      await expect(
        t.mutation(api.onboarding.retireTask, { token, taskId }),
      ).rejects.toThrow(message);
      await expect(
        t.mutation(api.onboarding.unretireTask, { token, taskId }),
      ).rejects.toThrow(message);
    }
    expect(await stored()).toEqual(before);
  });
});

test("no audit row says where a file is kept, or its hash", async () => {
  for (const kind of KINDS) {
    const taskId = await make(kind);
    await publish(taskId, "Second", filesFor(kind, "secret/two"));
    if (kind === "video") await rename(taskId, "Third");
    await retire(taskId);
    await unretire(taskId);
  }
  const { audit } = await stored();
  expect(audit).toHaveLength(13);
  expect(JSON.stringify(audit)).not.toMatch(/secret|a{64}|b{64}|c{64}/);
});

test.each([
  ["renaming", true, (id: Id<"onboardingTasks">) => rename(id, "New")],
  ["retiring", true, retire],
  ["bringing back", false, unretire],
] as const)("%s notes when the task changed", async (_, active, change) => {
  const taskId = await make("video", "Old");
  await t.run((ctx) => ctx.db.patch(taskId, { active, updatedAt: 1 }));
  await change(taskId);
  expect((await stored()).tasks[0]?.updatedAt).toBeGreaterThan(1);
});

test("no public function takes or returns a file's key, size or hash", () => {
  type Registered = {
    isPublic?: boolean;
    exportArgs: () => string;
    exportReturns: () => string;
  };
  const functions = Object.values(onboarding) as unknown as Registered[];
  expect(functions.length).toBeGreaterThan(0);
  for (const fn of functions.filter((f) => f.isPublic)) {
    // "null" is what a function with no `returns` gives: it could return a key.
    expect(fn.exportReturns(), "says what it returns").not.toBe("null");
    expect(fn.exportArgs() + fn.exportReturns()).not.toMatch(
      /"(any|key|sha256|hash|fingerprint|bytes|size|bucket|file|files|captions|cover)"/,
    );
  }
  // The two that do take them can't be called from outside.
  for (const helper of [makeTask, addVersion]) {
    expect(helper).not.toHaveProperty("isPublic");
  }
});

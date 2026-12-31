import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireSession } from "./lib/access";
import { assignVersion } from "./lib/onboardingAssign";
import type { Permission } from "./lib/permissions";
import type { ResourceFile } from "./lib/resources";
import { person, saveDocument, setup, type T } from "./testing.setup";

/** What giving a video does once videos can be given. Until then every one is
 * refused: onboardingAssign.test.ts shows that. */

vi.mock("./lib/videosCanBeGiven", () => ({
  requireVideosCanBeGiven: () => undefined,
}));
/** Asking saves a row with the version's id, so a refused call takes it back. */
vi.mock("./lib/onboardingFiles", async (original) => ({
  ...(await original<object>()),
  askToReadFiles: async (
    ctx: MutationCtx,
    { _id }: Doc<"onboardingVersions">,
  ) => {
    await ctx.db.insert("onboardingFiles", { key: _id, state: "waiting" });
  },
}));

type Person = Awaited<ReturnType<typeof person>>;
type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;
type ResourceId = Id<"resources">;
type Ask = { resourceId: ResourceId; required?: boolean };
type Video = { resourceId: ResourceId; taskId: TaskId };

const NO_TASK = "That task doesn't exist.";
const NO_VIDEO = "That video isn't there. Untick it.";
const TWICE = "A task is in the list twice.";
const MANAGES =
  "Clip can only be given by somebody who manages Resources. Untick it.";
const ONESELF = "You can't give Clip to yourself. Untick it.";

let t: T;
let hr: Person;
/** Saves the resources, so that HR's own permissions can be taken away. */
let developer: Person;
let worker: Person;
beforeEach(async () => {
  t = setup();
  hr = await person(t, "hr");
  developer = await person(t, "developer");
  worker = await person(t, "employee");
});

const override = (
  permission: Permission,
  effect: "grant" | "deny",
  userId = hr.id,
) =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      userId,
      permission,
      effect,
      reason: "test",
      grantedBy: developer.id,
      createdAt: 1,
    }),
  );
const noResources = () => override("resources.manage", "deny");

async function upload(what: ResourceFile) {
  const { token } = developer;
  const id = await t.mutation(api.resources.startUpload, {
    token,
    what,
    size: 9,
  });
  await t.mutation(api.resources.finishUpload, { token, id });
  return id;
}

type Shared = Pick<Doc<"resources">, "roles" | "people">;
const form = (name: string, shared: Partial<Shared> = {}) => ({
  token: developer.token,
  name,
  description: "",
  topic: "Time clock" as const,
  credit: "",
  roles: [],
  people: [],
  ...shared,
});

async function newVideo(
  name = "Clip",
  shared?: Partial<Shared>,
): Promise<Video> {
  const resourceId = await t.mutation(api.resources.create, {
    ...form(name, shared),
    kind: "video",
    file: await upload("video"),
    captions: await upload("captions"),
    cover: await upload("cover"),
  });
  const task = await t.run((ctx) =>
    ctx.db
      .query("onboardingTasks")
      .withIndex("by_resource", (q) => q.eq("resourceId", resourceId))
      .unique(),
  );
  return { resourceId, taskId: task?._id as TaskId };
}
/** Saves the video again with a new file, captions and cover. */
async function replaceFiles(id: ResourceId) {
  const { token } = developer;
  const page = await t.query(api.resources.get, { token, id });
  await t.mutation(api.resources.update, {
    ...form("Clip"),
    id,
    seen: page?.manage?.updatedAt ?? 0,
    file: await upload("video"),
    captions: await upload("captions"),
    cover: await upload("cover"),
  });
}
const newPage = (title = "Page") =>
  t.run((ctx) =>
    saveDocument(ctx, developer.id, {
      kind: "acknowledge",
      title,
      audience: "both",
      files: {
        bucket: "signing",
        file: { key: `secret/${title}`, sha256: "a".repeat(64), bytes: 9 },
      },
    }),
  );
const remove = (id: ResourceId, typedName = "Clip") =>
  t.mutation(api.resources.remove, { token: developer.token, id, typedName });
const retire = (taskId: TaskId) =>
  t.run((ctx) => ctx.db.patch(taskId, { active: false }));

const give = (
  resources: Ask[],
  taskIds: TaskId[] = [],
  {
    token = hr.token,
    userId = worker.id,
  }: { token?: string; userId?: UserId } = {},
) =>
  t.mutation(api.onboarding.assign, {
    token,
    userId,
    taskIds,
    resources,
  });
const direct = (
  taskId: TaskId,
  required?: boolean,
  { token } = hr,
  userId = worker.id,
) =>
  t.run(async (ctx) =>
    assignVersion(
      ctx,
      await requireSession(ctx, token),
      userId,
      taskId,
      required,
    ),
  );
const close = (assignmentId: Id<"onboardingAssignments">) =>
  t.mutation(api.onboarding.closeTask, {
    token: hr.token,
    assignmentId,
    reason: "Not needed any more",
  });

const stored = () =>
  t.run(async (ctx) => ({
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    versions: await ctx.db.query("onboardingVersions").collect(),
    audit: (await ctx.db.query("auditLog").collect()).filter(
      (row) => row.action === "onboarding.assigned",
    ),
  }));
/** The versions whose files were asked for, in order. */
const asked = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("onboardingFiles").collect()).map(({ key }) => key),
  );
/** Forgets what was asked so far, such as by saving the video. */
const forgetAsked = () =>
  t.run(async (ctx) => {
    for (const { _id } of await ctx.db.query("onboardingFiles").collect()) {
      await ctx.db.delete(_id);
    }
  });
const currentVersion = async (taskId: TaskId) =>
  (await t.run((ctx) => ctx.db.get(taskId)))?.currentVersion;
/** Where the video, captions and cover of the version of now are kept. */
const keysOfNow = (taskId: TaskId) =>
  t.run(async (ctx) => {
    const id = (await ctx.db.get(taskId))?.currentVersion;
    const version = id && (await ctx.db.get(id));
    if (!version?.captions || !version.cover) throw new Error("files missing");
    return [version.file.key, version.captions.key, version.cover.key];
  });

/** Refused with exactly this, nothing is written and no file asked for. */
async function refused(call: () => Promise<unknown>, message: string) {
  const before = await stored();
  await forgetAsked();
  await expect(call()).rejects.toMatchObject({ data: message });
  expect(await stored()).toEqual(before);
  expect(await asked()).toEqual([]);
}

describe("giving a video", () => {
  test.each([
    ["required when nothing is said", undefined],
    ["required", true],
    ["optional", false],
  ])(
    "%s: the row, one audit row, and its files asked for once",
    async (_, required) => {
      const { resourceId, taskId } = await newVideo();
      await forgetAsked();
      expect(await give([{ resourceId, required }])).toEqual({ given: 1 });

      const { assignments, audit } = await stored();
      const versionId = await currentVersion(taskId);
      const optional = required === false ? { required: false } : {};
      const row = {
        _id: expect.any(String),
        _creationTime: expect.any(Number),
      };
      expect(assignments).toEqual([
        {
          ...row,
          ...optional,
          userId: worker.id,
          taskId,
          versionId,
          kind: "video",
          order: 1,
          assignedBy: hr.id,
          assignedAt: expect.any(Number),
          state: "open",
        },
      ]);
      expect(audit).toEqual([
        {
          ...row,
          at: expect.any(Number),
          actorId: hr.id,
          action: "onboarding.assigned",
          targetId: worker.id,
          after: {
            assignmentId: assignments[0]?._id,
            taskId,
            versionId,
            ...optional,
          },
        },
      ]);
      expect(await asked()).toEqual([versionId]);
    },
  );

  test("by its task it is given too, and always required", async () => {
    const { taskId } = await newVideo();
    expect(await give([], [taskId])).toEqual({ given: 1 });
    expect((await stored()).assignments[0]).not.toHaveProperty("required");
  });

  test("papers and videos in one call, papers first", async () => {
    const [page, clip] = [await newPage(), await newVideo()];
    await forgetAsked();
    const ask = { resourceId: clip.resourceId, required: false };
    expect(await give([ask], [page])).toEqual({ given: 2 });
    const { assignments } = await stored();
    expect(assignments.map(({ taskId }) => taskId)).toEqual([
      page,
      clip.taskId,
    ]);
    expect(assignments[0]).not.toHaveProperty("required");
    expect(assignments[1]?.required).toBe(false);
    // A paper's file isn't asked for, also not when both are open already.
    const version = await currentVersion(clip.taskId);
    expect(await asked()).toEqual([version]);
    await forgetAsked();
    expect(await give([ask], [page])).toEqual({ given: 0 });
    expect(await asked()).toEqual([version]);
  });

  test("after a call without `resources`, as an older page sends it, only the video is new", async () => {
    const page = await newPage();
    const clip = await newVideo();
    const call = { token: hr.token, userId: worker.id };
    expect(
      await t.mutation(api.onboarding.assign, { ...call, taskIds: [page] }),
    ).toEqual({ given: 1 });
    await refused(
      () => t.mutation(api.onboarding.assign, { ...call, taskIds: [] }),
      "Tick at least one task.",
    );
    expect(await give([{ resourceId: clip.resourceId }], [page])).toEqual({
      given: 1,
    });
  });

  test("the person doesn't get to open it in Resources", async () => {
    const { resourceId: id } = await newVideo();
    await give([{ resourceId: id }]);
    const { token } = worker;
    expect(await t.query(api.resources.get, { token, id })).toBeNull();
    for (const part of ["file", "captions", "cover"] as const) {
      expect(
        await t.mutation(api.resources.openFile, { token, id, part }),
      ).toBeNull();
    }
  });
});

test.each([
  ["an optional video doesn't hold", false],
  ["a required video holds", true],
])("%s the finished mark back", async (_, required) => {
  await t.run((ctx) =>
    ctx.db.patch(worker.id, {
      starterList: { at: 1, role: "employee", workType: "contractor" },
    }),
  );
  const { resourceId } = await newVideo();
  await give([{ resourceId, required }], [await newPage()]);
  const [page, video] = (await stored()).assignments;
  const isMarked = () =>
    t.run(async (ctx) => {
      const row = await ctx.db.get(worker.id);
      return row?.onboardedAt !== undefined;
    });

  await close(page?._id as Id<"onboardingAssignments">);
  expect(await isMarked()).toBe(!required);
  await close(video?._id as Id<"onboardingAssignments">);
  expect(await isMarked()).toBe(true);
});

describe("a video the caller can't see", () => {
  test("is refused like one that is gone, in every state and before anything else about it", async () => {
    const page = await newPage();
    const [fresh, open, optional, retired] = [
      await newVideo("Fresh"),
      await newVideo("Open"),
      await newVideo("Optional"),
      await newVideo("Retired"),
    ];
    const gone = await newVideo();
    await remove(gone.resourceId);
    await give([
      { resourceId: open.resourceId },
      { resourceId: optional.resourceId, required: false },
    ]);
    await retire(retired.taskId);
    await noResources();

    for (const { resourceId, taskId } of [
      fresh,
      open,
      optional,
      retired,
      gone,
    ]) {
      expect(
        await t.query(api.resources.get, { token: hr.token, id: resourceId }),
      ).toBeNull();
      for (const required of [undefined, true, false]) {
        const ask = { resourceId, required };
        await refused(() => give([ask]), NO_VIDEO);
        await refused(() => give([ask, ask]), NO_VIDEO);
        await refused(() => give([ask], [page]), NO_VIDEO);
        await refused(() => give([ask], [page, page]), NO_VIDEO);
        await refused(() => direct(taskId, required), NO_TASK);
      }
      await refused(() => give([], [taskId]), NO_TASK);
      await refused(() => give([], [taskId, taskId]), NO_TASK);
      await refused(() => give([], [page, taskId]), NO_TASK);
      await refused(() => give([{ resourceId }], [taskId]), NO_TASK);
    }
  });

  test("seeing it isn't enough to give it", async () => {
    const { resourceId } = await newVideo("Clip", { roles: ["employee"] });
    const { token } = worker;
    expect(
      await t.query(api.resources.get, { token, id: resourceId }),
    ).not.toBeNull();
    await refused(
      () => give([{ resourceId }], [], { token }),
      "You do not have access to that.",
    );
    await refused(
      () => give([{ resourceId }], [], { userId: developer.id }),
      "You do not have access to that.",
    );
  });
});

/** Refused with `message` in every way there is to give it, by its task with
 * `byTask`. A paper beside it isn't given either. */
async function refusedEveryWay(
  { resourceId, taskId }: Video,
  message: string,
  who: Person,
  userId: UserId = worker.id,
  byTask = message,
) {
  const to = { token: who.token, userId };
  const page = await newPage();
  for (const required of [undefined, true, false]) {
    const ask = { resourceId, required };
    await refused(() => give([ask], [], to), message);
    await refused(() => give([ask], [page], to), message);
    await refused(() => direct(taskId, required, who, userId), byTask);
  }
  await refused(() => give([], [taskId], to), byTask);
  await refused(() => give([], [page, taskId], to), byTask);
  await refused(() => give([], [taskId, page], to), byTask);
}

describe("who may give a video", () => {
  test.each(["role", "name"])(
    "a manager it is shared with by %s only once they manage resources",
    async (by) => {
      const manager = await person(t, "manager");
      await override("onboarding.manage", "grant", manager.id);
      const clip = await newVideo(
        "Clip",
        by === "role" ? { roles: ["manager"] } : { people: [manager.id] },
      );
      const hidden = await newVideo("Hidden");
      const { token } = manager;
      expect(
        await t.query(api.resources.get, { token, id: clip.resourceId }),
      ).not.toBeNull();
      await refusedEveryWay(clip, MANAGES, manager);

      // One they can't see is named first, wherever it is in the list.
      const both = [clip, hidden].map(({ resourceId }) => ({ resourceId }));
      const to = { token };
      await refused(() => give(both, [], to), NO_VIDEO);
      await refused(() => give(both.reverse(), [], to), NO_VIDEO);
      await refused(() => give([], [clip.taskId, hidden.taskId], to), NO_TASK);

      await override("resources.manage", "grant", manager.id);
      expect(await give(both, [], to)).toEqual({ given: 2 });
    },
  );

  test("not HR once managing resources is taken away, also when it is open already", async () => {
    const clip = await newVideo("Clip", { people: [hr.id] });
    const other = await newVideo("Other", { people: [hr.id] });
    await give([{ resourceId: other.resourceId }]);
    await noResources();
    await refusedEveryWay(clip, MANAGES, hr);
    const message = MANAGES.replace("Clip", "Other");
    await refused(() => give([{ resourceId: other.resourceId }]), message);
    await refused(() => give([], [other.taskId]), message);
    await refused(() => give([], [other.taskId, other.taskId]), message);
    // Papers need only what they needed before.
    expect(await give([], [await newPage("Another")])).toEqual({ given: 1 });
  });

  test("the owner by their role, but HR in the same place not", async () => {
    const owner = await person(t, "owner");
    const clip = await newVideo("Clip", { people: [owner.id, hr.id] });
    const hidden = await newVideo("Hidden");
    await noResources();
    await override("resources.manage", "deny", owner.id);
    await refusedEveryWay(clip, MANAGES, hr);
    await refused(
      () =>
        give([{ resourceId: hidden.resourceId }], [], { token: owner.token }),
      NO_VIDEO,
    );
    expect(
      await give([{ resourceId: clip.resourceId }], [], { token: owner.token }),
    ).toEqual({ given: 1 });
  });

  test.each(["employee", "manager", "hr", "owner", "developer"] as const)(
    "nobody gives one to themselves: %s",
    async (role) => {
      const self = worker;
      await t.run((ctx) => ctx.db.patch(self.id, { role }));
      await override("onboarding.manage", "grant", self.id);
      await override("resources.manage", "grant", self.id);
      const clip = await newVideo();
      await refusedEveryWay(clip, ONESELF, self, self.id);

      // Nor is anything done when they have it already.
      const to = { token: self.token, userId: self.id };
      const ask = { resourceId: clip.resourceId };
      await give([ask], [], { ...to, token: developer.token });
      await refused(() => give([ask], [], to), ONESELF);
      await refused(() => give([], [clip.taskId], to), ONESELF);

      // One that is gone gets the answer everybody gets.
      const gone = await newVideo("Gone");
      await remove(gone.resourceId, "Gone");
      await refusedEveryWay(gone, NO_VIDEO, self, self.id, NO_TASK);
      expect(await give([], [await newPage("Another")], to)).toEqual({
        given: 1,
      });
    },
  );
});

describe("a video that is open already", () => {
  test("as optional, asked for as required: refused, and it stays as it was", async () => {
    const page = await newPage();
    const { resourceId, taskId } = await newVideo();
    await give([{ resourceId, required: false }]);
    const message =
      "Clip is already open for this person as optional. Untick it, or close that one first.";
    await refused(() => give([{ resourceId }]), message);
    await refused(() => give([{ resourceId, required: true }]), message);
    await refused(() => give([], [taskId]), message);
    await refused(() => give([], [page, taskId]), message);
    expect((await stored()).assignments).toMatchObject([
      { taskId, required: false, state: "open" },
    ]);
  });

  test.each([
    ["required", true, true],
    ["required, asked for as optional", true, false],
    ["optional", false, false],
  ])(
    "as %s: skipped and unchanged, and its files are asked for again",
    async (_, first, again) => {
      const { resourceId, taskId } = await newVideo();
      await give([{ resourceId, required: first }]);
      const before = await stored();
      await forgetAsked();
      expect(await give([{ resourceId, required: again }])).toEqual({
        given: 0,
      });
      expect(await stored()).toEqual(before);
      expect(await asked()).toEqual([await currentVersion(taskId)]);
    },
  );

  test("a newer version of it is the one that is asked for", async () => {
    const { resourceId, taskId } = await newVideo();
    await give([{ resourceId }]);
    const first = await currentVersion(taskId);
    await replaceFiles(resourceId);
    const second = await currentVersion(taskId);
    expect(second).not.toBe(first);
    await forgetAsked();
    await give([{ resourceId }]);
    expect(await asked()).toEqual([second]);
  });

  test("with its files replaced and given out to delete, it starts with the new ones", async () => {
    const { resourceId, taskId } = await newVideo();
    await give([{ resourceId }]);
    const old = await keysOfNow(taskId);
    await replaceFiles(resourceId);
    const second = await currentVersion(taskId);
    const now = await keysOfNow(taskId);
    await t.run(async (ctx) => {
      for (const { _id } of await ctx.db.query("looseFiles").collect()) {
        await ctx.db.patch(_id, { deleteAt: Date.now() });
      }
    });
    const { token } = developer;
    const due = await t.mutation(api.resources.looseFiles, { token, gone: [] });
    expect(due.map(({ key }) => key).sort()).toEqual([...old].sort());

    await t.run(async (ctx) => {
      const read = { state: "ready", etag: "e", size: 9, readAt: 1 } as const;
      for (const [index, key] of now.entries()) {
        const length = index === 0 ? { lengthMs: 61_000 } : {};
        await ctx.db.insert("onboardingFiles", { key, ...read, ...length });
      }
    });
    const [row] = (await stored()).assignments;
    expect(
      await t.mutation(api.onboarding.start, {
        token: worker.token,
        assignmentId: row?._id as Id<"onboardingAssignments">,
      }),
    ).toMatchObject({ versionId: second });
    expect(now.filter((key) => old.includes(key))).toEqual([]);
  });

  test("and started: skipped, and nothing is asked for", async () => {
    const { resourceId } = await newVideo();
    await give([{ resourceId }]);
    const [row] = (await stored()).assignments;
    await t.run((ctx) =>
      ctx.db.patch(row?._id as Id<"onboardingAssignments">, { startedAt: 5 }),
    );
    await forgetAsked();
    expect(await give([{ resourceId }])).toEqual({ given: 0 });
    expect(await asked()).toEqual([]);
  });

  test("once closed it can be given again as optional, and the old one stays", async () => {
    const { resourceId } = await newVideo();
    await give([{ resourceId }]);
    const [first] = (await stored()).assignments;
    await close(first?._id as Id<"onboardingAssignments">);
    const before = await stored();
    expect(await give([{ resourceId, required: false }])).toEqual({ given: 1 });
    const after = await stored();
    expect(after.assignments).toHaveLength(2);
    expect(after.assignments[0]).toEqual(before.assignments[0]);
    expect(after.assignments[0]).not.toHaveProperty("required");
    expect(after.assignments[1]).toMatchObject({
      required: false,
      state: "open",
      order: 2,
    });
    expect(after.versions).toEqual(before.versions);
    expect(after.audit.slice(0, 1)).toEqual(before.audit);
    expect(after.audit).toHaveLength(2);
  });
});

describe("all of them or none", () => {
  test("a good one before a bad one isn't given, and no file is asked for", async () => {
    const page = await newPage();
    const [good, retired] = [await newVideo("Good"), await newVideo("Old")];
    await retire(retired.taskId);
    await refused(
      () =>
        give(
          [{ resourceId: good.resourceId }, { resourceId: retired.resourceId }],
          [page],
        ),
      "Old is no longer in use. Untick it.",
    );
  });

  test("the same one twice, also once as a task and once as a video", async () => {
    const { resourceId, taskId } = await newVideo();
    await refused(() => give([{ resourceId }, { resourceId }]), TWICE);
    await refused(
      () => give([{ resourceId }, { resourceId, required: false }]),
      TWICE,
    );
    await refused(() => give([{ resourceId }], [taskId]), TWICE);
  });

  test("50 at most, both kinds together", async () => {
    const pages: TaskId[] = [];
    for (let i = 0; i < 49; i += 1) pages.push(await newPage(`Page ${i}`));
    const [clip, other] = [await newVideo(), await newVideo("Other")];
    const LIMIT = "Give at most 50 tasks at a time.";
    const both = [clip, other].map(({ resourceId }) => ({ resourceId }));
    await refused(() => give(both, pages), LIMIT);
    expect(await give(both.slice(1), pages)).toEqual({ given: 50 });
  });
});

describe("what isn't a video to give", () => {
  test("a link", async () => {
    const resourceId = await t.mutation(api.resources.create, {
      ...form("Safety rules"),
      kind: "link",
      url: "https://example.com/rules",
    });
    await refused(
      () => give([{ resourceId }]),
      "Safety rules isn't a video. Untick it.",
    );
  });

  test("a PDF", async () => {
    const resourceId = await t.mutation(api.resources.create, {
      ...form("Handbook"),
      kind: "pdf",
      file: await upload("pdf"),
    });
    await refused(
      () => give([{ resourceId }]),
      "Handbook isn't a video. Untick it.",
    );
  });

  test("a video from before saving one made its task", async () => {
    const { resourceId, taskId } = await newVideo();
    await t.run((ctx) => ctx.db.delete(taskId));
    await refused(
      () => give([{ resourceId }]),
      "Clip has no task yet. Save it in Resources again first, or untick it.",
    );
  });

  test("a video's task that isn't in Resources", async () => {
    const { taskId } = await newVideo();
    await t.run((ctx) => ctx.db.patch(taskId, { resourceId: undefined }));
    const message = "Clip isn't in Resources. Untick it.";
    await refused(() => give([], [taskId]), message);
    await refused(() => direct(taskId), message);
  });

  test("a paper can't be optional, for the owner neither", async () => {
    const owner = await person(t, "owner");
    const page = await newPage();
    for (const who of [hr, owner]) {
      await refused(() => direct(page, false, who), "Page can't be optional.");
    }
    expect(await direct(page, true)).not.toHaveProperty("required");
  });
});

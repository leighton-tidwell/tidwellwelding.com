import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ResourceFile } from "./lib/resources";
import { person, setup, type T } from "./testing.setup";

/** Which file of a video task a person may open. */

type Person = Awaited<ReturnType<typeof person>>;
type AssignmentId = Id<"onboardingAssignments">;
const PARTS = ["file", "captions", "cover"] as const;

let t: T;
let hr: Person;
let me: Person;
beforeEach(async () => {
  t = setup();
  hr = await person(t, "hr");
  me = await person(t, "employee");
});

const FORM = {
  name: "How do I clock in and out?",
  description: "",
  topic: "Time clock" as const,
  credit: "",
  roles: [],
  people: [],
};

async function upload(what: ResourceFile) {
  const id = await t.mutation(api.resources.startUpload, {
    token: hr.token,
    what,
    size: 9,
  });
  await t.mutation(api.resources.finishUpload, { token: hr.token, id });
  const row = await t.run((ctx) => ctx.db.get(id));
  return { id, key: row?.key as string };
}

const uploadAll = async () => ({
  file: await upload("video"),
  captions: await upload("captions"),
  cover: await upload("cover"),
});
type Uploads = Awaited<ReturnType<typeof uploadAll>>;
const idsOf = ({ file, captions, cover }: Uploads) => ({
  file: file.id,
  captions: captions.id,
  cover: cover.id,
});

/** A video in Resources, with the task that saving it made. */
async function newVideo() {
  const files = await uploadAll();
  const resourceId = await t.mutation(api.resources.create, {
    token: hr.token,
    kind: "video",
    seconds: 57,
    ...FORM,
    ...idsOf(files),
  });
  const task = await t.run((ctx) =>
    ctx.db
      .query("onboardingTasks")
      .withIndex("by_resource", (q) => q.eq("resourceId", resourceId))
      .unique(),
  );
  return { resourceId, files, task: task as Doc<"onboardingTasks"> };
}

/** The task as somebody has it, by hand: a video can't be given yet. */
const give = (
  task: Doc<"onboardingTasks">,
  fields: Partial<Doc<"onboardingAssignments">> = {},
) =>
  t.run((ctx) =>
    ctx.db.insert("onboardingAssignments", {
      userId: me.id,
      taskId: task._id,
      versionId: task.currentVersion as Id<"onboardingVersions">,
      kind: task.kind,
      order: 1,
      assignedBy: hr.id,
      assignedAt: 1,
      startedAt: 2,
      state: "open",
      ...fields,
    }),
  );

const ask = (id: string, part: string = "file", token = me.token) =>
  t.query(api.onboarding.fileFor, { token, id, part });
const keysOf = async (id: AssignmentId) => {
  const found = await Promise.all(PARTS.map((part) => ask(id, part)));
  return found.map((file) => file?.key);
};
const keysIn = (files: Uploads) => PARTS.map((part) => files[part].key);

test("a started video gives its three files, not yet read", async () => {
  const { task, files } = await newVideo();
  const id = await give(task);
  const common = { name: FORM.name, etag: null, size: null };
  expect(await ask(id, "file")).toEqual({
    ...common,
    key: files.file.key,
    type: "video/mp4",
  });
  expect(await ask(id, "captions")).toEqual({
    ...common,
    key: files.captions.key,
    type: "text/vtt; charset=utf-8",
  });
  expect(await ask(id, "cover")).toEqual({
    ...common,
    key: files.cover.key,
    type: "image/jpeg",
  });
});

test("a finished video still opens", async () => {
  const { task, files } = await newVideo();
  const id = await give(task, { state: "done", finishedAt: 3 });
  expect(await keysOf(id)).toEqual(keysIn(files));
});

test("a video opens only from its start, also one with just a row of watching", async () => {
  const { task, files } = await newVideo();
  const id = await give(task, { startedAt: undefined });
  expect(await keysOf(id)).toEqual([undefined, undefined, undefined]);
  await t.run((ctx) =>
    ctx.db.insert("onboardingWatches", {
      assignmentId: id,
      userId: me.id,
      playing: false,
      furthestMs: 0,
      play: 1,
      report: 1,
      positionMs: 0,
      reportedAt: 1,
    }),
  );
  expect(await keysOf(id)).toEqual(keysIn(files));
});

test("the version somebody started stays theirs when the video changes", async () => {
  const { resourceId, task, files } = await newVideo();
  const id = await give(task);
  const save = async (form: object) => {
    const page = await t.query(api.resources.get, {
      token: hr.token,
      id: resourceId,
    });
    await t.mutation(api.resources.update, {
      token: hr.token,
      id: resourceId,
      seen: page?.manage?.updatedAt ?? 0,
      ...FORM,
      ...form,
    });
  };
  await save({ name: "Clocking in", ...idsOf(await uploadAll()) });
  expect(await keysOf(id)).toEqual(keysIn(files));
  expect((await ask(id))?.name).toBe(FORM.name);

  await save({ captions: null, cover: null });
  expect(await keysOf(id)).toEqual(keysIn(files));
  // Whoever starts the newest version has no such parts.
  const now = await t.run((ctx) => ctx.db.get(task._id));
  const other = await give(now as Doc<"onboardingTasks">);
  expect(await ask(other, "file")).not.toBeNull();
  expect(await ask(other, "captions")).toBeNull();
  expect(await ask(other, "cover")).toBeNull();
});

describe("nothing opens", () => {
  let id: AssignmentId;
  let video: Awaited<ReturnType<typeof newVideo>>;
  beforeEach(async () => {
    video = await newVideo();
    id = await give(video.task);
    // So that each refusal below has only its own reason.
    expect(await ask(id)).not.toBeNull();
  });

  test.each(["hr", "owner", "developer"] as const)(
    "for %s, who is above the person",
    async (role) => {
      const { token } = role === "hr" ? hr : await person(t, role);
      for (const part of PARTS) expect(await ask(id, part, token)).toBeNull();
    },
  );

  test.each(["waived", "paper", "declined"] as const)(
    "once the task has ended as %s",
    async (state) => {
      await t.run((ctx) =>
        ctx.db.patch(id, { state, ended: { by: hr.id, at: 3, reason: "x" } }),
      );
      for (const part of PARTS) expect(await ask(id, part)).toBeNull();
    },
  );

  test("for a document, or a video that isn't from Resources", async () => {
    // No code makes such a task for a PDF yet.
    await t.run((ctx) => ctx.db.patch(video.task._id, { kind: "acknowledge" }));
    expect(await ask(id)).toBeNull();
    await t.run((ctx) =>
      ctx.db.patch(video.task._id, { kind: "video", resourceId: undefined }),
    );
    expect(await ask(id)).toBeNull();
  });

  test("for an address that is wrong", async () => {
    const { resourceId, task } = video;
    const ids = [resourceId, task._id, task.currentVersion, me.id];
    for (const wrong of [...ids, "made-up", ""]) {
      expect(await ask(String(wrong)), wrong).toBeNull();
    }
    for (const wrong of ["secret", "File", "resourceId", "constructor", ""]) {
      expect(await ask(id, wrong), wrong).toBeNull();
    }
  });

  test("without a sign-in that still holds", async () => {
    expect(await ask(id, "file", "guess")).toBeNull();
    await t.run((ctx) => ctx.db.patch(me.id, { status: "deactivated" }));
    expect(await ask(id)).toBeNull();
    await t.run((ctx) => ctx.db.patch(me.id, { status: "active" }));
    expect(await ask(id)).not.toBeNull();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 366 * 86_400_000 });
    expect(await ask(id)).toBeNull();
    vi.useRealTimers();
    await t.mutation(api.auth.logout, { token: me.token });
    expect(await ask(id)).toBeNull();
  });
});

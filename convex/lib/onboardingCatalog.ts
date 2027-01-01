import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { sha256Hex } from "../auth";
import type { Access } from "./access";
import { writeAudit } from "./audit";
import { type Audience, HIDDEN, type TaskKind } from "./onboarding";
import { askToReadFiles } from "./onboardingFiles";
import type { ReadyDraft } from "./paperDrafts";
import { dayAt } from "./paperWords";
import type { Permission } from "./permissions";

/**
 * The list of onboarding tasks and their numbered versions. Nothing here is a
 * public function, and nothing deletes a task or changes a version.
 */

type Version = Doc<"onboardingVersions">;
export type PinnedFile = Extract<Version["file"], { sha256: string }>;

/** What a version pins, other than a resource's (`saveResourceTask`). Only
 * server code may make one: a public function never passes on a key, size or
 * fingerprint it was sent. Every file has a new key of its own, one that no
 * other file ever had; that is up to whoever stores it. So are the limit on a
 * file's size, and not letting an older video, or one from another resource,
 * take a newer one's place: nothing here checks those. */
export type TaskFiles = Pick<
  Version,
  "bucket" | "file" | "captions" | "cover" | "seconds" | "resourceId"
>;

const MAX_TITLE = 120;

export function requireTitle(typed: string): string {
  const title = typed.trim();
  if (!/[\p{L}\p{N}]/u.test(title)) throw new ConvexError("Enter a title.");
  if (title.length > MAX_TITLE) {
    throw new ConvexError(
      `Keep the title to ${MAX_TITLE} characters or fewer.`,
    );
  }
  if (HIDDEN.test(title)) {
    throw new ConvexError(
      "The title has a hidden character in it. Type it instead of pasting it, and leave out emoji.",
    );
  }
  return title;
}

export const NO_TASK = "That task doesn't exist.";

export async function requireTask(
  ctx: Pick<QueryCtx, "db">,
  taskId: Id<"onboardingTasks">,
): Promise<Doc<"onboardingTasks">> {
  const task = await ctx.db.get(taskId);
  if (!task) throw new ConvexError(NO_TASK);
  return task;
}

export function requirePermission(access: Access, permission: Permission) {
  if (!access.permissions.has(permission)) {
    throw new ConvexError("You do not have access to that.");
  }
}

/** A video task opens a video to everyone it is given to, so making one also
 * takes the right to share videos. Nobody makes a W-9 task or gives it a
 * version this way: only `makeW9Task` does. */
function requireMayPublish(access: Access, kind: TaskKind) {
  requirePermission(access, "onboarding.manage");
  if (kind === "taxform") {
    throw new ConvexError("The W-9 can't be made or changed here.");
  }
  if (kind === "video") requirePermission(access, "resources.manage");
}

/** Nobody makes a document or gives it a version this way. Asked last, right
 * before a row is saved, so a mistake in the rest still gets its own answer. */
function requireNotDocument(kind: TaskKind) {
  if (kind === "sign" || kind === "acknowledge") {
    throw new ConvexError("A document can't be made or changed here.");
  }
}

/** Saving the resource makes its task's versions, so no one else may. */
export function requireNotFromResource({ resourceId }: Doc<"onboardingTasks">) {
  if (resourceId) {
    throw new ConvexError(
      "This task is a video in Resources. Change its name or its files there.",
    );
  }
}

/** Whether a starter key points at the task. */
export async function isStarter(
  ctx: Pick<QueryCtx, "db">,
  taskId: Id<"onboardingTasks">,
): Promise<boolean> {
  // One row for each key, so no index.
  const starter = await ctx.db
    .query("onboardingStarterTasks")
    .filter((q) => q.eq(q.field("taskId"), taskId))
    .first();
  return starter !== null;
}

/** A task that a starter key points at stays in use and is never replaced, and
 * its video stays in Resources (docs/onboarding-starter-tasks.md). It can still
 * get a new version. */
export async function requireNotStarter(
  ctx: Pick<QueryCtx, "db">,
  taskId: Id<"onboardingTasks">,
): Promise<void> {
  if (await isStarter(ctx, taskId)) {
    throw new ConvexError("This is a starter task. Ask the owner.");
  }
}

/** The one task of a video in Resources. */
export const taskOfResource = (
  ctx: Pick<QueryCtx, "db">,
  resourceId: Id<"resources">,
) =>
  ctx.db
    .query("onboardingTasks")
    .withIndex("by_resource", (q) => q.eq("resourceId", resourceId))
    .first();

/** Whether it is the task of a video that was deleted in Resources. */
export const isVideoGone = async (
  ctx: Pick<QueryCtx, "db">,
  { resourceId }: Pick<Doc<"onboardingTasks">, "resourceId">,
): Promise<boolean> =>
  resourceId !== undefined && (await ctx.db.get(resourceId)) === null;

/** False for a retired task, and for one whose video is gone from Resources,
 * whatever its row says. */
export const isInUse = async (
  ctx: Pick<QueryCtx, "db">,
  task: Pick<Doc<"onboardingTasks">, "active" | "resourceId">,
): Promise<boolean> => task.active && !(await isVideoGone(ctx, task));

/** Retires a task that is in use, or brings a retired one back. Checks nothing:
 * that is up to the caller. */
export async function saveActive(
  ctx: MutationCtx,
  savedBy: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
  active: boolean,
): Promise<void> {
  await ctx.db.patch(taskId, { active, updatedAt: Date.now() });
  await writeAudit(ctx, {
    actorId: savedBy,
    action: "onboarding.task.updated",
    recordId: taskId,
    before: { active: !active },
    after: { active },
  });
}

async function latestVersion(
  ctx: MutationCtx,
  taskId: Id<"onboardingTasks">,
): Promise<Version | null> {
  return await ctx.db
    .query("onboardingVersions")
    .withIndex("by_task", (q) => q.eq("taskId", taskId))
    .order("desc")
    .first();
}

/** The files as they are stored, or an error when they can't belong to this
 * kind. Not worded for people: only server code can get these wrong. */
async function requireFiles(
  ctx: MutationCtx,
  kind: TaskKind,
  files: TaskFiles,
): Promise<TaskFiles> {
  const { bucket, file, captions, cover, seconds, resourceId } = files;
  if (bucket !== (kind === "video" ? "resources" : "signing")) {
    throw new Error(`A task to ${kind} can't have a file in ${bucket}`);
  }
  if (
    kind !== "video" &&
    [captions, cover, seconds, resourceId].some((part) => part !== undefined)
  ) {
    throw new Error("A document is one file and nothing else");
  }
  if (seconds !== undefined && !(Number.isFinite(seconds) && seconds >= 0)) {
    throw new Error("Not a length for a video");
  }
  const pinned = [file, captions, cover].filter((part) => part !== undefined);
  for (const part of pinned) {
    const { key, sha256 = "", bytes = 0 }: Partial<PinnedFile> = part;
    // A version can't be corrected later, so a bad one must not get in.
    if (
      !key ||
      !/^[0-9a-f]{64}$/.test(sha256) ||
      !Number.isSafeInteger(bytes) ||
      bytes <= 0
    ) {
      throw new Error("A pinned file needs its key, SHA-256 and size");
    }
  }
  if (kind === "video") {
    // A resource's file can be replaced or deleted, so a version made here has
    // a copy. Only `saveResourceTask` points at the file itself.
    const resources = await ctx.db.query("resources").collect();
    // One that is gone is fine: the copy may outlive it.
    if (resources.some((r) => r._id === resourceId && r.kind !== "video")) {
      throw new Error("Only a video can be a video task");
    }
    // Loose files are deleted once their time is up, unless they are needed by
    // then.
    const loose = await ctx.db.query("looseFiles").collect();
    const theirs = [
      ...resources.flatMap((r) => [r.file, r.captions, r.cover]),
      ...loose.map((l) => l.key),
    ];
    if (pinned.some(({ key }) => theirs.includes(key))) {
      throw new Error("A version needs its own copy of a resource's file");
    }
  }
  return { bucket, file, captions, cover, seconds, resourceId };
}

/** Saves a task with its version 1, already checked. No `actorId` when nobody is
 * signed in. */
async function saveTask(
  ctx: MutationCtx,
  task: Pick<
    Doc<"onboardingTasks">,
    "kind" | "title" | "audience" | "createdBy"
  > & {
    files: TaskFiles;
    actorId?: Id<"adminUsers">;
    /** What the audit log says on top of the rest. */
    noted?: Record<string, string>;
  },
): Promise<{
  taskId: Id<"onboardingTasks">;
  versionId: Id<"onboardingVersions">;
}> {
  const { kind, title, audience, createdBy, files, actorId, noted } = task;
  const now = Date.now();
  const taskId = await ctx.db.insert("onboardingTasks", {
    kind,
    title,
    audience,
    active: true,
    createdBy,
    updatedAt: now,
  });
  const versionId = await ctx.db.insert("onboardingVersions", {
    ...files,
    taskId,
    number: 1,
    title,
    createdBy,
    createdAt: now,
  });
  await ctx.db.patch(taskId, { currentVersion: versionId });
  await writeAudit(ctx, {
    actorId,
    action: "onboarding.task.created",
    recordId: taskId,
    after: { kind, title, audience, versionId, number: 1, ...noted },
  });
  return { taskId, versionId };
}

/**
 * A new task with its version 1. The caller needs `onboarding.manage`, and
 * `resources.manage` too for a video. Refuses every document, also one with
 * nothing wrong with it.
 *
 * A document has to say who it is for, and a video can't. Nothing changes that
 * later: a document for other people is a new document.
 *
 * A new edition of a document there is a task for is a next version of the same
 * task, brought back first if it is retired: a refusal counts for the task it was
 * given on. A document to sign that was withdrawn is different: the corrected one
 * is a new text and a new task, and nothing said about the old one counts for it.
 */
export async function makeTask(
  ctx: MutationCtx,
  access: Access,
  task: {
    kind: TaskKind;
    title: string;
    /** Not optional, so that nobody leaves it out without noticing. */
    audience: Audience | undefined;
    files: TaskFiles;
  },
): Promise<Id<"onboardingTasks">> {
  const { kind, audience } = task;
  requireMayPublish(access, kind);
  if (kind === "video") {
    if (audience !== undefined) throw new Error("A video is for everybody");
  } else if (!audience) {
    throw new ConvexError("Choose who the document is for.");
  }
  const title = requireTitle(task.title);
  const files = await requireFiles(ctx, kind, task.files);
  requireNotDocument(kind);
  const createdBy = access.user._id;
  const { taskId } = await saveTask(ctx, {
    kind,
    title,
    audience,
    createdBy,
    files,
    actorId: createdBy,
  });
  return taskId;
}

/** SHA-256 of the IRS's blank Form W-9, revision March 2024. `W9_SHA256` in
 * tax/w9-form.ts has to be the same value. Nothing in tax/ may be imported
 * here. */
const BLANK_W9_SHA256 =
  "2d420cbb4123dcf1fb82595b2359cfbb5d81f00b9df9d359fcc7af361d093f53";

/** The one W-9 task, for contractors, or the one there is already, unchanged.
 * Its version pins the blank form and never holds an answer. Only for
 * convex/w9Task.ts: it checks no permission. */
export async function makeW9Task(
  ctx: MutationCtx,
  createdBy: Id<"adminUsers">,
  file: PinnedFile,
): Promise<{ made: boolean; taskId: Id<"onboardingTasks"> }> {
  if (file.sha256 !== BLANK_W9_SHA256) {
    throw new Error("That file isn't the official blank W-9");
  }
  if (!(await ctx.db.get(createdBy))) throw new Error("No such account");
  const kind = "taxform";
  const tasks = await ctx.db.query("onboardingTasks").collect();
  const existing = tasks.find((task) => task.kind === kind);
  if (existing) return { made: false, taskId: existing._id };
  const { taskId } = await saveTask(ctx, {
    kind,
    title: "W-9",
    audience: "contractor",
    createdBy,
    files: await requireFiles(ctx, kind, { bucket: "signing", file }),
  });
  return { made: true, taskId };
}

/**
 * The document to sign, made from a draft: the task and its version 1, and
 * what signing it means with the consent wording in the approved sample. Needs
 * `onboarding.manage`.
 *
 * Only for `save` in convex/paperPublishing.ts, which checks the rest in the same
 * mutation: that the caller runs signing and looked at both files, that no document
 * has this file yet, that storage still has it, and the password.
 */
export async function makePaperTask(
  ctx: MutationCtx,
  access: Access,
  paper: ReadyDraft,
  approved: {
    sampleSha256: string;
    consentVersion: string;
    consentSha256: string;
  },
): Promise<Id<"onboardingTasks">> {
  requirePermission(access, "onboarding.manage");
  const { storageId, sha256, bytes, pages, words } = paper;
  const { act, statement, editionLabel } = words;
  const { sampleSha256, consentVersion, consentSha256 } = approved;
  const editionDate = dayAt(words.editionDate);
  if (editionDate === undefined) throw new Error("Not a day");
  const by = access.user._id;
  const kind = "sign";
  const { taskId, versionId } = await saveTask(ctx, {
    kind,
    title: requireTitle(words.title),
    audience: words.audience,
    ...{ createdBy: by, actorId: by },
    files: await requireFiles(ctx, kind, {
      bucket: "signing",
      file: { key: storageId, sha256, bytes },
    }),
    noted: {
      ...{ sha256, sampleSha256, act, editionLabel },
      editionDate: words.editionDate,
      statementSha256: await sha256Hex(statement),
      ...{ consentVersion, consentSha256 },
    },
  });
  await ctx.db.insert("signVersions", {
    ...{ versionId, act, statement, editionLabel, editionDate, pages },
    ...{ consentVersion, consentSha256 },
  });
  return taskId;
}

/**
 * The next version of a task, which becomes the current one and gives the task
 * its title. Whoever has an earlier version keeps it. Needs the same
 * permissions as `makeTask`, and refuses a retired task, a resource's and every
 * document.
 *
 * A new edition of a document is a next version of the same task, so an earlier
 * refusal still counts. Only what follows a withdrawn document is a new task.
 */
export async function addVersion(
  ctx: MutationCtx,
  access: Access,
  taskId: Id<"onboardingTasks">,
  version: { title: string; files: TaskFiles },
): Promise<Id<"onboardingVersions">> {
  // Before the task is read, so nobody else learns which tasks exist.
  requirePermission(access, "onboarding.manage");
  const task = await requireTask(ctx, taskId);
  requireMayPublish(access, task.kind);
  requireNotFromResource(task);
  if (!task.active) {
    throw new ConvexError("That task is retired, so it takes no new version.");
  }
  const title = requireTitle(version.title);
  const files = await requireFiles(ctx, task.kind, version.files);
  requireNotDocument(task.kind);
  const latest = await latestVersion(ctx, taskId);
  if (!latest) throw new Error(`No version for task ${taskId}`);
  const now = Date.now();
  const number = latest.number + 1;
  const versionId = await ctx.db.insert("onboardingVersions", {
    ...files,
    taskId,
    number,
    title,
    createdBy: access.user._id,
    createdAt: now,
  });
  await ctx.db.patch(taskId, {
    title,
    currentVersion: versionId,
    updatedAt: now,
  });
  await writeAudit(ctx, {
    actorId: access.user._id,
    action: "onboarding.task.versioned",
    recordId: taskId,
    before: {
      title: task.title,
      versionId: latest._id,
      number: latest.number,
    },
    after: { title, versionId, number },
  });
  return versionId;
}

/**
 * Keeps the one task of a video in Resources up to date. Called in the mutation
 * that saves the resource, after the save, and by `makeMissing`
 * (convex/resourceTasks.ts) for a video without a task. Makes the task with
 * version 1, or adds its next version if the name, video, captions or cover is
 * another one than in the latest. Does nothing for a PDF or a link.
 *
 * `savedBy` is null when nobody saved the resource. The audit row then names no
 * person, and the rows are made under the account that added the resource.
 *
 * It never refuses: whoever may save the resource may do this too, the title is
 * the name as it was saved, and the files are the resource's own. A retired task
 * gets the version as well, and stays retired.
 */
export async function saveResourceTask(
  ctx: MutationCtx,
  savedBy: Id<"adminUsers"> | null,
  resourceId: Id<"resources">,
): Promise<void> {
  const resource = await ctx.db.get(resourceId);
  if (resource?.kind !== "video" || !resource.file) return;
  const { name: title, file, captions, cover, seconds } = resource;
  const createdBy = savedBy ?? resource.createdBy;
  const task = await taskOfResource(ctx, resourceId);
  const latest = task && (await latestVersion(ctx, task._id));
  if (
    latest?.title === title &&
    latest.file.key === file &&
    latest.captions?.key === captions &&
    latest.cover?.key === cover
  ) {
    return;
  }

  const now = Date.now();
  const taskId =
    task?._id ??
    (await ctx.db.insert("onboardingTasks", {
      kind: "video",
      title,
      resourceId,
      active: true,
      createdBy,
      updatedAt: now,
    }));
  const number = (latest?.number ?? 0) + 1;
  const versionId = await ctx.db.insert("onboardingVersions", {
    taskId,
    number,
    title,
    bucket: "resources",
    file: { key: file },
    captions: captions ? { key: captions } : undefined,
    cover: cover ? { key: cover } : undefined,
    seconds,
    resourceId,
    createdBy,
    createdAt: now,
  });
  await ctx.db.patch(taskId, {
    title,
    currentVersion: versionId,
    updatedAt: now,
  });
  await writeAudit(ctx, {
    actorId: savedBy ?? undefined,
    action: task ? "onboarding.task.versioned" : "onboarding.task.created",
    recordId: taskId,
    before: latest
      ? { versionId: latest._id, number: latest.number }
      : undefined,
    after: { resourceId, versionId, number },
  });
  const version = await ctx.db.get(versionId);
  if (version) await askToReadFiles(ctx, [version], createdBy);
}

/**
 * Links a retired document to the new one that took its place, for a document
 * published with the wrong mark. Set once: nothing changes or clears it, and
 * the old one can't be brought back. Its versions and assignments stay as they
 * are, and nobody gets the new one by itself. Never a starter task. Needs
 * `onboarding.manage`.
 *
 * Only for the mutation that publishes the new document, which checks the rest:
 * who may do it, that the two really differ (who it is for, the kind or
 * the notice mark), that there is a reason, and that nobody has the old one
 * open, ever refused it or sent "I don't want to sign" for it, handled or not.
 */
export async function markReplaced(
  ctx: MutationCtx,
  access: Access,
  oldId: Id<"onboardingTasks">,
  newId: Id<"onboardingTasks">,
): Promise<void> {
  requirePermission(access, "onboarding.manage");
  const old = await requireTask(ctx, oldId);
  const replacement = await requireTask(ctx, newId);
  if (oldId === newId) throw new Error("A document can't replace itself");
  if (old.kind === "video" || replacement.kind === "video") {
    throw new Error("Only a document can replace a document");
  }
  if (old.kind === "taxform" || replacement.kind === "taxform") {
    throw new Error("The W-9 is never replaced, and replaces nothing");
  }
  await requireNotStarter(ctx, oldId);
  if (old.active) {
    throw new ConvexError("Retire the old document before you replace it.");
  }
  if (old.replacedBy) {
    throw new ConvexError("That document was already replaced.");
  }
  // A replaced one is never active, so no chain comes back to an earlier one.
  if (!replacement.active) {
    throw new ConvexError("The new document is retired.");
  }
  await ctx.db.patch(oldId, { replacedBy: newId, updatedAt: Date.now() });
  await writeAudit(ctx, {
    actorId: access.user._id,
    action: "onboarding.task.updated",
    recordId: oldId,
    after: { replacedBy: newId },
  });
}

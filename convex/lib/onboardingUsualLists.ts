import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { type Access, mayRunSigning } from "./access";
import { writeAudit } from "./audit";
import {
  documentFits,
  newestReplacement,
  taskKindValidator,
  type WorkType,
  workTypeValidator,
} from "./onboarding";
import {
  isInUse,
  NO_TASK,
  requireTask,
  taskOfResource,
} from "./onboardingCatalog";
import { agreement, defaultLists } from "./onboardingDefaultLists";
import { isWithdrawn } from "./paperJobs";
import {
  type Actor,
  assignableRoles,
  ROLE_LABELS,
  type Role,
  roleValidator,
} from "./permissions";
import { mayGiveVideos, seenResource } from "./resourceAccess";
import { ARGS_REFUSED } from "./server";

/**
 * The usual lists: what a new person gets, for each role and work type.
 */

type Ctx = Pick<QueryCtx, "db">;

const MAX_ON_LIST = 50;

const savedList = (ctx: Ctx, role: Role, workType: WorkType) =>
  ctx.db
    .query("onboardingDefaults")
    .withIndex("by_role_type", (q) =>
      q.eq("role", role).eq("workType", workType),
    )
    .unique();

const entryValidator = v.object({
  taskId: v.id("onboardingTasks"),
  title: v.string(),
  kind: taskKindValidator,
  /** False: retired (`isInUse`), so it is skipped when the list is given out. */
  active: v.boolean(),
  /** The newest document in its place, also when it can't be offered. */
  replacement: v.union(
    v.object({
      taskId: v.id("onboardingTasks"),
      title: v.string(),
      active: v.boolean(),
      /** Whether it is for the people of this list. It can be on it already. */
      fits: v.boolean(),
    }),
    v.null(),
  ),
});

export const usualListValidator = v.object({
  role: roleValidator,
  workType: workTypeValidator,
  /** In the order they are given out. */
  entries: v.array(entryValidator),
});
type UsualList = Infer<typeof usualListValidator>;

async function replacementOn(
  ctx: Ctx,
  task: Doc<"onboardingTasks">,
  workType: WorkType,
): Promise<UsualList["entries"][number]["replacement"]> {
  const newest = await newestReplacement(ctx, task);
  if (!newest) return null;
  const { _id, title, active, currentVersion } = newest;
  if (!currentVersion) throw new Error(`No version for task ${_id}`);
  const { fits } = await documentFits(ctx, currentVersion, workType);
  return { taskId: _id, title, active, fits };
}

async function entryOn(
  ctx: Ctx,
  taskId: Id<"onboardingTasks">,
  workType: WorkType,
): Promise<UsualList["entries"][number]> {
  const task = await requireTask(ctx, taskId);
  return {
    taskId,
    title: task.title,
    kind: task.kind,
    active: await isInUse(ctx, task),
    replacement: await replacementOn(ctx, task, workType),
  };
}

/** The lists this person may change, empty ones too, and no sign of the others.
 * It doesn't check `onboarding.manage`: the caller does. */
export async function readUsualLists(
  ctx: Ctx,
  actor: Actor,
): Promise<UsualList[]> {
  const workTypes = workTypeValidator.members.map(({ value }) => value);
  const wanted = assignableRoles(actor).flatMap((role) =>
    workTypes.map((workType) => ({ role, workType })),
  );
  return await Promise.all(
    wanted.map(async ({ role, workType }) => {
      const row = await savedList(ctx, role, workType);
      const taskIds = row?.taskIds ?? [];
      const entries = await Promise.all(
        taskIds.map((taskId) => entryOn(ctx, taskId, workType)),
      );
      return { role, workType, entries };
    }),
  );
}

const entryToSaveValidator = v.union(
  v.object({ taskId: v.id("onboardingTasks") }),
  /** A video, by what it is in Resources. */
  v.object({ resourceId: v.id("resources") }),
);
type EntryToSave = Infer<typeof entryToSaveValidator>;

export const listToSaveValidator = v.object({
  role: roleValidator,
  workType: workTypeValidator,
  /** The whole new list, in order. */
  entries: v.array(entryToSaveValidator),
  /** What the page got as the list, in order. */
  were: v.array(v.id("onboardingTasks")),
});

/** `stored` is the list as it is now, read in the same mutation. */
type ListToSave = Infer<typeof listToSaveValidator> & {
  stored: Id<"onboardingTasks">[];
};

type List = Pick<ListToSave, "role" | "workType">;
const nameOf = ({ role, workType }: List) =>
  `${ROLE_LABELS[role]}, ${workType === "employee" ? "on payroll" : "contractor"}`;

const isSameList = (
  one: (Id<"onboardingTasks"> | undefined)[],
  other: Id<"onboardingTasks">[],
) => one.length === other.length && one.every((id, at) => id === other[at]);

/** The task of an entry, or null: the same for one that was never there, was
 * deleted, is hidden from this person or isn't a video in Resources, and for a
 * video without a task. A hidden video that is on the stored list may stay. */
async function seenTask(
  ctx: Ctx,
  access: Access,
  entry: EntryToSave,
  stored: Id<"onboardingTasks">[],
): Promise<Doc<"onboardingTasks"> | null> {
  if ("resourceId" in entry) {
    const resource = await seenResource(ctx, access, entry.resourceId);
    if (resource?.kind !== "video") return null;
    return await taskOfResource(ctx, entry.resourceId);
  }
  const task = await ctx.db.get(entry.taskId);
  if (task?.kind !== "video") return task;
  if (!task.resourceId) return null;
  const seen =
    stored.includes(task._id) ||
    (await seenResource(ctx, access, task.resourceId));
  return seen ? task : null;
}

/** Whether the stored list is already exactly what is sent. */
async function isStored(
  ctx: Ctx,
  access: Access,
  { entries, stored }: ListToSave,
): Promise<boolean> {
  if (entries.length !== stored.length) return false;
  const taskIds = await Promise.all(
    entries.map(async (entry) =>
      "taskId" in entry
        ? entry.taskId
        : (await seenTask(ctx, access, entry, stored))?._id,
    ),
  );
  return isSameList(taskIds, stored);
}

/** Why this task can't be on this list, or null. */
async function refusalOn(
  ctx: Ctx,
  task: Doc<"onboardingTasks">,
  list: List,
): Promise<string | null> {
  const { _id: taskId, title, kind, audience, currentVersion } = task;
  const onList = `${title} on the list for ${nameOf(list)}`;
  if (!(await isInUse(ctx, task))) {
    return `Not saved. ${onList} is no longer in use. Take it off, then save.`;
  }
  if (
    kind !== "video" &&
    (list.role === "owner" || list.role === "developer")
  ) {
    return `Not saved. ${title} is a paper. The list for ${nameOf(list)} can hold only videos. Take it off, then save.`;
  }
  if (!currentVersion) throw new Error(`No version for task ${taskId}`);
  const fit = await documentFits(ctx, currentVersion, list.workType);
  if (!fit.fits) {
    const why =
      fit.cause === "notMarked"
        ? "doesn't say who it is for"
        : `is for ${audience === "employee" ? "employees" : "contractors"} only`;
    return `Not saved. ${onList} ${why}. Take it off, then save.`;
  }
  return null;
}

async function actorRefusal(
  ctx: Ctx,
  access: Access,
  { _id: taskId, kind, title }: Doc<"onboardingTasks">,
  list: ListToSave,
) {
  // Who may change the list can keep what is on it, or take it off. Putting a
  // video on it is for who may give videos, and a document to sign for the
  // accounts that run signing: giving the list doesn't ask for either again.
  if (list.stored.includes(taskId)) return null;
  if (kind === "video" && !mayGiveVideos(access)) {
    return `Not saved. Only somebody who manages Resources can put ${title} on a list.`;
  }
  if (kind === "sign" && !(await mayRunSigning(ctx, access.user))) {
    return `Not saved. Only the owner can put ${title} on a list, because people sign it.`;
  }
  return null;
}

function repeated(tasks: Doc<"onboardingTasks">[]) {
  const ids = tasks.map((task) => task._id);
  return tasks.find((task, at) => ids.indexOf(task._id) < at);
}

/** The task ids to store for a list, or the first reason why it can't be saved.
 * A reason about one task carries the id that was sent, and the list. */
async function requireSavable(
  ctx: Ctx,
  access: Access,
  list: ListToSave,
): Promise<Id<"onboardingTasks">[]> {
  const { role, workType, entries, stored } = list;
  if (entries.length > MAX_ON_LIST) {
    throw new ConvexError(
      `Not saved. The list for ${nameOf(list)} can hold ${MAX_ON_LIST} tasks.`,
    );
  }
  const refuse = (entry: EntryToSave, message: string) =>
    new ConvexError({ message, ...entry, role, workType });

  const found: { entry: EntryToSave; task: Doc<"onboardingTasks"> }[] = [];
  for (const entry of entries) {
    const task = await seenTask(ctx, access, entry, stored);
    if (!task) {
      const gone = "taskId" in entry ? NO_TASK : "That resource doesn't exist.";
      throw refuse(entry, gone);
    }
    found.push({ entry, task });
  }
  const tasks = found.map(({ task }) => task);
  const twice = repeated(tasks);
  if (twice) {
    throw new ConvexError(
      `Not saved. ${twice.title} is on the list for ${nameOf(list)} twice. Take one off, then save.`,
    );
  }
  for (const { entry, task } of found) {
    const refusal =
      (await refusalOn(ctx, task, list)) ??
      (await actorRefusal(ctx, access, task, list));
    if (refusal) throw refuse(entry, refusal);
  }
  return tasks.map((task) => task._id);
}

/** Saves all of these lists, or none. It doesn't check `onboarding.manage`: the
 * caller does. Who may change each list is checked before anything is said about
 * one, and that nobody else changed one before anything about a task. A list
 * that stays the same isn't written. Nobody's given tasks change. */
export async function saveUsualLists(
  ctx: MutationCtx,
  access: Access,
  lists: Infer<typeof listToSaveValidator>[],
): Promise<void> {
  const mayChange = assignableRoles(access);
  if (lists.some(({ role }) => !mayChange.includes(role))) {
    throw new ConvexError("You do not have access to that.");
  }
  const names = new Set(lists.map(nameOf));
  if (lists.length === 0 || names.size < lists.length) {
    throw new ConvexError(ARGS_REFUSED);
  }

  const asked = await Promise.all(
    lists.map(async (list) => {
      const row = await savedList(ctx, list.role, list.workType);
      return { ...list, row, stored: row?.taskIds ?? [] };
    }),
  );
  for (const list of asked) {
    if (isSameList(list.were, list.stored)) continue;
    if (await isStored(ctx, access, list)) continue;
    throw new ConvexError(
      `Not saved. Someone else changed the list for ${nameOf(list)}. Look at theirs before you save.`,
    );
  }
  const checked = [];
  for (const list of asked) {
    checked.push({ ...list, taskIds: await requireSavable(ctx, access, list) });
  }

  for (const { role, workType, row, stored, taskIds } of checked) {
    if (isSameList(taskIds, stored)) continue;
    await writeList(ctx, { role, workType }, taskIds, row, access.user._id);
  }
}

async function writeList(
  ctx: MutationCtx,
  { role, workType }: List,
  taskIds: Id<"onboardingTasks">[],
  row: Doc<"onboardingDefaults"> | null,
  actorId?: Id<"adminUsers">,
) {
  const saved = { taskIds, updatedAt: Date.now() };
  if (row) await ctx.db.patch(row._id, saved);
  else await ctx.db.insert("onboardingDefaults", { role, workType, ...saved });
  await writeAudit(ctx, {
    actorId,
    action: "settings.onboardingDefaults",
    before: { role, workType, taskIds: row?.taskIds ?? [] },
    after: { role, workType, taskIds },
  });
}

/** Match before checking use: even a retired namesake makes the choice unclear. */
async function item(
  ctx: Ctx,
  tasks: Doc<"onboardingTasks">[],
  title: string,
  list: List,
) {
  const kind = title === agreement ? "sign" : "video";
  const [task, other] = tasks.filter(
    (t) => t.kind === kind && t.title === title,
  );
  if (other || !task?.currentVersion) return;
  const version = await ctx.db.get(task.currentVersion);
  if (version?.taskId !== task._id) return;
  if (kind === "video") {
    if (
      !task.resourceId ||
      version.resourceId !== task.resourceId ||
      version.bucket !== "resources"
    )
      return;
    const resource = await ctx.db.get(task.resourceId);
    if (resource?.kind !== "video" || resource.file !== version.file.key)
      return;
  } else {
    if (
      task.audience !== "contractor" ||
      version.bucket !== "signing" ||
      !("sha256" in version.file) ||
      (await isWithdrawn(ctx, version.file))
    )
      return;
    const published = await ctx.db
      .query("signVersions")
      .withIndex("by_version", (q) => q.eq("versionId", version._id))
      .take(2);
    if (published.length !== 1) return;
  }
  if (!(await refusalOn(ctx, task, list))) return task;
}

export async function fillMissingLists(ctx: MutationCtx) {
  const counts = { filled: 0, alreadyThere: 0, left: 0 };
  const tasks = await ctx.db.query("onboardingTasks").collect();
  for (const list of defaultLists) {
    if (await savedList(ctx, list.role, list.workType)) {
      counts.alreadyThere++;
      continue;
    }
    const found = await Promise.all(
      list.titles.map((title) => item(ctx, tasks, title, list)),
    );
    if (
      found.length > MAX_ON_LIST ||
      !found.every((task) => task !== undefined) ||
      repeated(found)
    ) {
      counts.left++;
      continue;
    }
    const taskIds = found.map((task) => task._id);
    await writeList(ctx, list, taskIds, null);
    counts.filled++;
  }
  return counts;
}

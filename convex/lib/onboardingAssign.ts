import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { lengthOf, watchOf } from "../onboardingVideos";
import { type Access, roleOf, statusOf } from "./access";
import { writeAudit } from "./audit";
import { shownName } from "./names";
import {
  assignmentStateValidator,
  documentFits,
  type Misfit,
  misfitValidator,
  taskKindValidator,
} from "./onboarding";
import { isInUse, requirePermission, requireTask } from "./onboardingCatalog";
import { outranks } from "./permissions";

/**
 * Giving a person onboarding tasks, what the list of somebody's tasks shows,
 * and whether anybody started a file or has a task open. Nothing here returns a
 * reason, a refusal, a sign that there is one, or where a file is kept. The
 * public functions are in ../onboarding.ts.
 */

type Ctx = Pick<QueryCtx, "db">;
type Person = Doc<"adminUsers">;
type Assignment = Doc<"onboardingAssignments">;

const MAX_AT_ONCE = 50;

/** Whose tasks a caller may see and give: their own, and those of the people
 * below them (a developer: anyone's). The one rule for that. It says nothing
 * about the permission, or about who may close a task. */
export const maySeeTasksOf = (access: Access, person: Person): boolean =>
  person._id === access.user._id || outranks(access.role, roleOf(person));

/** The person, or the same refusal for no permission, somebody the caller may
 * not see and nobody at all, so that it tells nothing about who exists. */
async function requireTasksOf(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
): Promise<Person> {
  requirePermission(access, "onboarding.manage");
  const person = await ctx.db.get(personId);
  if (!person || !maySeeTasksOf(access, person)) {
    throw new ConvexError("You do not have access to that.");
  }
  return person;
}

async function requireMayGive(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
): Promise<Person> {
  const person = await requireTasksOf(ctx, access, personId);
  if (statusOf(person) === "deactivated") {
    throw new ConvexError("This account is off. Tasks can't be added.");
  }
  return person;
}

/** All of them, ended ones too, in the order they were given. */
async function assignmentsOf(
  ctx: Ctx,
  personId: Id<"adminUsers">,
): Promise<Assignment[]> {
  const rows = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_state", (q) => q.eq("userId", personId))
    .collect();
  return rows.sort((a, b) => a.order - b.order);
}

/** Whether the person has started it. A video from before `startedAt` has only
 * the row that `onboardingVideos.start` makes. */
export async function isStarted(
  ctx: Ctx,
  { _id, startedAt }: Pick<Assignment, "_id" | "startedAt">,
): Promise<boolean> {
  return startedAt !== undefined || (await watchOf(ctx, _id)) !== null;
}

/** Whether anybody ever started a version with this file as its video, captions
 * or cover, also when it has ended since. Their record keeps the file. */
export async function isFileStarted(ctx: Ctx, key: string): Promise<boolean> {
  const versions = await Promise.all([
    ctx.db
      .query("onboardingVersions")
      .withIndex("by_file", (q) => q.eq("file.key", key))
      .collect(),
    ctx.db
      .query("onboardingVersions")
      .withIndex("by_captions", (q) => q.eq("captions.key", key))
      .collect(),
    ctx.db
      .query("onboardingVersions")
      .withIndex("by_cover", (q) => q.eq("cover.key", key))
      .collect(),
  ]);
  for (const { _id, taskId } of versions.flat()) {
    const rows = ctx.db
      .query("onboardingAssignments")
      .withIndex("by_task_version", (q) =>
        q.eq("taskId", taskId).eq("versionId", _id),
      );
    for await (const row of rows) if (await isStarted(ctx, row)) return true;
  }
  return false;
}

/** How many people have the task open, in any version, started or not, and
 * required or not. */
export async function countOpen(
  ctx: Ctx,
  taskId: Id<"onboardingTasks">,
): Promise<number> {
  const rows = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_task_version", (q) => q.eq("taskId", taskId))
    .collect();
  const open = rows.filter((row) => row.state === "open");
  return new Set(open.map((row) => row.userId)).size;
}

/** Whether the person has to do it. */
export const isRequired = ({
  required,
}: Pick<Assignment, "required">): boolean => required !== false;

/** In any version. */
async function isOpenFor(
  ctx: Ctx,
  personId: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
): Promise<boolean> {
  const rows = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_task", (q) =>
      q.eq("userId", personId).eq("taskId", taskId),
    )
    .collect();
  return rows.some((row) => row.state === "open");
}

function misfitMessage(task: Doc<"onboardingTasks">, cause: Misfit): string {
  if (cause === "notMarked") {
    return `${task.title} doesn't say who it is for. Untick it.`;
  }
  if (cause === "workTypeNotSet") {
    return `Set the work type first to give ${task.title}, or untick it.`;
  }
  const who = task.audience === "employee" ? "employees" : "contractors";
  return `${task.title} is for ${who} only. Untick it, or change the work type.`;
}

/** Gives one person the current version of one task, and returns the new
 * assignment. It checks everything itself, so other server code can call it
 * with nothing checked. Refuses every video for now. */
export async function assignVersion(
  ctx: MutationCtx,
  access: Access,
  personId: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
): Promise<Assignment> {
  const person = await requireMayGive(ctx, access, personId);
  const task = await requireTask(ctx, taskId);
  if (task.kind === "video") {
    throw new ConvexError("Videos can't be given yet. Untick them.");
  }
  if (await isOpenFor(ctx, personId, taskId)) {
    throw new ConvexError(`${task.title} is already open for this person.`);
  }
  if (!(await isInUse(ctx, task))) {
    throw new ConvexError(`${task.title} is no longer in use. Untick it.`);
  }
  const versionId = task.currentVersion;
  if (!versionId) throw new Error(`No current version for task ${taskId}`);
  const fit = await documentFits(ctx, versionId, person.workType);
  if (!fit.fits) throw new ConvexError(misfitMessage(task, fit.cause));

  const last = (await assignmentsOf(ctx, personId)).at(-1);
  const assignmentId = await ctx.db.insert("onboardingAssignments", {
    userId: personId,
    taskId,
    versionId,
    kind: task.kind,
    order: (last?.order ?? 0) + 1,
    assignedBy: access.user._id,
    assignedAt: Date.now(),
    state: "open",
  });
  await writeAudit(ctx, {
    actorId: access.user._id,
    action: "onboarding.assigned",
    targetId: personId,
    after: { assignmentId, taskId, versionId },
  });
  const assignment = await ctx.db.get(assignmentId);
  if (!assignment) throw new Error(`Assignment ${assignmentId} wasn't saved`);
  return assignment;
}

/** Gives all of them or, when anything is refused, none. One the person has
 * open is skipped, also when it couldn't be given now, so pressing twice gives
 * nothing twice. One that has ended is given again. Returns how many are new. */
export async function assignTasks(
  ctx: MutationCtx,
  access: Access,
  personId: Id<"adminUsers">,
  taskIds: Id<"onboardingTasks">[],
): Promise<number> {
  // Before anything about a task, so that a refusal here says nothing of one.
  await requireMayGive(ctx, access, personId);
  if (taskIds.length === 0) throw new ConvexError("Tick at least one task.");
  if (taskIds.length > MAX_AT_ONCE) {
    throw new ConvexError(`Give at most ${MAX_AT_ONCE} tasks at a time.`);
  }
  if (new Set(taskIds).size < taskIds.length) {
    throw new ConvexError("A task is in the list twice.");
  }
  let given = 0;
  for (const taskId of taskIds) {
    await requireTask(ctx, taskId);
    if (await isOpenFor(ctx, personId, taskId)) continue;
    await assignVersion(ctx, access, personId, taskId);
    given += 1;
  }
  return given;
}

export const ownTaskValidator = v.object({
  assignmentId: v.id("onboardingAssignments"),
  kind: taskKindValidator,
  /** Of the version they were given: a later rename doesn't change it. */
  title: v.string(),
  state: assignmentStateValidator,
  givenAt: v.number(),
  closedAt: v.union(v.number(), v.null()),
  /** Who ended it in another way than by doing it. */
  closedBy: v.union(v.string(), v.null()),
  /** Why an open document doesn't fit the person's work type of now. */
  misfit: v.union(misfitValidator, v.null()),
  /** For showing only: it can be the length a browser gave. */
  seconds: v.union(v.number(), v.null()),
  /** Of an open video that was started and has a measured length. */
  secondsLeft: v.union(v.number(), v.null()),
  /** Always `null` until somebody can be asked to sign again. */
  askedAgain: v.null(),
});

async function nameOf(
  ctx: Ctx,
  userId: Id<"adminUsers">,
): Promise<string | null> {
  const user = await ctx.db.get(userId);
  return user && shownName(user);
}

async function versionOf(ctx: Ctx, { _id, versionId }: Assignment) {
  const version = await ctx.db.get(versionId);
  if (!version) throw new Error(`No version for assignment ${_id}`);
  return version;
}

async function shownOf(ctx: Ctx, person: Person, assignment: Assignment) {
  const { _id, versionId, kind, state, finishedAt, ended } = assignment;
  const fit =
    kind !== "video" && state === "open"
      ? await documentFits(ctx, versionId, person.workType)
      : null;
  return {
    assignmentId: _id,
    kind,
    title: (await versionOf(ctx, assignment)).title,
    state,
    givenAt: assignment.assignedAt,
    closedAt: finishedAt ?? ended?.at ?? null,
    closedBy: ended ? await nameOf(ctx, ended.by) : null,
    misfit: fit && !fit.fits ? fit.cause : null,
  };
}

/** Not rounded. */
async function secondsOf(ctx: Ctx, assignment: Assignment) {
  if (assignment.kind !== "video") return { seconds: null, secondsLeft: null };
  const lengthMs = await lengthOf(ctx, assignment.versionId);
  if (lengthMs === null) {
    const { seconds } = await versionOf(ctx, assignment);
    return { seconds: seconds ?? null, secondsLeft: null };
  }
  const watch =
    assignment.state === "open" ? await watchOf(ctx, assignment._id) : null;
  return {
    seconds: lengthMs / 1000,
    secondsLeft: watch && Math.max(lengthMs - watch.furthestMs, 0) / 1000,
  };
}

export async function ownTasks(ctx: Ctx, person: Person) {
  const rows = await assignmentsOf(ctx, person._id);
  return Promise.all(
    rows.map(async (row) => ({
      ...(await shownOf(ctx, person, row)),
      ...(await secondsOf(ctx, row)),
      askedAgain: null,
    })),
  );
}

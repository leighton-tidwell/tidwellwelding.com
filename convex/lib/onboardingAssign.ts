import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { recheckPassword } from "../auth";
import { type Access, roleOf, statusOf } from "./access";
import { writeAudit } from "./audit";
import { shownName } from "./names";
import {
  assignmentStateValidator,
  documentFits,
  type MessageKind,
  type Misfit,
  messageKindValidator,
  misfitValidator,
  NOT_OPEN,
  ownOpenAssignment,
  taskKindValidator,
  workTypeOf,
} from "./onboarding";
import { isInUse, requirePermission, requireTask } from "./onboardingCatalog";
import { filesStateOf, lengthOf } from "./onboardingFiles";
import { isWithdrawn } from "./paperJobs";
import {
  inviterOf,
  requireTrial,
  requireTrialPaper,
  requireTrialPerson,
} from "./paperTrial";
import { outranks } from "./permissions";
import { requireRunsSigning, type SigningRight } from "./signRights";
import { requireW9CanBeSigned } from "./signSwitches";

/**
 * Giving a person onboarding tasks, starting a video, what the two lists of
 * somebody's tasks show, and whether anybody started a file or has a task open.
 * Nothing here returns a reason, a refusal, a sign that there is one, or
 * anything about a file but whether it was started. Only the error of a refused
 * start tells whether the files are still waiting or one failed. The public
 * functions are in ../onboarding.ts.
 */

type Ctx = Pick<QueryCtx, "db">;
type Person = Doc<"adminUsers">;
type Assignment = Doc<"onboardingAssignments">;
type Version = Doc<"onboardingVersions">;

const MAX_AT_ONCE = 50;

/** Whose tasks a caller may see and give: their own, and those of the people
 * below them (a developer: anyone's). The one rule for that. It says nothing
 * about the permission, or about who may close a task. */
export const maySeeTasksOf = (access: Access, person: Person): boolean =>
  person._id === access.user._id || outranks(access.role, roleOf(person));

/** The person, or the same refusal for no permission, somebody the caller may
 * not see and nobody at all, so that it tells nothing about who exists. */
export async function requireTasksOf(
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

export const canBeGiven = (person: Person): boolean =>
  statusOf(person) !== "deactivated";

async function requireMayGive(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
): Promise<Person> {
  const person = await requireTasksOf(ctx, access, personId);
  if (!canBeGiven(person)) {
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

/** How far they got in a video, or null before they first played it. */
export const watchOf = (ctx: Ctx, assignmentId: Id<"onboardingAssignments">) =>
  ctx.db
    .query("onboardingWatches")
    .withIndex("by_assignment", (q) => q.eq("assignmentId", assignmentId))
    .unique();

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
async function hasOne(
  ctx: Ctx,
  personId: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
  state: "open" | "done",
): Promise<boolean> {
  const rows = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_task", (q) =>
      q.eq("userId", personId).eq("taskId", taskId),
    )
    .collect();
  return rows.some((row) => row.state === state);
}

/** A document to sign is given on its own, so there is nothing to untick. */
function misfitMessage(task: Doc<"onboardingTasks">, cause: Misfit): string {
  const listed = task.kind !== "sign";
  if (cause === "notMarked") {
    return `${task.title} doesn't say who it is for.${listed ? " Untick it." : ""}`;
  }
  if (cause === "workTypeNotSet") {
    return `Set the work type first to give ${task.title}, or untick it.`;
  }
  const who = task.audience === "employee" ? "employees" : "contractors";
  const only = `${task.title} is for ${who} only.`;
  return listed ? `${only} Untick it, or change the work type.` : only;
}

type Givable = {
  person: Person;
  task: Doc<"onboardingTasks">;
  versionId: Id<"onboardingVersions">;
};

/** The version people are given now, unless the task is no longer in use
 * (`isInUse`) or its file was withdrawn. */
async function requireInUse(
  ctx: Ctx,
  task: Doc<"onboardingTasks">,
  untick = "",
): Promise<Id<"onboardingVersions">> {
  if (!(await isInUse(ctx, task))) {
    throw new ConvexError(`${task.title} is no longer in use.${untick}`);
  }
  const versionId = task.currentVersion;
  const version = versionId && (await ctx.db.get(versionId));
  if (!version) throw new Error(`No current version for task ${task._id}`);
  if (await isWithdrawn(ctx, version.file)) {
    throw new ConvexError(`${task.title} was withdrawn.${untick}`);
  }
  return versionId;
}

/** What giving this task needs, or the first reason why it can't be given. A
 * document to sign needs more: `requireTrial`. */
async function requireGivable(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
  how: "alone" | "paper",
): Promise<Givable> {
  const person = await requireMayGive(ctx, access, personId);
  const task = await requireTask(ctx, taskId);
  if (how === "paper" && task.kind !== "sign") {
    throw new ConvexError("Only a document to sign is given this way.");
  }
  if (how === "paper") requireTrialPerson(person);
  if (how === "alone" && task.kind === "sign") {
    await requireRunsSigning(ctx, access);
    throw new ConvexError(
      `${task.title} is given on its own, with your password. Untick it.`,
    );
  }
  if (task.kind === "video") {
    throw new ConvexError("Videos can't be given yet. Untick them.");
  }
  if (await hasOne(ctx, personId, taskId, "open")) {
    throw new ConvexError(`${task.title} is already open for this person.`);
  }
  const untick = how === "alone" ? " Untick it." : "";
  const isW9 = task.kind === "taxform";
  if (isW9 && (await hasOne(ctx, personId, taskId, "done"))) {
    throw new ConvexError(
      `${shownName(person)} already signed a W-9. They can use Update my W-9.`,
    );
  }
  const versionId = await requireInUse(ctx, task, untick);
  if (isW9) {
    await requireW9CanBeSigned(
      ctx,
      "Nothing was added. The W-9 can't be given right now. Untick it to add the rest, or tell the owner.",
    );
  }
  const fit = await documentFits(ctx, versionId, workTypeOf(person));
  if (!fit.fits) throw new ConvexError(misfitMessage(task, fit.cause));
  return { person, task, versionId };
}

/** The one place that makes an assignment. */
async function saveAssignment(
  ctx: MutationCtx,
  { user }: Access,
  { person, task, versionId }: Givable,
  audited?: { role: string | null; right: SigningRight },
): Promise<Assignment> {
  const last = (await assignmentsOf(ctx, person._id)).at(-1);
  const assignmentId = await ctx.db.insert("onboardingAssignments", {
    userId: person._id,
    taskId: task._id,
    versionId,
    kind: task.kind,
    order: (last?.order ?? 0) + 1,
    assignedBy: user._id,
    assignedAt: Date.now(),
    state: "open",
  });
  await writeAudit(ctx, {
    actorId: user._id,
    action: "onboarding.assigned",
    targetId: person._id,
    after: { assignmentId, taskId: task._id, versionId, ...audited },
  });
  const assignment = await ctx.db.get(assignmentId);
  if (!assignment) throw new Error(`Assignment ${assignmentId} wasn't saved`);
  return assignment;
}

/** Gives one person the current version of one task, and returns the new
 * assignment. It checks everything itself, so other server code can call it
 * with nothing checked. Refuses every video for now, and a document to sign:
 * `assignPaper` gives that. */
export async function assignVersion(
  ctx: MutationCtx,
  access: Access,
  personId: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
): Promise<Assignment> {
  const givable = await requireGivable(ctx, access, personId, taskId, "alone");
  return await saveAssignment(ctx, access, givable);
}

/** Somebody the caller could give the document to sign, as their account is now,
 * with who made the account. It gives nothing, and `assignPaper` checks all of
 * it again. */
export async function requirePaperPerson(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
) {
  await requireRunsSigning(ctx, access);
  const person = await requireMayGive(ctx, access, personId);
  requireTrialPerson(person);
  return { person, invitedBy: await inviterOf(ctx, personId) };
}

/** Whether `assignPaper` would give the document to this person, or without one,
 * whether it could go to anybody. By the same rules, without the password. */
export async function mayGivePaper(
  ctx: Ctx,
  access: Access,
  task: Doc<"onboardingTasks">,
  personId?: Id<"adminUsers">,
): Promise<boolean> {
  try {
    await requireRunsSigning(ctx, access);
    if (personId) {
      const givable = await requireGivable(
        ctx,
        access,
        personId,
        task._id,
        "paper",
      );
      await requireTrial(ctx, access, givable);
    } else {
      const versionId = await requireInUse(ctx, task);
      await requireTrialPaper(ctx, { task, versionId });
    }
    return true;
  } catch (error) {
    if (error instanceof ConvexError) return false;
    throw error;
  }
}

/** Gives one person the document to sign, after the caller's own password, and
 * returns whose account got it. It checks everything itself, as `assignVersion`
 * does. The password comes last, so a refusal uses up no try. The caller has to
 * return a wrong one or a limit, never throw it: see `recheckPassword`. */
export async function assignPaper(
  ctx: MutationCtx,
  access: Access,
  personId: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
  password: string,
) {
  const right = await requireRunsSigning(ctx, access);
  const givable = await requireGivable(ctx, access, personId, taskId, "paper");
  const { person } = givable;
  const known = await requireTrial(ctx, access, givable);
  const checked = await recheckPassword(ctx, access.user, password);
  if (checked.result === "limited") return checked;
  if (checked.result !== "right") return { result: "wrong" as const };

  const audited = { role: access.role, right };
  const { _id } = await saveAssignment(ctx, access, givable, audited);
  const { email, createdAt } = person;
  const invitedBy = known?.invitedBy ?? (await inviterOf(ctx, personId));
  if (!known) {
    await ctx.db.insert("signTrialPeople", {
      userId: personId,
      assignmentId: _id,
      by: access.user._id,
      at: Date.now(),
      email,
      accountCreatedAt: createdAt,
      invitedBy,
    });
  }
  const name = shownName(person);
  return { result: "given" as const, name, email, createdAt, invitedBy };
}

/** Gives all of them or, when anything is refused, none. One the person has
 * open is skipped, also when it couldn't be given now, so pressing twice gives
 * nothing twice. One that has ended is given again, except a signed W-9.
 * Returns how many are new. */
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
    if (await hasOne(ctx, personId, taskId, "open")) continue;
    await assignVersion(ctx, access, personId, taskId);
    given += 1;
  }
  return given;
}

/** The version of now, also of a retired task. */
async function currentVersionOf(ctx: Ctx, taskId: Id<"onboardingTasks">) {
  const { currentVersion } = await requireTask(ctx, taskId);
  const version = currentVersion && (await ctx.db.get(currentVersion));
  if (!version) throw new Error(`No current version for task ${taskId}`);
  return version;
}

/** Starts the caller's own open task of a video in Resources, and returns the
 * version they do. Their first start fixes it: the task's current one, once the
 * server has read all its files. A later start changes and checks nothing. It
 * never asks for the files to be read. */
export async function startVideo(
  ctx: MutationCtx,
  token: string,
  assignmentId: Id<"onboardingAssignments">,
): Promise<Id<"onboardingVersions">> {
  const { access, assignment } = await ownOpenAssignment(
    ctx,
    token,
    assignmentId,
    "video",
  );
  const { taskId } = assignment;
  const { resourceId } = await requireTask(ctx, taskId);
  if (!resourceId) throw new ConvexError(NOT_OPEN);
  if (await isStarted(ctx, assignment)) return assignment.versionId;

  const version = await currentVersionOf(ctx, taskId);
  const files = await filesStateOf(ctx, version);
  if (files !== "ready") {
    throw new ConvexError(
      files === "failed"
        ? "This video can't be started yet. Tell HR."
        : "This video was just updated. Try again in a minute.",
    );
  }
  const versionId = version._id;
  await ctx.db.patch(assignmentId, { versionId, startedAt: Date.now() });
  await writeAudit(ctx, {
    actorId: access.user._id,
    action: "onboarding.started",
    targetId: assignment.userId,
    after: { assignmentId, taskId, versionId },
  });
  return versionId;
}

/** What both lists show of an assignment. */
const sharedFields = {
  assignmentId: v.id("onboardingAssignments"),
  kind: taskKindValidator,
  /** Of the version they do: a later rename doesn't change it. An open video of
   * a resource they haven't started has the title of the newest version. */
  title: v.string(),
  state: assignmentStateValidator,
  givenAt: v.number(),
  closedAt: v.union(v.number(), v.null()),
  /** Who ended it in another way than by doing it. */
  closedBy: v.union(v.string(), v.null()),
  /** Why an open document doesn't fit the person's work type of now. */
  misfit: v.union(misfitValidator, v.null()),
};

export const ownTaskValidator = v.object({
  ...sharedFields,
  /** For showing only: it can be the length a browser gave. */
  seconds: v.union(v.number(), v.null()),
  /** Of an open video that was started and has a measured length. */
  secondsLeft: v.union(v.number(), v.null()),
  /** Always `null` until somebody can be asked to sign again. */
  askedAgain: v.null(),
  /** What the person told HR about an open task, one for each kind: the newest
   * that isn't handled, or else the newest. */
  sent: v.array(
    v.object({
      kind: messageKindValidator,
      at: v.number(),
      handled: v.boolean(),
    }),
  ),
});

export const personTaskValidator = v.object({
  ...sharedFields,
  taskId: v.id("onboardingTasks"),
  /** The label on a document. Always `null` until signing gives it. */
  edition: v.null(),
  /** `null` on the caller's own page. */
  givenBy: v.union(v.string(), v.null()),
});

async function nameOf(
  ctx: Ctx,
  userId: Id<"adminUsers">,
): Promise<string | null> {
  const user = await ctx.db.get(userId);
  return user && shownName(user);
}

/** The version to show: the assignment's own, or for an open video of a resource
 * that isn't started the one a start would take. */
async function versionOf(ctx: Ctx, assignment: Assignment): Promise<Version> {
  const { _id, taskId, versionId, kind, state } = assignment;
  if (
    kind === "video" &&
    state === "open" &&
    (await requireTask(ctx, taskId)).resourceId &&
    !(await isStarted(ctx, assignment))
  ) {
    return currentVersionOf(ctx, taskId);
  }
  const version = await ctx.db.get(versionId);
  if (!version) throw new Error(`No version for assignment ${_id}`);
  return version;
}

async function shownOf(
  ctx: Ctx,
  person: Person,
  assignment: Assignment,
  { title }: Version,
) {
  const { _id, versionId, kind, state, finishedAt, ended } = assignment;
  const fit =
    kind !== "video" && state === "open"
      ? await documentFits(ctx, versionId, workTypeOf(person))
      : null;
  return {
    assignmentId: _id,
    kind,
    title,
    state,
    givenAt: assignment.assignedAt,
    closedAt: finishedAt ?? ended?.at ?? null,
    closedBy: ended ? await nameOf(ctx, ended.by) : null,
    misfit: fit && !fit.fits ? fit.cause : null,
  };
}

/** Not rounded. */
async function secondsOf(ctx: Ctx, assignment: Assignment, version: Version) {
  if (assignment.kind !== "video") return { seconds: null, secondsLeft: null };
  const lengthMs = await lengthOf(ctx, version);
  if (lengthMs === null) {
    return { seconds: version.seconds ?? null, secondsLeft: null };
  }
  const watch =
    assignment.state === "open" ? await watchOf(ctx, assignment._id) : null;
  return {
    seconds: lengthMs / 1000,
    secondsLeft: watch && Math.max(lengthMs - watch.furthestMs, 0) / 1000,
  };
}

/** Never the text, or who handled it. */
async function sentOf(ctx: Ctx, assignment: Assignment) {
  if (assignment.state !== "open") return [];
  const rows = await ctx.db
    .query("onboardingMessages")
    .withIndex("by_assignment", (q) => q.eq("assignmentId", assignment._id))
    .collect();
  // Oldest first within a kind, so a later one takes the place of an earlier.
  const shown = new Map<MessageKind, { at: number; handled: boolean }>();
  for (const { kind, at, handledAt } of rows) {
    const handled = handledAt !== undefined;
    if (handled && shown.get(kind)?.handled === false) continue;
    shown.set(kind, { at, handled });
  }
  return [...shown].map(([kind, message]) => ({ kind, ...message }));
}

export async function ownTasks(ctx: Ctx, person: Person) {
  const rows = await assignmentsOf(ctx, person._id);
  return Promise.all(
    rows.map(async (row) => {
      const version = await versionOf(ctx, row);
      return {
        ...(await shownOf(ctx, person, row, version)),
        ...(await secondsOf(ctx, row, version)),
        askedAgain: null,
        sent: await sentOf(ctx, row),
      };
    }),
  );
}

export async function personTasks(ctx: Ctx, access: Access, person: Person) {
  const isOwn = person._id === access.user._id;
  const rows = await assignmentsOf(ctx, person._id);
  return Promise.all(
    rows.map(async (row) => ({
      ...(await shownOf(ctx, person, row, await versionOf(ctx, row))),
      taskId: row.taskId,
      edition: null,
      givenBy: isOwn ? null : await nameOf(ctx, row.assignedBy),
    })),
  );
}

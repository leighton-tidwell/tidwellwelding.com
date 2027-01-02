import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { recheckPassword } from "../auth";
import {
  type Access,
  isAdminOwnerId,
  mayGiveAnyone,
  mayRunSigning,
  roleOf,
  statusOf,
} from "./access";
import { writeAudit } from "./audit";
import { shownName } from "./names";
import {
  assignmentStateValidator,
  documentFits,
  isRequired,
  type MessageKind,
  type Misfit,
  messageKindValidator,
  misfitValidator,
  NOT_OPEN,
  ownOpenAssignment,
  taskKindValidator,
  workTypeOf,
} from "./onboarding";
import {
  isInUse,
  isVideoGone,
  NO_TASK,
  requirePermission,
  requireTask,
  taskOfResource,
} from "./onboardingCatalog";
import { mayClose, mayCloseValidator } from "./onboardingClose";
import { askToReadFiles, filesStateOf, lengthOf } from "./onboardingFiles";
import { isWithdrawn } from "./paperJobs";
import {
  canHavePaper,
  inviterOf,
  requireTrial,
  requireTrialPaper,
  requireTrialPerson,
} from "./paperTrial";
import { outranks } from "./permissions";
import { mayGiveVideos, seenResource } from "./resourceAccess";
import type { signInvitedBy } from "./signPapers";
import type { SigningRight } from "./signRights";
import { requireW9CanBeSigned } from "./signSwitches";

/**
 * Giving a person onboarding tasks, starting a video, what the two lists of
 * somebody's tasks show, and whether anybody started a file or has a task open.
 * Nothing here returns the reason of a closing, or anything about a file but
 * whether it was started. That a person said no shows only in `mayEnd`, to
 * somebody who can't close the task because of it. Whether a video's files are
 * still waiting or one failed is told only by a refused start, and to whoever
 * gives it as required. The public functions are in ../onboarding.ts.
 */

type Ctx = Pick<QueryCtx, "db">;
type Person = Doc<"adminUsers">;
type Assignment = Doc<"onboardingAssignments">;
type Version = Doc<"onboardingVersions">;

const MAX_AT_ONCE = 50;

/** Why a task can't be given now, whoever gives it. */
export const cantGiveReason = v.union(
  /** Retired, or its video isn't in Resources. */
  v.literal("notInUse"),
  v.literal("withdrawn"),
  /** W-9s can't be signed now. */
  v.literal("w9Off"),
  /** It isn't for somebody with this work type. */
  v.literal("workType"),
  /** Nothing gives this any more. An older answer can still have it. */
  v.literal("videosOff"),
  /** The server hasn't read all the video's files. */
  v.literal("notReady"),
  /** A document to sign that has to be approved again first. */
  v.literal("notApproved"),
);
type CantGiveReason = Infer<typeof cantGiveReason>;

/** An expected refusal of a task, with its reason next to the message. */
export class CantGive extends ConvexError<string> {
  constructor(
    readonly reason: CantGiveReason,
    message: string,
  ) {
    super(message);
  }
}

/** Runs a check from another file, and gives its refusal this reason. Any other
 * error goes on as it is. */
export async function refusedAs(
  reason: CantGiveReason,
  check: () => void | Promise<void>,
): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (!(error instanceof ConvexError)) throw error;
    throw new CantGive(reason, error.data);
  }
}

/** Whose tasks a caller with `onboarding.manage` may see: their own, and those
 * of the people below them (a developer: anyone's). `onboarding.give.anyone`
 * doesn't widen it. */
export const maySeeTasksOf = (access: Access, person: Person): boolean =>
  access.permissions.has("onboarding.manage") &&
  (person._id === access.user._id || outranks(access.role, roleOf(person)));

/** The person, or the same refusal for no permission, somebody the caller may
 * not see and nobody at all, so that it tells nothing about who exists. */
export async function requireTasksOf(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
  purpose: "read" | "give" = "read",
): Promise<Person> {
  const person = await ctx.db.get(personId);
  const acrossRanks = purpose === "give" && mayGiveAnyone(access);
  if (
    !person ||
    !access.permissions.has("onboarding.manage") ||
    (!acrossRanks && !maySeeTasksOf(access, person))
  ) {
    throw new ConvexError("You do not have access to that.");
  }
  return person;
}

function requireGiveAnyone(access: Access) {
  if (!mayGiveAnyone(access))
    throw new ConvexError("You do not have access to that.");
}

async function requirePersonToSign(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
): Promise<Person> {
  requirePermission(access, "onboarding.manage");
  requireGiveAnyone(access);
  const person = await ctx.db.get(personId);
  if (!person) throw new ConvexError("You do not have access to that.");
  requireTrialPerson(access, person);
  return person;
}

export const canBeGiven = (person: Person): boolean =>
  statusOf(person) !== "deactivated";

/** Somebody the caller may give tasks to: `requireTasksOf`, with an account that
 * isn't off. */
export async function requireMayGive(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
): Promise<Person> {
  const person = await requireTasksOf(ctx, access, personId, "give");
  return requireAccountOn(person);
}

export function requireAccountOn(person: Person): Person {
  if (!canBeGiven(person)) {
    throw new ConvexError("This account is off. Tasks can't be added.");
  }
  return person;
}

/** All of them, ended ones too, in the order they were given. */
export async function assignmentsOf(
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
  // A task can have many versions with the same file, so it is read once for all.
  const withFile = new Set(versions.flat().map(({ _id }) => _id));
  for (const taskId of new Set(versions.flat().map((found) => found.taskId))) {
    const rows = ctx.db
      .query("onboardingAssignments")
      .withIndex("by_task_version", (q) => q.eq("taskId", taskId));
    for await (const row of rows) {
      if (withFile.has(row.versionId) && (await isStarted(ctx, row))) {
        return true;
      }
    }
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

/** Whether the caller may know of the task: any but a video in Resources they
 * can't see. */
export const seesTask = async (
  ctx: Ctx,
  access: Access,
  { kind, resourceId }: Doc<"onboardingTasks">,
): Promise<boolean> =>
  kind !== "video" ||
  !resourceId ||
  (await seenResource(ctx, access, resourceId)) !== null;

/** The task. For a video the caller can't see, the same refusal as for a task
 * that isn't there, so ask this before anything else about it. One that isn't in
 * Resources has nobody to hide it from: `requireMayGiveVideo` refuses it. */
async function requireSeenTask(
  ctx: Ctx,
  access: Access,
  taskId: Id<"onboardingTasks">,
): Promise<Doc<"onboardingTasks">> {
  const task = await requireTask(ctx, taskId);
  if (!(await seesTask(ctx, access, task))) throw new ConvexError(NO_TASK);
  return task;
}

export function requireInResources({
  kind,
  title,
  resourceId,
}: Doc<"onboardingTasks">): void {
  if (kind === "video" && !resourceId) {
    throw new CantGive("notInUse", `${title} isn't in Resources. Untick it.`);
  }
}

/** The one rule for who gives a video, required or optional: whoever manages
 * resources or is an owner. It passes any other task.
 * Everything that gives one by hand asks this, also when the person has it open,
 * and after `requireSeenTask` or `requireSeenVideo`, because it names the video.
 * A default list doesn't: saving one asks `mayGiveVideos` when a video is put on
 * it, see `giveDefaultList`. */
export function requireMayGiveVideo(
  access: Access,
  personId: Id<"adminUsers">,
  task: Doc<"onboardingTasks">,
): void {
  const { kind, title } = task;
  if (kind !== "video") return;
  requireInResources(task);
  if (!mayGiveVideos(access)) {
    throw new ConvexError(
      `${title} can only be given by somebody who manages Resources. Untick it.`,
    );
  }
  if (personId === access.user._id && !mayGiveAnyone(access)) {
    throw new ConvexError(`You can't give ${title} to yourself. Untick it.`);
  }
}

/** The task of a video in Resources, with one refusal for a video that is hidden
 * from the caller, deleted or never there. */
async function requireSeenVideo(
  ctx: Ctx,
  access: Access,
  resourceId: Id<"resources">,
): Promise<Doc<"onboardingTasks">> {
  const resource = await seenResource(ctx, access, resourceId);
  if (!resource) throw new ConvexError("That video isn't there. Untick it.");
  if (resource.kind !== "video") {
    throw new ConvexError(`${resource.name} isn't a video. Untick it.`);
  }
  const task = await taskOfResource(ctx, resourceId);
  if (!task) {
    throw new ConvexError(
      `${resource.name} has no task yet. Save it in Resources again first, or untick it.`,
    );
  }
  return task;
}

/** In any version. */
async function findOne(
  ctx: Ctx,
  personId: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
  state: "open" | "done",
): Promise<Assignment | undefined> {
  const rows = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_task", (q) =>
      q.eq("userId", personId).eq("taskId", taskId),
    )
    .collect();
  return rows.find((row) => row.state === state);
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
  /** Only ever saved for an optional video: see `isRequired`. */
  required?: false;
  /** From `requireDueDay`, and never for an optional video. */
  dueOn?: string;
};

/** The version people are given now, or the one somebody keeps, unless the task
 * is no longer in use (`isInUse`) or that version's file was withdrawn. */
async function requireInUse(
  ctx: Ctx,
  task: Doc<"onboardingTasks">,
  untick = "",
  versionId = task.currentVersion,
): Promise<Id<"onboardingVersions">> {
  if (!(await isInUse(ctx, task))) {
    throw new CantGive(
      "notInUse",
      `${task.title} is no longer in use.${untick}`,
    );
  }
  const version = versionId && (await ctx.db.get(versionId));
  if (!version) throw new Error(`No current version for task ${task._id}`);
  if (await isWithdrawn(ctx, version.file)) {
    throw new CantGive("withdrawn", `${task.title} was withdrawn.${untick}`);
  }
  return versionId;
}

/** The version to give, or the first reason why this person can't be given the
 * task now, whoever gives it. It asks nothing about the caller, about what the
 * person had before or about their account. */
export async function requireGivableNow(
  ctx: Ctx,
  person: Person,
  task: Doc<"onboardingTasks">,
  untick = "",
): Promise<Id<"onboardingVersions">> {
  const versionId = await requireInUse(ctx, task, untick);
  if (task.kind === "taxform") {
    await refusedAs("w9Off", () =>
      requireW9CanBeSigned(
        ctx,
        "Nothing was added. The W-9 can't be given right now. Untick it to add the rest, or tell the owner.",
      ),
    );
  }
  const fit = await documentFits(ctx, versionId, workTypeOf(person));
  if (!fit.fits) throw new CantGive("workType", misfitMessage(task, fit.cause));
  return versionId;
}

/** Refuses a document to sign, and names it only to somebody who can give it. */
export function requireNotToSign(
  access: Access,
  { kind, title }: Doc<"onboardingTasks">,
): void {
  if (kind !== "sign") return;
  requireGiveAnyone(access);
  throw new ConvexError(
    `${title} is given on its own, with your password. Untick it.`,
  );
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
  const person =
    how === "paper"
      ? await requirePersonToSign(ctx, access, personId)
      : await requireMayGive(ctx, access, personId);
  const task = await requireSeenTask(ctx, access, taskId);
  if (how === "paper" && task.kind !== "sign") {
    throw new ConvexError("Only a document to sign is given this way.");
  }
  requireMayGiveVideo(access, personId, task);
  if (how === "alone") requireNotToSign(access, task);
  if (await findOne(ctx, personId, taskId, "open")) {
    throw new ConvexError(`${task.title} is already open for this person.`);
  }
  const untick = how === "alone" ? " Untick it." : "";
  if (
    task.kind === "taxform" &&
    (await findOne(ctx, personId, taskId, "done"))
  ) {
    throw new ConvexError(
      `${shownName(person)} already signed a W-9. They can use Update my W-9.`,
    );
  }
  const versionId = await requireGivableNow(ctx, person, task, untick);
  return { person, task, versionId };
}

/** The version somebody does once their open optional video is required: the one
 * they started, or else the current one. Or the first reason why it can't become
 * required now. Ask `requireMayGive` and `requireMayGiveVideo` before it; a default
 * list asks neither. Whether its files were read is for the caller to check. */
export async function requireMadeRequired(
  ctx: Ctx,
  task: Doc<"onboardingTasks">,
  open: Assignment,
): Promise<Id<"onboardingVersions">> {
  const kept = (await isStarted(ctx, open)) ? open.versionId : undefined;
  return requireInUse(ctx, task, " Untick it.", kept);
}

/** Makes an open optional video required from now on, with this due date or none.
 * The rest of the row stays as it was, also its place in the list, who gave it
 * and when. */
export async function saveRequired(
  ctx: MutationCtx,
  { user }: Access,
  { _id: assignmentId, userId, taskId }: Assignment,
  versionId: Id<"onboardingVersions">,
  dueOn?: string,
  audited?: GivenAudit,
): Promise<void> {
  await ctx.db.patch(assignmentId, {
    required: undefined,
    requiredSince: Date.now(),
    dueOn,
  });
  await writeAudit(ctx, {
    actorId: user._id,
    action: "onboarding.madeRequired",
    targetId: userId,
    after: {
      ...{ assignmentId, taskId, versionId },
      ...(dueOn && { dueOn }),
      ...audited,
    },
  });
}

/** Whose account got a document to sign, as it was then. */
export type PaperAccount = {
  email: string;
  accountCreatedAt: number;
  invitedBy: typeof signInvitedBy.type;
};

/** What the audit row keeps on top: the giver's role, and for a document to sign
 * whose account got it. `right` is the giver's right to give that document by
 * hand. What came from a default list says so instead, and names no right. */
type GivenAudit = { role: string | null } & (
  | ({ right: SigningRight | "giveAnyone" } & PaperAccount)
  | ({ from: "defaultList" } & Partial<PaperAccount>)
);

/** The place in the person's list after everything they were ever given. */
export const nextOrder = (given: Assignment[]): number =>
  (given.at(-1)?.order ?? 0) + 1;

/** The one place that makes an assignment. It checks nothing. `order` is for a
 * caller that gives several and knows the next place. */
export async function saveAssignment(
  ctx: MutationCtx,
  { user }: Access,
  { person, task, versionId, required, dueOn }: Givable,
  audited?: GivenAudit,
  order?: number,
): Promise<Assignment> {
  const assignmentId = await ctx.db.insert("onboardingAssignments", {
    userId: person._id,
    taskId: task._id,
    versionId,
    kind: task.kind,
    required,
    dueOn,
    order: order ?? nextOrder(await assignmentsOf(ctx, person._id)),
    assignedBy: user._id,
    assignedAt: Date.now(),
    state: "open",
  });
  await writeAudit(ctx, {
    actorId: user._id,
    action: "onboarding.assigned",
    targetId: person._id,
    after: {
      assignmentId,
      taskId: task._id,
      versionId,
      ...(required === false && { required }),
      ...(dueOn && { dueOn }),
      ...audited,
    },
  });
  const assignment = await ctx.db.get(assignmentId);
  if (!assignment) throw new Error(`Assignment ${assignmentId} wasn't saved`);
  return assignment;
}

/** The version of now, also of a retired task. */
async function currentVersionOf(ctx: Ctx, taskId: Id<"onboardingTasks">) {
  const { currentVersion } = await requireTask(ctx, taskId);
  const version = currentVersion && (await ctx.db.get(currentVersion));
  if (!version) throw new Error(`No current version for task ${taskId}`);
  return version;
}

async function versionAt(ctx: Ctx, versionId: Id<"onboardingVersions">) {
  const version = await ctx.db.get(versionId);
  if (!version) throw new Error(`No version ${versionId}`);
  return version;
}

/** A video that can't be given as required yet: the server hasn't read all its
 * files, or one couldn't be read. */
export const notReadyValidator = v.object({
  taskId: v.id("onboardingTasks"),
  title: v.string(),
  state: v.union(v.literal("waiting"), v.literal("failed")),
});

/** The video as not ready, or null when its files let it be given as required. */
async function notReadyOf(
  ctx: Ctx,
  { _id: taskId, title }: Doc<"onboardingTasks">,
  version: Version,
): Promise<Infer<typeof notReadyValidator> | null> {
  const state = await filesStateOf(ctx, version);
  return state === "ready" ? null : { taskId, title, state };
}

/** Refuses to give a video as required before the server has read its files. */
export async function requireReady(
  ctx: Ctx,
  task: Doc<"onboardingTasks">,
  version: Version,
): Promise<void> {
  if (await notReadyOf(ctx, task, version)) {
    throw new CantGive("notReady", `${task.title} isn't ready yet. Untick it.`);
  }
}

/** Gives one person the current version of one task, and returns the new
 * assignment. It checks everything itself, so other server code can call it
 * with nothing checked. Only a video can be optional, and anything given is
 * required unless `required` is false. Refuses a document to sign:
 * `assignPaper` gives that. A video that isn't ready to be
 * required is an error here, so its files aren't asked for: `assignTasks` asks. */
export async function assignVersion(
  ctx: MutationCtx,
  access: Access,
  personId: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
  required = true,
): Promise<Assignment> {
  const givable = await requireGivable(ctx, access, personId, taskId, "alone");
  const isVideo = givable.task.kind === "video";
  if (!required && !isVideo) {
    throw new ConvexError(`${givable.task.title} can't be optional.`);
  }
  const version = isVideo ? await currentVersionOf(ctx, taskId) : null;
  if (version && required) await requireReady(ctx, givable.task, version);
  const assignment = await saveAssignment(
    ctx,
    access,
    required ? givable : { ...givable, required },
  );
  if (version) await askToReadFiles(ctx, [version], access.user._id);
  return assignment;
}

/** Somebody the caller could give the document to sign, as their account is now,
 * with who made the account. It gives nothing, and `assignPaper` checks all of
 * it again. */
export async function requirePaperPerson(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
) {
  const person = await requirePersonToSign(ctx, access, personId);
  return { person, invitedBy: await inviterOf(ctx, personId) };
}

/** Everybody `assignPaper` would give the document to now, and who can have one and
 * has this already. `had` is how the last time they were given it stands. Nobody without
 * a document, but a caller without permission is refused first. */
export async function paperPeople(
  ctx: Ctx,
  access: Access,
  task: Doc<"onboardingTasks"> | null,
): Promise<{ person: Person; had: "hasIt" | "closed" | null }[]> {
  requireGiveAnyone(access);
  if (task?.kind !== "sign") return [];
  const found = [];
  for (const person of await ctx.db.query("adminUsers").collect()) {
    if (!canHavePaper(person)) continue;
    const last = await ctx.db
      .query("onboardingAssignments")
      .withIndex("by_user_task", (q) =>
        q.eq("userId", person._id).eq("taskId", task._id),
      )
      .order("desc")
      .first();
    const had = !last ? null : last.state === "waived" ? "closed" : "hasIt";
    if (had === "hasIt" || (await mayGivePaper(ctx, access, task, person._id)))
      found.push({ person, had } as const);
  }
  return found;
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
    requireGiveAnyone(access);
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
  requireGiveAnyone(access);
  const right = (await mayRunSigning(ctx, access.user))
    ? isAdminOwnerId(access.user._id)
      ? "signingOwner"
      : "signingDeveloper"
    : "giveAnyone";
  const givable = await requireGivable(ctx, access, personId, taskId, "paper");
  const { person } = givable;
  await requireTrial(ctx, access, givable);
  const checked = await recheckPassword(ctx, access.user, password);
  if (checked.result === "limited") return checked;
  if (checked.result !== "right") return { result: "wrong" as const };

  const { email, createdAt } = person;
  const invitedBy = await inviterOf(ctx, personId);
  await saveAssignment(ctx, access, givable, {
    ...{ role: access.role, right },
    ...{ email, accountCreatedAt: createdAt, invitedBy },
  });
  const name = shownName(person);
  return { result: "given" as const, name, email, createdAt, invitedBy };
}

/** A video to give, by what it is in Resources. Required unless it says not. */
export const videoToGiveValidator = v.object({
  resourceId: v.id("resources"),
  required: v.optional(v.boolean()),
});

type NotReady = Infer<typeof notReadyValidator>;

/** What `assignTasks` did, by task. With anything in `notReady`, it gave
 * nothing. */
type Outcome = {
  given: Id<"onboardingTasks">[];
  madeRequired: Id<"onboardingTasks">[];
  notReady: NotReady[];
};

/** Gives all of them or, when anything is refused, none. One the person has
 * open is skipped, also when it couldn't be given now, so pressing twice gives
 * nothing twice. Only one that is open as optional and asked for as required
 * isn't: it becomes required. A video the caller can't see or may not give is
 * refused, open or not. For an open video they didn't start, reading its files
 * is asked for again. One that has ended is given again, except a signed W-9.
 *
 * A video to be required whose files the server hasn't read stops all of it too,
 * but as an answer: an error would also undo that its files are asked for, the
 * only thing saved then. A caller that has to give everything looks at
 * `notReady`. */
export async function assignTasks(
  ctx: MutationCtx,
  access: Access,
  personId: Id<"adminUsers">,
  taskIds: Id<"onboardingTasks">[],
  { resources = [] }: { resources?: Infer<typeof videoToGiveValidator>[] } = {},
): Promise<Outcome> {
  // Before anything about a task, so that a refusal here says nothing of one.
  await requireMayGive(ctx, access, personId);
  const asked = await tasksToGive(ctx, access, taskIds, resources);
  const plan = await planTasks(ctx, access, personId, asked);
  const notReady = await savePlans(ctx, access, [plan]);
  if (notReady.length > 0) return { given: [], madeRequired: [], notReady };
  return {
    given: plan.fresh.map(({ task }) => task._id),
    madeRequired: plan.optional.map(({ open }) => open.taskId),
    notReady,
  };
}

type Asked = { task: Doc<"onboardingTasks">; required?: boolean };

/** Looks up all of them, before who may give them, "twice", or what anybody has
 * open. Ask `requireMayGive` for each person before it. */
export async function tasksToGive(
  ctx: Ctx,
  access: Access,
  taskIds: Id<"onboardingTasks">[],
  resources: Infer<typeof videoToGiveValidator>[] = [],
): Promise<Asked[]> {
  const count = taskIds.length + resources.length;
  if (count === 0) throw new ConvexError("Tick at least one task.");
  if (count > MAX_AT_ONCE) {
    throw new ConvexError(`Give at most ${MAX_AT_ONCE} tasks at a time.`);
  }
  const asked: Asked[] = [];
  for (const taskId of taskIds) {
    asked.push({ task: await requireSeenTask(ctx, access, taskId) });
  }
  for (const { resourceId, required } of resources) {
    const task = await requireSeenVideo(ctx, access, resourceId);
    asked.push({ task, required });
  }
  return asked;
}

/** Each task once, whether it was asked for as a task or as a video. */
export function requireOnce(asked: Asked[]): void {
  if (new Set(asked.map(({ task }) => task._id)).size < asked.length) {
    throw new ConvexError("A task is in the list twice.");
  }
}

/** What giving the tasks to one person comes down to. What they have open and
 * keep as it is, is in neither `fresh` nor `optional`. */
type Plan = {
  fresh: (Givable & { version: Version })[];
  optional: { open: Assignment; version: Version; dueOn?: string }[];
  notReady: NotReady[];
  toRead: Version[];
};

/** Checks everything about giving one person what `tasksToGive` found, and
 * saves nothing: `savePlans` does, in the same mutation. `dueOn` comes from
 * `requireDueDay`, and never with an optional video in `asked`. */
export async function planTasks(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
  asked: Asked[],
  dueOn?: string,
): Promise<Plan> {
  for (const { task } of asked) requireMayGiveVideo(access, personId, task);
  requireOnce(asked);
  const plan: Plan = { fresh: [], optional: [], notReady: [], toRead: [] };
  for (const { task, required = true } of asked) {
    const isVideo = task.kind === "video";
    const open = await findOne(ctx, personId, task._id, "open");
    if (open && (isRequired(open) || !required)) {
      if (isVideo && !(await isStarted(ctx, open))) {
        plan.toRead.push(await currentVersionOf(ctx, task._id));
      }
      continue;
    }
    let version: Version;
    if (open) {
      version = await versionAt(
        ctx,
        await requireMadeRequired(ctx, task, open),
      );
      plan.optional.push({ open, version, dueOn });
    } else {
      const givable = await requireGivable(
        ctx,
        access,
        personId,
        task._id,
        "alone",
      );
      version = await versionAt(ctx, givable.versionId);
      const optional = required ? {} : { required };
      plan.fresh.push({ ...givable, ...optional, version, dueOn });
    }
    const missing =
      isVideo && required ? await notReadyOf(ctx, task, version) : null;
    if (missing) {
      plan.notReady.push(missing);
      plan.toRead.push(version);
    }
  }
  return plan;
}

/** Gives everybody what was planned for them, or nobody anything when a video
 * isn't ready: then it returns those videos. Plan for everybody first, each
 * person once. */
export async function savePlans(
  ctx: MutationCtx,
  access: Access,
  plans: Plan[],
): Promise<NotReady[]> {
  const notReady = plans.flatMap((plan) => plan.notReady);
  const toRead = plans.flatMap((plan) => plan.toRead);
  if (notReady.length === 0) {
    for (const { fresh, optional } of plans) {
      for (const { open, version, dueOn } of optional) {
        await saveRequired(ctx, access, open, version._id, dueOn);
      }
      const [first] = fresh;
      if (!first) continue;
      // Their whole list is read once, not again for each task.
      let order = nextOrder(await assignmentsOf(ctx, first.person._id));
      for (const given of fresh) {
        await saveAssignment(ctx, access, given, undefined, order);
        order += 1;
        if (given.task.kind === "video") toRead.push(given.version);
      }
    }
  }
  // Asked for once, for all of them together: each call plans a job of its own.
  const versions = new Map(toRead.map((version) => [version._id, version]));
  await askToReadFiles(ctx, [...versions.values()], access.user._id);
  // Each video once. People can do different versions of it: one that failed
  // needs somebody to act, so it counts over one that is still waiting.
  const failed = notReady.filter(({ state }) => state === "failed");
  const videos = [...notReady, ...failed];
  return [...new Map(videos.map((video) => [video.taskId, video])).values()];
}

/** Starts the caller's own open task of a video in Resources, and returns the
 * version they do. Their first start fixes it: the task's current one, once the
 * server has read all its files. A later start changes and checks nothing, also
 * once the video is deleted in Resources. It never asks for the files to be
 * read. */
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
  const task = await requireTask(ctx, taskId);
  if (!task.resourceId) throw new ConvexError(NOT_OPEN);
  if (await isStarted(ctx, assignment)) return assignment.versionId;
  if (await isVideoGone(ctx, task)) throw new ConvexError(NOT_OPEN);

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
  /** False only for an optional video. */
  required: v.boolean(),
  state: assignmentStateValidator,
  /** When it was given. In `ownTasks`, for an optional video that became required:
   * when it did. */
  givenAt: v.number(),
  closedAt: v.union(v.number(), v.null()),
  /** Who ended it in another way than by doing it. */
  closedBy: v.union(v.string(), v.null()),
  /** Why an open document doesn't fit the person's work type of now. */
  misfit: v.union(misfitValidator, v.null()),
  /** The last day to do it, "YYYY-MM-DD" in Central time. Missing: no date. */
  dueOn: v.optional(v.string()),
  /** What signing their version of a document means. `null` when nothing is
   * known about that, and for anything else than a document. */
  act: v.union(v.literal("received"), v.literal("agreed"), v.null()),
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
  /** Whether the caller may close it, and why not. `null` once it has ended. */
  mayEnd: v.union(mayCloseValidator, v.null()),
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
export async function versionOf(
  ctx: Ctx,
  assignment: Assignment,
): Promise<Version> {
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

async function actOf(ctx: Ctx, { versionId }: Assignment) {
  // Not `unique`: a second row must not take somebody's whole list away.
  const signVersion = await ctx.db
    .query("signVersions")
    .withIndex("by_version", (q) => q.eq("versionId", versionId))
    .first();
  return signVersion?.act ?? null;
}

async function shownOf(
  ctx: Ctx,
  person: Person,
  assignment: Assignment,
  { title }: Version,
) {
  const { _id, versionId, kind, state, finishedAt, ended, dueOn } = assignment;
  const fit =
    kind !== "video" && state === "open"
      ? await documentFits(ctx, versionId, workTypeOf(person))
      : null;
  return {
    assignmentId: _id,
    kind,
    title,
    required: isRequired(assignment),
    state,
    givenAt: assignment.assignedAt,
    closedAt: finishedAt ?? ended?.at ?? null,
    closedBy: ended ? await nameOf(ctx, ended.by) : null,
    misfit: fit && !fit.fits ? fit.cause : null,
    ...(dueOn && { dueOn }),
    act: await actOf(ctx, assignment),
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
        // The screen counts from here which required tasks belong together.
        givenAt: row.requiredSince ?? row.assignedAt,
        ...(await secondsOf(ctx, row, version)),
        askedAgain: null,
        sent: await sentOf(ctx, row),
      };
    }),
  );
}

/** Somebody's tasks, for whoever may see them. An account that runs signing gets
 * only the documents to sign of somebody it may not see otherwise, and gives them
 * nothing from there. Anybody else gets the refusal of `requireTasksOf`. */
export async function personTasks(
  ctx: Ctx,
  access: Access,
  personId: Id<"adminUsers">,
) {
  requirePermission(access, "onboarding.manage");
  const found = await ctx.db.get(personId);
  const onlyPapers =
    found !== null &&
    !maySeeTasksOf(access, found) &&
    (await mayRunSigning(ctx, access.user));
  const person = onlyPapers
    ? found
    : await requireTasksOf(ctx, access, personId);
  const isOwn = person._id === access.user._id;
  const rows = (await assignmentsOf(ctx, personId)).filter(
    ({ kind }) => !onlyPapers || kind === "sign",
  );
  const tasks = await Promise.all(
    rows.map(async (row) => ({
      ...(await shownOf(ctx, person, row, await versionOf(ctx, row))),
      taskId: row.taskId,
      edition: null,
      givenBy: isOwn ? null : await nameOf(ctx, row.assignedBy),
      mayEnd: row.state === "open" ? await mayClose(ctx, access, row) : null,
    })),
  );
  return { canGive: !onlyPapers && canBeGiven(person), tasks };
}

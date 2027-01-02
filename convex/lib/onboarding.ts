import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  type Access,
  requireSessionEvenLocked,
  roleOf,
  statusOf,
} from "./access";
import { writeAudit } from "./audit";
import { dayOf, requireDate } from "./dates";
import { requireReason } from "./reason";
import { requireW9CanBeSigned } from "./signSwitches";

/**
 * Required onboarding: the rules for who a document is for, which one took its
 * place, and how one person's task ends. Only an open one can, once. The list of
 * tasks is in onboardingCatalog.ts.
 */

/** Characters that draw nothing, the blank braille cell, and line breaks. Not
 * the other wide or no-break spaces. */
export const HIDDEN =
  /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

export const taskKindValidator = v.union(
  v.literal("video"),
  v.literal("acknowledge"),
  v.literal("sign"),
  /** The one W-9 task. `makeW9Task` (onboardingCatalog.ts) makes it. */
  v.literal("taxform"),
);
export type TaskKind = typeof taskKindValidator.type;

export const workTypeValidator = v.union(
  v.literal("employee"),
  v.literal("contractor"),
);
export type WorkType = typeof workTypeValidator.type;

/** The files a video's version can have. */
export const filePart = v.union(
  v.literal("file"),
  v.literal("captions"),
  v.literal("cover"),
);

/** Why a file of a video has no result (docs/onboarding-video-files.md). */
export const fileFailure = v.union(
  v.literal("notMp4"),
  v.literal("unsupported"),
  v.literal("damaged"),
  v.literal("unclear"),
  v.literal("tooShort"),
  v.literal("tooLong"),
  v.literal("tooLarge"),
  v.literal("overLimit"),
  v.literal("empty"),
  v.literal("missing"),
  v.literal("changed"),
  v.literal("changedWhileReading"),
  v.literal("notSetUp"),
  v.literal("timeout"),
  v.literal("badAnswer"),
  v.literal("noResult"),
);

export const audienceValidator = v.union(workTypeValidator, v.literal("both"));
export type Audience = typeof audienceValidator.type;

/** Only an open one can still change. */
export const assignmentStateValidator = v.union(
  v.literal("open"),
  v.literal("done"),
  v.literal("paper"),
  v.literal("declined"),
  v.literal("waived"),
);

/** What somebody can tell HR about a task of theirs. */
export const messageKindValidator = v.union(
  v.literal("broken"),
  v.literal("question"),
  v.literal("wontSign"),
);
export type MessageKind = typeof messageKindValidator.type;

type Assignment = Doc<"onboardingAssignments">;
type Refusal = NonNullable<Assignment["refusal"]>;
/** What ending a task changes on it. */
type Ended = Pick<Assignment, "state" | "finishedAt" | "ended">;
/** The assignment's own version: nothing was given or signed before it was
 * made. */
type Version = Pick<Doc<"onboardingVersions">, "_id" | "createdAt">;

const MAX_WITNESS_NAME = 200;

/** One answer for a task that is someone else's, ended, of another kind or not
 * there, so that nobody can find out which tasks exist. Starting a video that
 * isn't in Resources gets it too, and so does the first start of one that was
 * deleted there. */
export const NOT_OPEN = "That task is not open for you.";

/** A real day on the shop's calendar, from the one the assigned version was
 * made on up to today. */
function requirePossibleDay(
  ms: number,
  label: string,
  assignment: Pick<Assignment, "versionId">,
  version: Version,
  now: number,
): number {
  if (version._id !== assignment.versionId) {
    throw new ConvexError("That is not the version this person was given.");
  }
  requireDate(ms, label, {
    notBefore: {
      at: version.createdAt,
      message: `${label} is before this version was made.`,
    },
  });
  if (dayOf(ms) > dayOf(now)) {
    throw new ConvexError(`${label} is in the future.`);
  }
  return ms;
}

/** Refuse a refusal nobody could stand behind: given on a day that has not
 * come or before the version was made, or witnessed by the person who recorded
 * it or the one it is about. Returns it as it is stored. For the caller to
 * check: who may record one (this takes one recorded by the person it is
 * about), whether the task may have one, and whether a witness's account
 * exists. A typed name can match one of those two people, since families share
 * names. */
export function requireRefusal(
  refusal: Refusal,
  assignment: Pick<Assignment, "userId" | "versionId">,
  version: Version,
  now: number,
): Refusal {
  requirePossibleDay(
    refusal.givenOn,
    "The day it was given",
    assignment,
    version,
    now,
  );
  const { witness } = refusal;
  if ("userId" in witness) {
    if (witness.userId === refusal.by || witness.userId === assignment.userId) {
      throw new ConvexError(
        "The witness can't be who recorded it or who it is about.",
      );
    }
    return refusal;
  }
  const name = witness.name.trim();
  // Hidden characters can leave a blank where the name should be.
  if (!/\p{L}/u.test(name) || HIDDEN.test(name)) {
    throw new ConvexError("Type the witness's name.");
  }
  if (name.length > MAX_WITNESS_NAME) {
    throw new ConvexError(
      `Keep the witness's name to ${MAX_WITNESS_NAME} characters or fewer.`,
    );
  }
  return { ...refusal, witness: { name } };
}

export type Ending =
  | { state: "done" }
  | {
      state: "paper";
      by: Id<"adminUsers">;
      signedOn: number;
      version: Version;
    }
  | {
      state: "declined";
      by: Id<"adminUsers">;
      reason: string;
      version: Version;
    }
  | { state: "waived"; by: Id<"adminUsers">; reason: string };

/**
 * What to write on an assignment to end it, or an error for an end that can't
 * be true. Every end state is made here, and `saveEnding` saves it. It does not
 * check who may do it.
 */
export function endAssignment(
  assignment: Pick<
    Assignment,
    "userId" | "versionId" | "kind" | "state" | "refusal"
  >,
  ending: Ending,
  now: number,
): Ended {
  if (assignment.state !== "open") {
    throw new ConvexError("That task has already ended.");
  }
  if (ending.state === "done") return { state: "done", finishedAt: now };

  const { state, by } = ending;
  if (assignment.kind === "video" && state !== "waived") {
    throw new ConvexError("A video can only be watched or waived.");
  }
  if (assignment.kind === "taxform" && state !== "waived") {
    throw new ConvexError("A W-9 can only be signed here or waived.");
  }
  if (ending.state === "paper") {
    const signedOn = requirePossibleDay(
      ending.signedOn,
      "The date on the page",
      assignment,
      ending.version,
      now,
    );
    return { state, ended: { by, at: now, signedOn } };
  }
  if (ending.state === "declined") {
    if (!assignment.refusal) {
      throw new ConvexError("Record the refusal first.");
    }
    requireRefusal(assignment.refusal, assignment, ending.version, now);
  }
  const reason = requireReason(
    ending.reason,
    state === "declined"
      ? "they may work without signing"
      : "this task is waived",
  );
  return { state, ended: { by, at: now, reason } };
}

/** Saves what `endAssignment` made of this assignment. The only code that saves
 * an ending (onboardingEndings.test.ts). Whether it may end is for the caller to
 * check, and so is the audit row. Ending a required one can mark the person, see
 * `markIfOnboarded`. */
export async function saveEnding(
  ctx: MutationCtx,
  assignment: Assignment,
  ended: Ended,
): Promise<void> {
  await ctx.db.patch(assignment._id, ended);
  // Read again: the one passed in may be from before a change.
  const saved = await ctx.db.get(assignment._id);
  if (saved && isRequired(saved)) await markIfOnboarded(ctx, saved.userId);
}

/** Sets `onboardedAt` when this person has finished onboarding: they were given
 * their starter tasks for the role and work type they have now, they are a
 * contractor, their account isn't turned off, and no required task of theirs is
 * open, also not one that waits on a switch. The only code that sets it. It is
 * set once and stays. Call it after saving what changed, and only when a
 * required task ended. */
async function markIfOnboarded(
  ctx: MutationCtx,
  personId: Id<"adminUsers">,
): Promise<void> {
  const person = await ctx.db.get(personId);
  if (!person?.starterList || person.onboardedAt !== undefined) return;
  if (statusOf(person) === "deactivated") return;
  const given = person.starterList;
  const workType = workTypeOf(person);
  if (given.role !== roleOf(person) || given.workType !== workType) return;
  if (workType !== "contractor") return;
  const open = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_state", (q) =>
      q.eq("userId", personId).eq("state", "open"),
    )
    .collect();
  if (open.some(isRequired)) return;
  await ctx.db.patch(personId, { onboardedAt: Date.now() });
}

/** Why a document can't go to somebody. `notMarked`: it doesn't say who it is
 * for. */
export const misfitValidator = v.union(
  v.literal("wrongWorkType"),
  v.literal("workTypeNotSet"),
  v.literal("notMarked"),
);
export type Misfit = typeof misfitValidator.type;

/** Whether the person has to do it. */
export const isRequired = ({
  required,
}: Pick<Assignment, "required">): boolean => required !== false;

/** Whether the person had the task, so that it isn't missing: it is required,
 * however it ended, or they finished it as optional. One that is optional and
 * open or closed doesn't count. The one rule for that, for a default list and for
 * the starter tasks. Only a video can be optional. */
export const countsAsHad = (
  assignment: Pick<Assignment, "required" | "state">,
): boolean => isRequired(assignment) || assignment.state === "done";

/**
 * The work type that counts for somebody, for which documents fit and for the
 * finished mark: the stored one, or `contractor` when none is stored. An owner
 * or developer without one has none here either. Nothing saves this answer, and
 * only `onboardingMissing.list` returns it, to say which list it means. Which
 * other server code may read the stored one is in workTypeReads.test.ts.
 */
export function workTypeOf(person: Doc<"adminUsers">): WorkType | undefined {
  if (person.workType) return person.workType;
  const role = roleOf(person);
  return role === "owner" || role === "developer" ? undefined : "contractor";
}

/** Whether somebody saved this person as a contractor. With no work type stored
 * the answer is no, unlike `workTypeOf`. */
export function isSavedContractor(person: Doc<"adminUsers">): boolean {
  return person.workType === "contractor";
}

/**
 * Whether a version is for somebody of this work type. The only check on
 * whether a document fits a person or a usual list, so ask it each time one is
 * given, opened or signed, with what `workTypeOf` says of the person at that
 * moment. When that is nothing, only a document for both fits. A video always
 * does.
 */
export async function documentFits(
  ctx: Pick<QueryCtx, "db">,
  versionId: Id<"onboardingVersions">,
  workType: WorkType | undefined,
): Promise<{ fits: true } | { fits: false; cause: Misfit }> {
  const version = await ctx.db.get(versionId);
  const task = version && (await ctx.db.get(version.taskId));
  if (!task) throw new Error(`No task for version ${versionId}`);
  const { kind, audience } = task;
  if (kind === "video" || audience === "both") return { fits: true };
  if (!audience) return { fits: false, cause: "notMarked" };
  if (!workType) return { fits: false, cause: "workTypeNotSet" };
  if (audience !== workType) return { fits: false, cause: "wrongWorkType" };
  return { fits: true };
}

/** The newest document in place of this one, retired or not, or `null` when
 * nothing replaced it. Also `null` if the links ever go round in a circle, which
 * the function that sets them rules out. */
export async function newestReplacement(
  ctx: Pick<QueryCtx, "db">,
  task: Doc<"onboardingTasks">,
): Promise<Doc<"onboardingTasks"> | null> {
  const seen = new Set([task._id]);
  let newest: Doc<"onboardingTasks"> | null = null;
  let nextId = task.replacedBy;
  while (nextId) {
    if (seen.has(nextId)) return null;
    seen.add(nextId);
    newest = await ctx.db.get(nextId);
    nextId = newest?.replacedBy;
  }
  return newest;
}

async function requireOwnOpen(
  ctx: Pick<QueryCtx, "db">,
  access: Access,
  assignmentId: Id<"onboardingAssignments">,
  kind?: TaskKind,
): Promise<Assignment> {
  const assignment = await ctx.db.get(assignmentId);
  if (
    !assignment ||
    assignment.userId !== access.user._id ||
    assignment.state !== "open" ||
    (kind && assignment.kind !== kind)
  ) {
    throw new ConvexError(NOT_OPEN);
  }
  return assignment;
}

/** The caller's own open assignment of this kind (without one: of any kind), or
 * an error. The same error for one that is someone else's, finished, or never
 * there. Works while locked. For a document, call `documentFits` too: this
 * doesn't. */
export async function ownOpenAssignment(
  ctx: Pick<QueryCtx, "db">,
  token: string,
  assignmentId: Id<"onboardingAssignments">,
  kind?: TaskKind,
): Promise<{
  access: Access;
  assignment: Assignment;
  version: Doc<"onboardingVersions">;
}> {
  const access = await requireSessionEvenLocked(ctx, token);
  const assignment = await requireOwnOpen(ctx, access, assignmentId, kind);
  const version = await ctx.db.get(assignment.versionId);
  if (!version) throw new Error(`No version for assignment ${assignmentId}`);
  return { access, assignment, version };
}

/** Checks again that it is the caller's, open and of this kind, and for a W-9
 * that W-9s can be signed now. Then it marks it done with server time and
 * writes the audit row. It does not check any proof: call it last, in the same
 * mutation that checked and stored the proof. */
export async function finishAssignment(
  ctx: MutationCtx,
  access: Access,
  assignment: Assignment,
  kind: TaskKind,
): Promise<void> {
  // Read again: the one passed in may be from before it ended.
  const current = await requireOwnOpen(ctx, access, assignment._id, kind);
  if (kind === "taxform") await requireW9CanBeSigned(ctx);
  await saveEnding(
    ctx,
    current,
    endAssignment(current, { state: "done" }, Date.now()),
  );
  await writeAudit(ctx, {
    actorId: access.user._id,
    action: "onboarding.finished",
    targetId: current.userId,
    after: {
      assignmentId: current._id,
      taskId: current.taskId,
      versionId: current.versionId,
    },
  });
}

import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { type Access, requireSessionEvenLocked } from "./access";
import { writeAudit } from "./audit";
import { dayOf, requireDate } from "./dates";
import { requireReason } from "./reason";

/**
 * Required onboarding: the rules for how one person's task ends. Only an open
 * one can, once. No public function uses this yet.
 */

export const taskKindValidator = v.union(
  v.literal("video"),
  v.literal("acknowledge"),
  v.literal("sign"),
);
export type TaskKind = typeof taskKindValidator.type;

export const workTypeValidator = v.union(
  v.literal("employee"),
  v.literal("contractor"),
);

type Assignment = Doc<"onboardingAssignments">;
type Refusal = NonNullable<Assignment["refusal"]>;

const MAX_WITNESS_NAME = 200;

/** One answer for a task that is someone else's, ended, of another kind or not
 * there, so that nobody can find out which tasks exist. */
const NOT_OPEN = "That task is not open for you.";

/** A real day, and not after today on the shop's calendar. */
function requirePastDay(ms: number, label: string, now: number): number {
  requireDate(ms, label);
  if (dayOf(ms) > dayOf(now)) {
    throw new ConvexError(`${label} is in the future.`);
  }
  return ms;
}

/** Refuse a refusal nobody could stand behind: given on a day that has not
 * come, or witnessed by the person who recorded it or the one it is about.
 * Returns it as it is stored. For the caller to check: whether the task may
 * have one, whether a witness's account exists, and whether a typed name is one
 * of those two people. */
export function requireRefusal(
  refusal: Refusal,
  aboutId: Id<"adminUsers">,
  now: number,
): Refusal {
  requirePastDay(refusal.givenOn, "The day it was given", now);
  const { witness } = refusal;
  if ("userId" in witness) {
    if (witness.userId === refusal.by || witness.userId === aboutId) {
      throw new ConvexError(
        "The witness can't be who recorded it or who it is about.",
      );
    }
    return refusal;
  }
  const name = witness.name.trim();
  // Hidden characters can leave a blank where the name should be.
  if (
    !/\p{L}/u.test(name) ||
    /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u.test(name)
  ) {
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
      /** The assignment's own version: nobody signed it before it was made. */
      version: Pick<Doc<"onboardingVersions">, "_id" | "createdAt">;
    }
  | { state: "declined" | "waived"; by: Id<"adminUsers">; reason: string };

/**
 * What to write on an assignment to end it, or an error for an end that can't
 * be true. Every end state is made here. It does not check who may do it.
 */
export function endAssignment(
  assignment: Pick<
    Assignment,
    "userId" | "versionId" | "kind" | "state" | "refusal"
  >,
  ending: Ending,
  now: number,
): Pick<Assignment, "state" | "finishedAt" | "ended"> {
  if (assignment.state !== "open") {
    throw new ConvexError("That task has already ended.");
  }
  if (ending.state === "done") return { state: "done", finishedAt: now };

  const { state, by } = ending;
  if (assignment.kind === "video" && state !== "waived") {
    throw new ConvexError("A video can only be watched or waived.");
  }
  if (ending.state === "paper") {
    if (ending.version._id !== assignment.versionId) {
      throw new ConvexError("That is not the version this person was given.");
    }
    const label = "The date on the page";
    const signedOn = requirePastDay(ending.signedOn, label, now);
    requireDate(signedOn, label, {
      notBefore: {
        at: ending.version.createdAt,
        message: `${label} is before this version was made.`,
      },
    });
    return { state, ended: { by, at: now, signedOn } };
  }
  if (state === "declined") {
    if (!assignment.refusal) {
      throw new ConvexError("Record the refusal first.");
    }
    requireRefusal(assignment.refusal, assignment.userId, now);
  }
  const reason = requireReason(
    ending.reason,
    state === "declined"
      ? "they may work without signing"
      : "this task is waived",
  );
  return { state, ended: { by, at: now, reason } };
}

async function requireOwnOpen(
  ctx: Pick<QueryCtx, "db">,
  access: Access,
  assignmentId: Id<"onboardingAssignments">,
  kind: TaskKind,
): Promise<Assignment> {
  const assignment = await ctx.db.get(assignmentId);
  if (
    !assignment ||
    assignment.userId !== access.user._id ||
    assignment.state !== "open" ||
    assignment.kind !== kind
  ) {
    throw new ConvexError(NOT_OPEN);
  }
  return assignment;
}

/** The caller's own open assignment of this kind, or an error. The same error
 * for one that is someone else's, finished, or never there. Works while
 * locked. */
export async function ownOpenAssignment(
  ctx: Pick<QueryCtx, "db">,
  token: string,
  assignmentId: Id<"onboardingAssignments">,
  kind: TaskKind,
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

/** Checks again that it is the caller's, open and of this kind, then marks it
 * done with server time and writes the audit row. It does not check any proof:
 * call it last, in the same mutation that checked and stored the proof. */
export async function finishAssignment(
  ctx: MutationCtx,
  access: Access,
  assignment: Assignment,
  kind: TaskKind,
): Promise<void> {
  // Read again: the one passed in may be from before it ended.
  const current = await requireOwnOpen(ctx, access, assignment._id, kind);
  await ctx.db.patch(
    current._id,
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

import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { type Access, roleOf } from "./access";
import { writeAudit } from "./audit";
import { endAssignment } from "./onboarding";
import { requirePermission } from "./onboardingCatalog";
import { outranks } from "./permissions";
import { refusePrivateNumbers } from "./privateNumbers";

/**
 * Closing somebody's onboarding task without it being done: who may, and the
 * closing itself. The public function is in ../onboarding.ts.
 */

type Ctx = Pick<QueryCtx, "db">;
type Assignment = Doc<"onboardingAssignments">;

/** `at` is when the refusal was recorded. `refusedEarlier`: on another time
 * this person had the same task. */
export type MayClose =
  | { may: true }
  | { may: false; cause: "own" | "rank" }
  | {
      may: false;
      cause: "ownerDecides";
      why: "refused" | "refusedEarlier";
      at: number;
    };

const NO_ACCESS = "You do not have access to that.";

/** Who decides about a task after the person refused it: only the account whose
 * id is in `ADMIN_OWNER_ID`, an env var on the Convex deployment, and only while
 * it is an owner. Another owner doesn't, and without the setting nobody does. */
export const mayDecideRefusal = ({
  user,
  role,
}: Pick<Access, "user" | "role">): boolean =>
  role === "owner" && user._id === process.env.ADMIN_OWNER_ID;

/** The refusal on this assignment, or else the newest one this person ever gave
 * for the same task: in any version, however it ended, and also when they
 * signed it in between. */
async function refusalOf(ctx: Ctx, assignment: Assignment) {
  if (assignment.refusal) {
    return { why: "refused", at: assignment.refusal.at } as const;
  }
  const rows = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_task", (q) =>
      q.eq("userId", assignment.userId).eq("taskId", assignment.taskId),
    )
    .collect();
  const times = rows.flatMap(({ refusal }) => (refusal ? [refusal.at] : []));
  if (times.length === 0) return null;
  return { why: "refusedEarlier", at: Math.max(...times) } as const;
}

/**
 * Whether the viewer may close this task, or the first cause why not. The one
 * rule for that, and it writes nothing. It says nothing about the permission,
 * or about whether the task is still open.
 */
export async function mayClose(
  ctx: Ctx,
  access: Access,
  assignment: Assignment,
): Promise<MayClose> {
  // First: a developer outranks everyone, themselves included.
  if (assignment.userId === access.user._id)
    return { may: false, cause: "own" };
  const person = await ctx.db.get(assignment.userId);
  if (!person || !outranks(access.role, roleOf(person))) {
    return { may: false, cause: "rank" };
  }
  const refusal = await refusalOf(ctx, assignment);
  if (refusal && !mayDecideRefusal(access)) {
    return { may: false, cause: "ownerDecides", ...refusal };
  }
  return { may: true };
}

/** The permission, then `mayClose` as an error. It doesn't look at whether the
 * task is still open: `endAssignment` does. */
export async function requireMayEndFor(
  ctx: Ctx,
  access: Access,
  assignment: Assignment,
): Promise<void> {
  requirePermission(access, "onboarding.manage");
  const answer = await mayClose(ctx, access, assignment);
  if (answer.may) return;
  if (answer.cause === "rank") throw new ConvexError(NO_ACCESS);
  throw new ConvexError(
    answer.cause === "own"
      ? "You can't close your own task."
      : "Only the owner can close this one, because it was refused before.",
  );
}

/** Closes one task and writes the audit row. One that isn't there gets the same
 * refusal as no permission. */
export async function closeAssignment(
  ctx: MutationCtx,
  access: Access,
  assignmentId: Id<"onboardingAssignments">,
  reason: string,
): Promise<void> {
  requirePermission(access, "onboarding.manage");
  const assignment = await ctx.db.get(assignmentId);
  if (!assignment) throw new ConvexError(NO_ACCESS);
  await requireMayEndFor(ctx, access, assignment);
  const closed = endAssignment(
    assignment,
    { state: "waived", by: access.user._id, reason },
    Date.now(),
  );
  refusePrivateNumbers(reason);
  await ctx.db.patch(assignmentId, closed);
  await writeAudit(ctx, {
    actorId: access.user._id,
    action: "onboarding.waived",
    targetId: assignment.userId,
    reason: closed.ended?.reason,
    after: {
      assignmentId,
      taskId: assignment.taskId,
      versionId: assignment.versionId,
    },
  });
}

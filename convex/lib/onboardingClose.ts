import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { type Access, isAdminOwnerId, mayRunSigning, roleOf } from "./access";
import { writeAudit } from "./audit";
import { endAssignment, saveEnding } from "./onboarding";
import { requirePermission } from "./onboardingCatalog";
import { outranks } from "./permissions";
import { refusePrivateNumbersAndNineDigits } from "./privateNumbers";
import { requireRunsSigning } from "./signRights";

/**
 * Closing somebody's onboarding task without it being done: who may, and the
 * closing itself. The public function is in ../onboarding.ts.
 */

type Ctx = Pick<QueryCtx, "db">;
type Assignment = Doc<"onboardingAssignments">;

/** `signing`: a document to sign, which only the two accounts that run signing
 * close. `at` is when the refusal was recorded, or their message "I don't want to
 * sign" was sent (`wontSign`). "Earlier": about another time this person had the
 * same task. */
export const mayCloseValidator = v.union(
  v.object({ may: v.literal(true) }),
  v.object({
    may: v.literal(false),
    cause: v.union(v.literal("signing"), v.literal("own"), v.literal("rank")),
  }),
  v.object({
    may: v.literal(false),
    cause: v.literal("ownerDecides"),
    why: v.union(
      v.literal("refused"),
      v.literal("refusedEarlier"),
      v.literal("wontSign"),
      v.literal("wontSignEarlier"),
    ),
    at: v.number(),
  }),
);
export type MayClose = Infer<typeof mayCloseValidator>;

const NO_ACCESS = "You do not have access to that.";

/** Who decides about a task after the person refused it, or said they don't want
 * to sign it: only the account whose id is in `ADMIN_OWNER_ID`, an env var on
 * the Convex deployment, and only while it is an owner. Another owner doesn't,
 * and without the setting nobody does. */
export const mayDecideRefusal = ({
  user,
  role,
}: Pick<Access, "user" | "role">): boolean =>
  role === "owner" && isAdminOwnerId(user._id);

/** Whether the viewer decides about this task after the person refused it, or
 * said they don't want to sign it. Never about their own. That is
 * `mayDecideRefusal`, and for a document to sign of the owner account itself the
 * other account that runs signing. */
export async function mayDecideAbout(
  ctx: Ctx,
  access: Access,
  { kind, userId }: Pick<Assignment, "kind" | "userId">,
): Promise<boolean> {
  if (userId === access.user._id) return false;
  if (mayDecideRefusal(access)) return true;
  return (
    kind === "sign" &&
    isAdminOwnerId(userId) &&
    (await mayRunSigning(ctx, access.user))
  );
}

/** Every time this person had the same task, also this one. */
const sameTask = (ctx: Ctx, { userId, taskId }: Assignment) =>
  ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_task", (q) =>
      q.eq("userId", userId).eq("taskId", taskId),
    )
    .collect();

/** Their last "I don't want to sign" about this assignment, handled or not, or
 * else the newest one about another time they had the same task. */
export async function wontSignOf(
  ctx: Ctx,
  assignment: Assignment,
): Promise<Doc<"onboardingMessages"> | null> {
  const lastAbout = ({ _id }: Assignment) =>
    ctx.db
      .query("onboardingMessages")
      .withIndex("by_assignment", (q) =>
        q.eq("assignmentId", _id).eq("kind", "wontSign"),
      )
      .order("desc")
      .first();
  const own = await lastAbout(assignment);
  if (own) return own;
  const rows = await sameTask(ctx, assignment);
  const messages = await Promise.all(rows.map(lastAbout));
  const [newest] = messages
    .flatMap((message) => message ?? [])
    .sort((a, b) => b.at - a.at);
  return newest ?? null;
}

/** The refusal on this assignment, or else the newest one this person ever gave
 * for the same task: in any version, however it ended, and also when they
 * signed it in between. Without one, "I don't want to sign" by the same rule. */
export async function refusalOf(ctx: Ctx, assignment: Assignment) {
  if (assignment.refusal) {
    return { why: "refused", at: assignment.refusal.at } as const;
  }
  const rows = await sameTask(ctx, assignment);
  const times = rows.flatMap(({ refusal }) => (refusal ? [refusal.at] : []));
  if (times.length > 0) {
    return { why: "refusedEarlier", at: Math.max(...times) } as const;
  }
  const message = await wontSignOf(ctx, assignment);
  if (!message) return null;
  const why =
    message.assignmentId === assignment._id ? "wontSign" : "wontSignEarlier";
  return { why, at: message.at } as const;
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
  // Before everything: to anybody else no other cause may show.
  if (assignment.kind === "sign" && !(await mayRunSigning(ctx, access.user))) {
    return { may: false, cause: "signing" };
  }
  // Before the rank: a developer outranks everyone, themselves included.
  if (assignment.userId === access.user._id)
    return { may: false, cause: "own" };
  const person = await ctx.db.get(assignment.userId);
  // The two accounts that run signing close a document to sign for anybody else,
  // also for each other.
  const ranks =
    assignment.kind === "sign" ||
    (person && outranks(access.role, roleOf(person)));
  if (!person || !ranks) return { may: false, cause: "rank" };
  const refusal = await refusalOf(ctx, assignment);
  if (refusal && !(await mayDecideAbout(ctx, access, assignment))) {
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
  if (answer.cause === "signing" || answer.cause === "rank") {
    throw new ConvexError(NO_ACCESS);
  }
  if (answer.cause === "ownerDecides") {
    const refused = answer.why === "refused" || answer.why === "refusedEarlier";
    throw new ConvexError(
      refused
        ? "Only the owner can close this one, because it was refused before."
        : "Only the owner can close this one, because they said they don't want to sign it.",
    );
  }
  throw new ConvexError("You can't close your own task.");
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
  const by =
    assignment.kind === "sign"
      ? { role: access.role, right: await requireRunsSigning(ctx, access) }
      : {};
  const closed = endAssignment(
    assignment,
    { state: "waived", by: access.user._id, reason },
    Date.now(),
  );
  refusePrivateNumbersAndNineDigits(reason);
  await saveEnding(ctx, assignment, closed);
  await writeAudit(ctx, {
    actorId: access.user._id,
    action: "onboarding.waived",
    targetId: assignment.userId,
    reason: closed.ended?.reason,
    after: {
      assignmentId,
      taskId: assignment.taskId,
      versionId: assignment.versionId,
      ...by,
    },
  });
}

import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { limitOnboardingMessage } from "../rateLimits";
import { writeAudit } from "./audit";
import { type MessageKind, ownOpenAssignment } from "./onboarding";
import { refusePrivateNumbersAndNineDigits } from "./privateNumbers";

/**
 * What people tell HR about their onboarding tasks. The public function is in
 * ../onboardingMessages.ts.
 */

const MAX_CHARS = 500;

/** Trimmed, or nothing when it is empty or draws as nothing. */
function requireText(
  kind: MessageKind,
  text: string | undefined,
): string | undefined {
  const said = text?.trim() ?? "";
  if (said.length > MAX_CHARS) {
    throw new ConvexError(
      `Keep the message to ${MAX_CHARS} characters or fewer.`,
    );
  }
  // Some letters draw as blanks.
  const drawn = said.replace(
    /[\p{Default_Ignorable_Code_Point}\u2800\s]/gu,
    "",
  );
  if (kind === "question" && !/[\p{L}\p{N}]/u.test(drawn)) {
    throw new ConvexError("Type your question.");
  }
  refusePrivateNumbersAndNineDigits(said);
  return drawn ? said : undefined;
}

/** Saves a message about the caller's own open task, of any kind, and changes
 * nothing about the task. The same one again, while the first isn't handled,
 * saves nothing and is no error. Works while locked. */
export async function sendMessage(
  ctx: MutationCtx,
  token: string,
  assignmentId: Id<"onboardingAssignments">,
  kind: MessageKind,
  text: string | undefined,
): Promise<void> {
  const { access, assignment } = await ownOpenAssignment(
    ctx,
    token,
    assignmentId,
  );
  if (
    kind === "wontSign" &&
    assignment.kind !== "acknowledge" &&
    assignment.kind !== "sign"
  ) {
    throw new ConvexError(
      assignment.kind === "taxform"
        ? "You can't send this about the W-9. Ask a question instead."
        : "Videos have no signature. Choose another one.",
    );
  }
  const said = requireText(kind, text);
  const before = await ctx.db
    .query("onboardingMessages")
    .withIndex("by_assignment", (q) =>
      q.eq("assignmentId", assignmentId).eq("kind", kind),
    )
    .collect();
  if (before.some((m) => m.handledAt === undefined && m.text === said)) return;

  const userId = access.user._id;
  await limitOnboardingMessage(ctx, userId, kind);
  const messageId = await ctx.db.insert("onboardingMessages", {
    userId,
    assignmentId,
    kind,
    text: said,
    at: Date.now(),
  });
  const { taskId, versionId } = assignment;
  await writeAudit(ctx, {
    actorId: userId,
    action: "onboarding.messageSent",
    targetId: userId,
    // Never the text.
    after: { messageId, kind, assignmentId, taskId, versionId },
  });
}

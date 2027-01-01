import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { limitOnboardingMessage } from "../rateLimits";
import { type Access, mayRunSigning, roleOf } from "./access";
import { writeAudit } from "./audit";
import { shownName } from "./names";
import {
  assignmentStateValidator,
  type MessageKind,
  messageKindValidator,
  ownOpenAssignment,
  taskKindValidator,
} from "./onboarding";
import { requirePermission } from "./onboardingCatalog";
import { mayDecideAbout } from "./onboardingClose";
import { outranks } from "./permissions";
import { refusePrivateNumbersAndNineDigits } from "./privateNumbers";

/**
 * What people tell HR about their onboarding tasks: sending it, who sees it,
 * marking it handled and removing its text. The public functions are in ../onboardingMessages.ts.
 */

type Ctx = Pick<QueryCtx, "db">;
type Message = Doc<"onboardingMessages">;
type Assignment = Doc<"onboardingAssignments">;

const MAX_CHARS = 500;
/** Of one kind about one task, not handled yet. It also bounds the list. */
const MAX_WAITING = 3;
const MAX_SHOWN = 200;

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

function audit(
  ctx: MutationCtx,
  access: Access,
  action:
    | "onboarding.messageSent"
    | "onboarding.messageHandled"
    | "onboarding.messageTextRemoved",
  messageId: Id<"onboardingMessages">,
  kind: MessageKind,
  { _id, userId, taskId, versionId }: Assignment,
) {
  return writeAudit(ctx, {
    actorId: access.user._id,
    action,
    targetId: userId,
    // Never the text.
    after: { messageId, kind, assignmentId: _id, taskId, versionId },
  });
}

/** Saves a message about the caller's own open task, of any kind, and changes
 * nothing about the task. The same one again, while the first isn't handled,
 * saves nothing and is no error. Another one is refused while three of that
 * kind about that task aren't handled. Works while locked. */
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
  const waiting = before.filter(({ handledAt }) => handledAt === undefined);
  // One without its text may have said something else.
  const same = (message: Message) =>
    message.text === said && message.textRemovedAt === undefined;
  if (waiting.some(same)) return;
  if (waiting.length >= MAX_WAITING) {
    throw new ConvexError(
      `You already have ${MAX_WAITING} messages of this kind waiting about this task. You can send another once someone has dealt with one.`,
    );
  }

  const userId = access.user._id;
  await limitOnboardingMessage(ctx, userId, kind);
  const messageId = await ctx.db.insert("onboardingMessages", {
    userId,
    assignmentId,
    kind,
    text: said,
    at: Date.now(),
  });
  await audit(
    ctx,
    access,
    "onboarding.messageSent",
    messageId,
    kind,
    assignment,
  );
}

/** Whether the caller may see this person's messages. An owner or a developer
 * sees everybody's, anyone else those of the people below them, and nobody their
 * own. It says nothing about the permission. */
const maySeeMessagesOf = (access: Access, sender: Doc<"adminUsers">) =>
  sender._id !== access.user._id &&
  (access.role === "owner" || outranks(access.role, roleOf(sender)));

async function assignmentOf(ctx: Ctx, message: Message): Promise<Assignment> {
  const assignment = await ctx.db.get(message.assignmentId);
  if (!assignment) throw new Error(`No assignment for message ${message._id}`);
  return assignment;
}

/** Whether the caller may see this message, and so mark it handled. "I don't want
 * to sign" about a document to sign is only for the account that decides what
 * happens next. */
async function maySeeMessage(
  ctx: Ctx,
  access: Access,
  message: Message,
  sender: Doc<"adminUsers">,
): Promise<boolean> {
  if (!maySeeMessagesOf(access, sender)) return false;
  if (message.kind !== "wontSign") return true;
  const assignment = await assignmentOf(ctx, message);
  return (
    assignment.kind !== "sign" ||
    (await mayDecideAbout(ctx, access, assignment))
  );
}

/** Every handled "I don't want to sign" about a document to sign. */
async function handledNos(ctx: Ctx): Promise<Message[]> {
  const papers = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_kind", (q) => q.eq("kind", "sign"))
    .collect();
  const said = await Promise.all(
    papers.map(({ _id }) =>
      ctx.db
        .query("onboardingMessages")
        .withIndex("by_assignment", (q) =>
          q.eq("assignmentId", _id).eq("kind", "wontSign"),
        )
        .collect(),
    ),
  );
  return said.flat().filter(({ handledAt }) => handledAt !== undefined);
}

export const messageRowValidator = v.object({
  messageId: v.id("onboardingMessages"),
  kind: messageKindValidator,
  text: v.union(v.string(), v.null()),
  /** There was a text, and the owner removed it. */
  textRemoved: v.boolean(),
  /** Whether the caller may remove the text. No when there is none. */
  mayRemoveText: v.boolean(),
  at: v.number(),
  userId: v.id("adminUsers"),
  name: v.string(),
  assignmentId: v.id("onboardingAssignments"),
  taskId: v.id("onboardingTasks"),
  versionId: v.id("onboardingVersions"),
  taskKind: taskKindValidator,
  /** Of the version they were given. */
  title: v.string(),
  /** The task can have ended since. */
  state: assignmentStateValidator,
  /** Only ever set on "I don't want to sign" about a document to sign. */
  handledAt: v.union(v.number(), v.null()),
});

async function rowOf(
  ctx: Ctx,
  access: Access,
  message: Message,
  sender: Doc<"adminUsers">,
) {
  const assignment = await assignmentOf(ctx, message);
  const version = await ctx.db.get(assignment.versionId);
  if (!version) throw new Error(`No version for assignment ${assignment._id}`);
  return {
    messageId: message._id,
    kind: message.kind,
    text: message.text ?? null,
    textRemoved: message.textRemovedAt !== undefined,
    mayRemoveText:
      message.text !== undefined &&
      (await mayDecideAbout(ctx, access, assignment)),
    at: message.at,
    userId: sender._id,
    name: shownName(sender),
    assignmentId: assignment._id,
    taskId: assignment.taskId,
    versionId: assignment.versionId,
    taskKind: assignment.kind,
    title: version.title,
    state: assignment.state,
    handledAt: message.handledAt ?? null,
  };
}

/** The first 200 that aren't handled, of the ones the caller may see: every "I
 * don't want to sign" first, then the oldest first. For the account that decides
 * about them, the ones about a document to sign stay on it once handled, after the
 * open ones. */
export async function openMessages(ctx: Ctx, access: Access) {
  requirePermission(access, "onboarding.manage");
  const open = await ctx.db
    .query("onboardingMessages")
    .withIndex("by_handled", (q) => q.eq("handledAt", undefined))
    .collect();
  const urgent = (message: Message) => message.kind === "wontSign";
  const inOrder = [
    ...open.filter(urgent),
    ...((await mayRunSigning(ctx, access.user)) ? await handledNos(ctx) : []),
    ...open.filter((message) => !urgent(message)),
  ];
  const senders = new Map<Id<"adminUsers">, Doc<"adminUsers"> | null>();
  const seen: [Message, Doc<"adminUsers">][] = [];
  for (const message of inOrder) {
    if (seen.length > MAX_SHOWN) break;
    const { userId } = message;
    if (!senders.has(userId)) senders.set(userId, await ctx.db.get(userId));
    const sender = senders.get(userId);
    if (sender && (await maySeeMessage(ctx, access, message, sender))) {
      seen.push([message, sender]);
    }
  }
  return {
    messages: await Promise.all(
      seen
        .slice(0, MAX_SHOWN)
        .map(([message, sender]) => rowOf(ctx, access, message, sender)),
    ),
    more: seen.length > MAX_SHOWN,
  };
}

/** One the caller may not see gets the same refusal as one that isn't there. */
export async function handleMessage(
  ctx: MutationCtx,
  access: Access,
  messageId: Id<"onboardingMessages">,
): Promise<void> {
  requirePermission(access, "onboarding.manage");
  const message = await ctx.db.get(messageId);
  const sender = message && (await ctx.db.get(message.userId));
  if (
    !message ||
    !sender ||
    !(await maySeeMessage(ctx, access, message, sender))
  ) {
    throw new ConvexError("You do not have access to that.");
  }
  if (message.handledAt !== undefined) {
    if (message.handledBy === access.user._id) return;
    throw new ConvexError("Someone already dealt with this.");
  }
  await ctx.db.patch(messageId, {
    handledAt: Date.now(),
    handledBy: access.user._id,
  });
  await audit(
    ctx,
    access,
    "onboarding.messageHandled",
    messageId,
    message.kind,
    await assignmentOf(ctx, message),
  );
}

/** Takes the text out of a message, also a handled one, and nothing else. Only
 * for the account that decides about a refusal of that task, so never your own.
 * Without a text, or a second time, it does nothing. */
export async function removeMessageText(
  ctx: MutationCtx,
  access: Access,
  messageId: Id<"onboardingMessages">,
): Promise<void> {
  requirePermission(access, "onboarding.manage");
  const message = await ctx.db.get(messageId);
  const assignment = message && (await assignmentOf(ctx, message));
  if (!assignment || !(await mayDecideAbout(ctx, access, assignment))) {
    throw new ConvexError("You do not have access to that.");
  }
  if (message.text === undefined) return;
  await ctx.db.patch(messageId, { text: undefined, textRemovedAt: Date.now() });
  await audit(
    ctx,
    access,
    "onboarding.messageTextRemoved",
    messageId,
    message.kind,
    assignment,
  );
}

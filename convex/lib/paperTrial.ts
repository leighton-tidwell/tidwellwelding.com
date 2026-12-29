import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { type Access, isSigningAccountId, roleOf, statusOf } from "./access";
import { currentWording } from "./consent";
import { isSavedContractor } from "./onboarding";
import { mayDecideRefusal, refusalOf } from "./onboardingClose";
import { outranks } from "./permissions";
import type { signInvitedBy } from "./signPapers";
import { signingIsOn } from "./signSwitches";

/**
 * What giving a document to sign asks on top of any other task: for now one
 * document, one person, and two accounts that may give it. `assignPaper`
 * (onboardingAssign.ts) does the giving. Opening and signing ask about the person
 * again (signing.ts). No refusal here names the person who has the document.
 */

type Ctx = Pick<QueryCtx, "db">;
type Person = Doc<"adminUsers">;

/** Whether this account may have a document to sign: active, with a role below
 * owner, saved as a contractor, and neither of the two that run signing. */
export const canHavePaper = (person: Person): boolean => {
  const role = roleOf(person);
  return (
    statusOf(person) === "active" &&
    role !== null &&
    outranks("owner", role) &&
    isSavedContractor(person) &&
    !isSigningAccountId(person._id)
  );
};

export function requireTrialPerson(person: Person): void {
  if (canHavePaper(person)) return;
  throw new ConvexError(
    "This document can only go to an active account that is marked as a contractor and isn't an owner, a developer or one of the two that run signing.",
  );
}

/** Refuses to open or sign a document for somebody who couldn't be given it as
 * their account is now, or who gave it to themselves. */
export function requireMaySign(
  person: Person,
  { assignedBy }: Pick<Doc<"onboardingAssignments">, "assignedBy">,
): void {
  if (canHavePaper(person) && assignedBy !== person._id) return;
  throw new ConvexError(
    "You can't open or sign this document with this account. Tell the office.",
  );
}

/** Refuses to make somebody an owner or a developer while they have a document
 * to sign open: from then on it couldn't be signed or closed as it should. */
export async function requireNoOpenPaper(
  ctx: Ctx,
  userId: Id<"adminUsers">,
): Promise<void> {
  const rows = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_task", (q) => q.eq("userId", userId))
    .collect();
  if (rows.every(({ kind, state }) => kind !== "sign" || state !== "open")) {
    return;
  }
  throw new ConvexError(
    "They have a document to sign open. It has to be signed or closed before they can become an owner or a developer.",
  );
}

/** Whether a document's version was approved with the consent wording that is
 * current now. With another one it can't be given, opened or signed. */
export async function hasCurrentConsent({
  consentVersion,
  consentSha256,
}: Doc<"signVersions">): Promise<boolean> {
  const { version, sha256 } = await currentWording();
  return consentVersion === version && consentSha256 === sha256;
}

type TrialPaper = {
  task: Doc<"onboardingTasks">;
  versionId: Id<"onboardingVersions">;
};

const cantBeGiven = ({ title }: Doc<"onboardingTasks">) =>
  new ConvexError(`${title} can't be given right now.`);

/** Refuses unless signing is on, this is the one document that can be given, and
 * it was approved with the current consent wording. The part of `requireTrial`
 * that needs no person. */
export async function requireTrialPaper(
  ctx: Ctx,
  { task, versionId }: TrialPaper,
): Promise<void> {
  if (!(await signingIsOn(ctx))) {
    throw new ConvexError("Signing is off, so nothing was given.");
  }
  // Two rows would mean that one of the limits didn't hold: nothing is given.
  const papers = await ctx.db.query("signTrialPapers").take(2);
  if (papers.length !== 1 || papers[0]?.taskId !== task._id)
    throw cantBeGiven(task);
  const signVersions = await ctx.db
    .query("signVersions")
    .withIndex("by_version", (q) => q.eq("versionId", versionId))
    .take(2);
  const [signVersion] = signVersions;
  if (!signVersion || signVersions.length !== 1) throw cantBeGiven(task);
  if (!(await hasCurrentConsent(signVersion))) throw cantBeGiven(task);
}

/** `requireTrialPaper`, and refuses when anybody else was ever given one. It is
 * given again only after it was closed, and only by the owner account once this
 * person refused it or said they don't want to sign. Returns this person's row,
 * or null the first time. */
export async function requireTrial(
  ctx: Ctx,
  access: Access,
  given: TrialPaper & { person: Person },
): Promise<Doc<"signTrialPeople"> | null> {
  const { person, task } = given;
  await requireTrialPaper(ctx, given);
  const people = await ctx.db.query("signTrialPeople").take(2);
  // Every document to sign that anybody was ever given, however it ended.
  const before = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_kind", (q) => q.eq("kind", "sign"))
    .collect();
  if ([...people, ...before].some(({ userId }) => userId !== person._id)) {
    throw new ConvexError("This document can go to one person for now.");
  }
  const [known] = people;
  const [first] = before;
  if (!known && !first) return null;
  if (
    !known ||
    !first ||
    people.length !== 1 ||
    !before.some(({ _id }) => _id === known.assignmentId) ||
    before.some(({ taskId }) => taskId !== task._id)
  ) {
    throw cantBeGiven(task);
  }
  if (before.some(({ state }) => state !== "waived")) {
    throw new ConvexError(
      `${task.title} can be given again only after it was closed.`,
    );
  }
  if ((await refusalOf(ctx, first)) && !mayDecideRefusal(access)) {
    throw new ConvexError("Only the owner can give this one again.");
  }
  return known;
}

/** Who made this account, from the audit log. Never a guess: anything but one
 * clear row is `notKnown`. */
export async function inviterOf(
  ctx: Ctx,
  userId: Id<"adminUsers">,
): Promise<typeof signInvitedBy.type> {
  const rowsOf = (action: string) =>
    ctx.db
      .query("auditLog")
      .withIndex("by_target_action", (q) =>
        q.eq("targetId", userId).eq("action", action),
      )
      .take(2);
  const invited = await rowsOf("user.invite");
  const created = await rowsOf("user.create");
  const [row, second] = [...invited, ...created];
  if (!row || second) return "notKnown";
  if (row.action === "user.invite") {
    return row.actorId ? { userId: row.actorId } : "notKnown";
  }
  return row.actorId ? "notKnown" : "commandLine";
}

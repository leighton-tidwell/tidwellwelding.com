import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  type Access,
  mayGiveAnyone,
  mayRunSigning,
  roleOf,
  statusOf,
} from "./access";
import { currentWording } from "./consent";
import { isSavedContractor } from "./onboarding";
import { mayDecideAbout, refusalOf } from "./onboardingClose";
import type { signInvitedBy } from "./signPapers";

/**
 * What giving a document to sign asks on top of any other task. By hand:
 * `assignPaper` (onboardingAssign.ts). One on a default list also comes with
 * that list, or later from it: `giveDefaultList` (onboardingGiveList.ts).
 * Opening and signing ask about the person again (signing.ts).
 */

type Ctx = Pick<QueryCtx, "db">;
type Person = Doc<"adminUsers">;

/** Whether a default list may give this account a document to sign: with a role,
 * and saved as a contractor. The role itself doesn't matter. */
export const canBeListedPaper = (person: Person): boolean =>
  roleOf(person) !== null && isSavedContractor(person);

/** Whether this account may have a document to sign given by hand, open it and
 * sign it: as above, and active. */
export const canHavePaper = (person: Person): boolean =>
  statusOf(person) === "active" && canBeListedPaper(person);

/** Refuses to give a document to sign to an account that can't have one. */
export function requireTrialPerson(access: Access, person: Person): void {
  if (person._id === access.user._id && !mayGiveAnyone(access)) {
    throw new ConvexError("You can't give this document to yourself.");
  }
  if (canHavePaper(person)) return;
  throw new ConvexError(
    "This document can only go to an active account that's marked as a contractor.",
  );
}

/** Refuses to open or sign a document for somebody who couldn't be given it as
 * their account is now. For one they gave themselves they also need
 * `onboarding.give.anyone`. */
export function requireMaySign(
  access: Access,
  { assignedBy }: Pick<Doc<"onboardingAssignments">, "assignedBy">,
): void {
  const person = access.user;
  if (
    canHavePaper(person) &&
    (assignedBy !== person._id || mayGiveAnyone(access))
  )
    return;
  throw new ConvexError(
    "You can't open or sign this document with this account. Tell the office.",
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

/** Refuses unless this version was approved with the current consent wording. The
 * part of `requireTrial` that needs no person. */
export async function requireTrialPaper(
  ctx: Ctx,
  { task, versionId }: TrialPaper,
): Promise<void> {
  // Two rows would leave open what signing it means: it isn't given.
  const signVersions = await ctx.db
    .query("signVersions")
    .withIndex("by_version", (q) => q.eq("versionId", versionId))
    .take(2);
  const [signVersion] = signVersions;
  if (!signVersion || signVersions.length !== 1) throw cantBeGiven(task);
  if (!(await hasCurrentConsent(signVersion))) throw cantBeGiven(task);
}

/** `requireTrialPaper`, and what happened before between this person and this
 * document. They get it again only after every earlier one was closed, so never
 * once they signed it, and after a "no" only from who decides about that. */
export async function requireTrial(
  ctx: Ctx,
  access: Access,
  given: TrialPaper & { person: Person },
): Promise<void> {
  const { person, task } = given;
  await requireTrialPaper(ctx, given);
  const before = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_task", (q) =>
      q.eq("userId", person._id).eq("taskId", task._id),
    )
    .collect();
  const [first] = before;
  if (!first) return;
  if (before.some(({ state }) => state !== "waived")) {
    throw new ConvexError(
      `${task.title} can be given again only after it was closed.`,
    );
  }
  if (
    (await refusalOf(ctx, first)) &&
    !(await mayDecideAbout(ctx, access, first))
  ) {
    if (!(await mayRunSigning(ctx, access.user))) throw cantBeGiven(task);
    throw new ConvexError("Only the owner can give this one again.");
  }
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

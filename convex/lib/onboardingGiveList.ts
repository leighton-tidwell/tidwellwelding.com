import { type Infer, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { type Access, roleOf } from "./access";
import { workTypeOf } from "./onboarding";
import {
  assignmentsOf,
  CantGive,
  canBeGiven,
  cantGiveReason,
  maySeeTasksOf,
  nextOrder,
  type PaperAccount,
  refusedAs,
  requireGivableNow,
  requireInResources,
  requireReady,
  saveAssignment,
  seesTask,
} from "./onboardingAssign";
import { requireTask } from "./onboardingCatalog";
import { askToReadFiles } from "./onboardingFiles";
import { canBeListedPaper, inviterOf, requireTrialPaper } from "./paperTrial";

/**
 * Giving somebody the default list of their role and work type
 * (docs/onboarding-default-list.md).
 */

type Task = Doc<"onboardingTasks">;

/** A task on the list that couldn't be given now. Without a title for a video the
 * caller can't see. */
export const notGivenValidator = v.object({
  taskId: v.id("onboardingTasks"),
  title: v.optional(v.string()),
  reason: cantGiveReason,
});
export type NotGiven = Infer<typeof notGivenValidator>;
/** `given` is how many tasks they got now. Left out when no list is meant for
 * them: they have no role, an owner or developer has no work type, or the
 * account is off. Also left out, with an empty `notGiven`, for a caller who may
 * not see this person's tasks. */
export type GivenList = { given?: number; notGiven: NotGiven[] };

/** The version to give, or a `CantGive`. */
async function requireListed(
  ctx: MutationCtx,
  person: Doc<"adminUsers">,
  task: Task,
): Promise<Doc<"onboardingVersions">> {
  requireInResources(task);
  const versionId = await requireGivableNow(ctx, person, task);
  if (task.kind === "sign") {
    if (!canBeListedPaper(person)) {
      throw new CantGive("workType", `${task.title} is for contractors only.`);
    }
    await refusedAs("notApproved", () =>
      requireTrialPaper(ctx, { task, versionId }),
    );
  }
  const version = await ctx.db.get(versionId);
  if (!version) throw new Error(`No version ${versionId}`);
  return version;
}

/**
 * Gives this person what is on their default list and they never had, in any
 * state, and returns how many that were and what couldn't be given now, to a caller
 * who may see their tasks as they are after the change (`maySeeTasksOf`). It closes
 * and reopens nothing.
 * What can't be given is no error, so it never stops the change that calls this.
 *
 * Call it in the mutation that changed the person, after its checks and its audit
 * rows. It reads the person and the list itself: a caller can't say what to give.
 * It doesn't ask whether the caller may give these tasks, may give a document to
 * sign or sees a video. Who can put those on a list is up to saving it.
 */
export async function giveDefaultList(
  ctx: MutationCtx,
  access: Access,
  personId: Id<"adminUsers">,
): Promise<GivenList> {
  // Nobody gives themselves a video or a document to sign.
  if (personId === access.user._id) throw new Error("Not for yourself");
  const person = await ctx.db.get(personId);
  if (!person) throw new Error(`No person ${personId}`);
  const role = roleOf(person);
  const workType = workTypeOf(person);
  if (!role || !workType || !canBeGiven(person)) return { notGiven: [] };
  const list = await ctx.db
    .query("onboardingDefaults")
    .withIndex("by_role_type", (q) =>
      q.eq("role", role).eq("workType", workType),
    )
    .unique();
  const answer = (got: GivenList): GivenList =>
    maySeeTasksOf(access, person) ? got : { notGiven: [] };
  if (!list) return answer({ given: 0, notGiven: [] });

  const before = await assignmentsOf(ctx, personId);
  const had = new Set(before.map(({ taskId }) => taskId));
  const first = nextOrder(before);
  let order = first;
  let account: PaperAccount | undefined;
  const notGiven: NotGiven[] = [];
  const toRead: Doc<"onboardingVersions">[] = [];
  for (const taskId of list.taskIds.filter((id) => !had.has(id))) {
    const task = await requireTask(ctx, taskId);
    try {
      const version = await requireListed(ctx, person, task);
      if (task.kind === "video") {
        toRead.push(version);
        await requireReady(ctx, task, version);
      }
      if (task.kind === "sign") {
        account ??= {
          email: person.email,
          accountCreatedAt: person.createdAt,
          invitedBy: await inviterOf(ctx, personId),
        };
      }
      const givable = { person, task, versionId: version._id };
      const audited = {
        ...{ from: "defaultList" as const, role: access.role },
        ...(task.kind === "sign" && account),
      };
      await saveAssignment(ctx, access, givable, audited, order);
      order += 1;
    } catch (error) {
      if (!(error instanceof CantGive)) throw error;
      const title = (await seesTask(ctx, access, task)) && task.title;
      notGiven.push({ taskId, ...(title && { title }), reason: error.reason });
    }
  }
  // Empty while no video can be given.
  await askToReadFiles(ctx, toRead, access.user._id);
  return answer({ given: order - first, notGiven });
}

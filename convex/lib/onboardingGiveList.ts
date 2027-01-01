import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { type Access, roleOf } from "./access";
import { countsAsHad, isRequired, workTypeOf } from "./onboarding";
import {
  assignmentsOf,
  CantGive,
  canBeGiven,
  cantGiveReason,
  isStarted,
  maySeeTasksOf,
  nextOrder,
  type PaperAccount,
  refusedAs,
  requireGivableNow,
  requireInResources,
  requireMadeRequired,
  requireReady,
  saveAssignment,
  saveRequired,
  seesTask,
} from "./onboardingAssign";
import { requireTask } from "./onboardingCatalog";
import { askToReadFiles } from "./onboardingFiles";
import { canBeListedPaper, inviterOf, requireTrialPaper } from "./paperTrial";

/**
 * Giving somebody the default list of their role and work type, or one task of
 * it, and what they still miss (docs/onboarding-default-list.md).
 */

type Ctx = Pick<QueryCtx, "db">;
type Person = Doc<"adminUsers">;
type Task = Doc<"onboardingTasks">;
type Version = Doc<"onboardingVersions">;
type Assignment = Doc<"onboardingAssignments">;

/** A task on the list that couldn't be given now. Without a title for a video the
 * caller can't see. */
export const notGivenValidator = v.object({
  taskId: v.id("onboardingTasks"),
  title: v.optional(v.string()),
  reason: cantGiveReason,
});
export type NotGiven = Infer<typeof notGivenValidator>;
/** `given` is how many tasks they got now, with the open optional videos that
 * became required. Left out when no list is meant for
 * them: they have no role, an owner or developer has no work type, or the
 * account is off. Also left out, with an empty `notGiven`, for a caller who may
 * not see this person's tasks. */
export type GivenList = { given?: number; notGiven: NotGiven[] };

/** A task on the list that the person misses (`countsAsHad`). Without a reason
 * when it can be given now, and without a title as above. */
export const missedValidator = v.object({
  ...notGivenValidator.fields,
  reason: v.optional(cantGiveReason),
});
type Missed = Infer<typeof missedValidator>;

/** The version to give, or a `CantGive`. With `open`, the video they have open as
 * optional, the version they do once that is required. A video that only its files
 * can still stop is added to `toRead`. Of the person, only the work type counts,
 * whether it is saved, that they have a role, and the version of `open` if they
 * started it: `missedOf` relies on that. */
async function requireListed(
  ctx: Ctx,
  person: Person,
  task: Task,
  open?: Assignment,
  toRead: Version[] = [],
): Promise<Version> {
  requireInResources(task);
  const versionId = open
    ? await requireMadeRequired(ctx, task, open)
    : await requireGivableNow(ctx, person, task);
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
  if (task.kind === "video") {
    toRead.push(version);
    await requireReady(ctx, task, version);
  }
  return version;
}

/** What is on the person's list of today and they miss (`countsAsHad`): nothing
 * when no list is saved. `optional` has the videos they have open as optional, by
 * task. Null when no list is meant for them, see `GivenList`. */
async function readMissed(ctx: Ctx, person: Person) {
  const role = roleOf(person);
  const workType = workTypeOf(person);
  if (!role || !workType || !canBeGiven(person)) return null;
  const list = await ctx.db
    .query("onboardingDefaults")
    .withIndex("by_role_type", (q) =>
      q.eq("role", role).eq("workType", workType),
    )
    .unique();
  const before = list ? await assignmentsOf(ctx, person._id) : [];
  const had = new Set(before.filter(countsAsHad).map(({ taskId }) => taskId));
  const taskIds = list?.taskIds.filter((id) => !had.has(id)) ?? [];
  const optional = new Map(
    before
      .filter((one) => one.state === "open" && !isRequired(one))
      .map((one) => [one.taskId, one]),
  );
  return { role, workType, before, taskIds, optional };
}

/** The task as the caller may know it. */
async function shownTo(ctx: Ctx, access: Access, task: Task) {
  const title = (await seesTask(ctx, access, task)) && task.title;
  return { taskId: task._id, ...(title && { title }) };
}

/** Whether this person can be given the task now, and if not, why. */
async function lookAt(
  ctx: Ctx,
  access: Access,
  person: Person,
  taskId: Id<"onboardingTasks">,
  open?: Assignment,
): Promise<Missed> {
  const task = await requireTask(ctx, taskId);
  const shown = await shownTo(ctx, access, task);
  try {
    await requireListed(ctx, person, task, open);
    return shown;
  } catch (error) {
    if (!(error instanceof CantGive)) throw error;
    return { ...shown, reason: error.reason };
  }
}

/** What these people miss of their default lists, without who misses nothing. It
 * doesn't ask whether the caller may see them. Each task is looked at once for
 * everybody it is the same for, because reading it for each of 100 people would
 * go over what Convex allows. */
export async function missedOf(ctx: Ctx, access: Access, people: Person[]) {
  const looked = new Map<string, Missed>();
  const found = [];
  for (const person of people) {
    const missed = await readMissed(ctx, person);
    if (!missed?.taskIds.length) continue;
    const { role, workType } = missed;
    const tasks: Missed[] = [];
    for (const taskId of missed.taskIds) {
      const open = missed.optional.get(taskId);
      const kept = open && (await isStarted(ctx, open)) && open.versionId;
      const key = [taskId, workType, canBeListedPaper(person), kept].join();
      const shown =
        looked.get(key) ?? (await lookAt(ctx, access, person, taskId, open));
      looked.set(key, shown);
      tasks.push(shown);
    }
    found.push({ person, role, workType, tasks });
  }
  return found;
}

/**
 * Gives this person what is on their default list and they miss (`countsAsHad`),
 * and returns how many that were and what couldn't be given now, to a caller who
 * may see their tasks as they are after the change (`maySeeTasksOf`). A video they
 * have open as optional becomes required, and gets no second row. It closes and
 * reopens nothing.
 * What can't be given is no error, so it never stops the change that calls this.
 *
 * Call it in the mutation that changed the person, after its checks and its audit
 * rows. It reads the person and the list itself: a caller can't say what to give.
 * It doesn't ask whether the caller may give these tasks, may give a document to
 * sign or sees a video. Who can put those on a list is up to saving it.
 *
 * With `only`, it gives that one task of them. Then it is an error when the task
 * isn't one of them now, or is a video that could be given but the caller can't
 * see. Whether the caller may give this person anything is still up to who calls
 * it.
 */
export async function giveDefaultList(
  ctx: MutationCtx,
  access: Access,
  personId: Id<"adminUsers">,
  only?: Id<"onboardingTasks">,
): Promise<GivenList> {
  // Nobody gives themselves a video or a document to sign.
  if (personId === access.user._id) throw new Error("Not for yourself");
  const person = await ctx.db.get(personId);
  if (!person) throw new Error(`No person ${personId}`);
  const missed = await readMissed(ctx, person);
  if (only && !missed?.taskIds.includes(only)) {
    throw new ConvexError(
      "This isn't on their default list any more, or they had it already.",
    );
  }
  if (!missed) return { notGiven: [] };
  const answer = (got: GivenList): GivenList =>
    maySeeTasksOf(access, person) ? got : { notGiven: [] };

  let order = nextOrder(missed.before);
  let given = 0;
  let account: PaperAccount | undefined;
  const notGiven: NotGiven[] = [];
  const toRead: Version[] = [];
  for (const taskId of only ? [only] : missed.taskIds) {
    const task = await requireTask(ctx, taskId);
    try {
      const open = missed.optional.get(taskId);
      const version = await requireListed(ctx, person, task, open, toRead);
      if (only && !(await seesTask(ctx, access, task))) {
        throw new ConvexError(
          "Somebody who can see this video in Resources has to give it.",
        );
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
      if (open) {
        await saveRequired(ctx, access, open, version._id, undefined, audited);
      } else {
        await saveAssignment(ctx, access, givable, audited, order);
        order += 1;
      }
      given += 1;
    } catch (error) {
      if (!(error instanceof CantGive)) throw error;
      const shown = await shownTo(ctx, access, task);
      notGiven.push({ ...shown, reason: error.reason });
    }
  }
  // Empty while no video can be given.
  await askToReadFiles(ctx, toRead, access.user._id);
  return answer({ given, notGiven });
}

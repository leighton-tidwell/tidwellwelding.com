import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  type Access,
  isSigningDeveloper,
  mayGiveAnyone,
  mayRunSigning,
  requireAccess,
  statusOf,
} from "./lib/access";
import { shownName, unnamed } from "./lib/names";
import { audienceValidator } from "./lib/onboarding";
import { mayGivePaper } from "./lib/onboardingAssign";
import { isStarter } from "./lib/onboardingCatalog";
import {
  mayClose,
  mayDecideAbout,
  refusalOf,
  wontSignOf,
} from "./lib/onboardingClose";
import { designatedOwner, withdrawnAt } from "./lib/paperJobs";
import { canHavePaper, hasCurrentConsent } from "./lib/paperTrial";
import { OTHERS_COPIES } from "./lib/permissions";
import { type QueryCtx, query } from "./lib/server";
import { ownRecord } from "./lib/signing";
import { signAct } from "./lib/signPapers";
import { done, doneValidator, publishedOf, stoppedOf } from "./paperHistory";
import { finishedFile, isCopyStopped } from "./signedCopies";
import { copyOpenings } from "./signedCopyOpens";

/**
 * What the pages for documents to sign show of a published one, and what the
 * account that asks may do with it.
 *
 * Who asks decides what is in the answer. What only the accounts that run signing
 * may know, or only the one that decides about a "no", is left out for everybody
 * else, without a field that is empty.
 */

type Assignment = Doc<"onboardingAssignments">;

/** The most openings of one signed copy that are shown. */
export const OPENINGS = 10;

const stateValidator = v.union(
  v.literal("toDo"),
  v.literal("signed"),
  v.literal("closed"),
);
const stateOf = ({ state }: Assignment): typeof stateValidator.type =>
  state === "open" ? "toDo" : state === "done" ? "signed" : "closed";

/** "I don't want to sign". `text` is what they wrote with it, or null without one. */
const messageValidator = v.object({
  messageId: v.id("onboardingMessages"),
  text: v.union(v.string(), v.null()),
  /** There was a text, and it was removed. */
  textRemoved: v.boolean(),
  at: v.number(),
  handled: v.union(doneValidator, v.null()),
});

/** Somebody who has the document, or had it, by the last time they got it. */
const holderFields = {
  assignmentId: v.id("onboardingAssignments"),
  name: v.string(),
  state: stateValidator,
  givenAt: v.number(),
  /** Who closed it. */
  closed: v.union(doneValidator, v.null()),
  signedAt: v.union(v.number(), v.null()),
  /** Why they couldn't sign it now: their account, or, while they have it open, that
   * it was approved with another consent wording. */
  problem: v.union(
    v.literal("accountOff"),
    v.literal("noLongerFits"),
    v.literal("approveAgain"),
    v.null(),
  ),
  /** The signed copy. "no": this account can't open it, and nothing more.
   * "stopped": it isn't there, and nothing tries again by itself. */
  copy: v.union(
    v.literal("no"),
    v.literal("making"),
    v.literal("stopped"),
    v.literal("ready"),
    v.null(),
  ),

  /** For giving again, or for matching an open task to the person just picked. */
  userId: v.optional(v.id("adminUsers")),
  // From here on only for the accounts that run signing.
  email: v.optional(v.string()),
  /** Why it was closed. */
  reason: v.optional(v.string()),
  /** They refused it or said they don't want to sign, now or another time. */
  refused: v.optional(
    v.object({
      said: v.union(v.literal("refused"), v.literal("wontSign")),
      earlier: v.boolean(),
      at: v.number(),
    }),
  ),
  mayClose: v.optional(v.boolean()),
  /** They said no, and only the other one of the two accounts can go on. */
  otherDecides: v.optional(v.literal(true)),

  /** Only for the account that decides about their "no" (`mayDecideAbout`). */
  message: v.optional(messageValidator),
};
const holderValidator = v.object(holderFields);

/** With what the account that asks may do for this person. */
const eachValidator = v.object({
  ...holderFields,
  /** Only true for an account that runs signing and can give it to them again.
   * Other givers use the person list. */
  mayGive: v.boolean(),
  /** Only for the accounts that may ask `openedCopy`, once this person signed. */
  mayReadOpenings: v.optional(v.literal(true)),
});

const documentValidator = v.object({
  taskId: v.id("onboardingTasks"),
  title: v.string(),
  editionLabel: v.string(),
  editionDate: v.number(),
  pages: v.number(),
  audience: v.union(audienceValidator, v.null()),
  act: signAct,
  statement: v.string(),
  published: v.union(doneValidator, v.null()),
  /** For looking at both files, until somebody was given it. */
  sha256: v.union(v.string(), v.null()),
  active: v.boolean(),
  stopped: v.union(doneValidator, v.null()),
  withdrawnAt: v.union(v.number(), v.null()),
  /** Whether this account runs signing. "nobody": no account can now, which only
   * owners and developers are told. */
  runsSigning: v.union(v.literal("yes"), v.literal("no"), v.literal("nobody")),
  /** What this account may do to the document itself. */
  change: v.union(v.literal("stop"), v.literal("bringBack"), v.null()),
  /** Same as `mayGiveAnyone` until somebody gets it. Then the newest holder's
   * `mayGive`, which can be true only for an account that runs signing. */
  mayGive: v.boolean(),
  /** Whether this account may give it now to somebody who never had it. Who that can
   * be is in `paperGiving.people`. */
  mayGiveAnyone: v.boolean(),
  /** Everybody who has it or had it, whoever got it last first. */
  holders: v.array(eachValidator),
  /** The first of them, for a page that shows only one. */
  holder: v.union(holderValidator, v.null()),
  /** Only for the accounts that may ask `openedBy`, once it is signed. */
  mayReadOpenings: v.optional(v.literal(true)),
});

/** A document to sign, or null for any other ID. */
async function paperBy(ctx: QueryCtx, asked: string) {
  const id = ctx.db.normalizeId("onboardingTasks", asked);
  const task = id && (await ctx.db.get(id));
  return task?.kind === "sign" ? task : null;
}

/** Every time anybody was given a document to sign, the newest first. */
const allGiven = (ctx: QueryCtx): Promise<Assignment[]> =>
  ctx.db
    .query("onboardingAssignments")
    .withIndex("by_kind", (q) => q.eq("kind", "sign"))
    .order("desc")
    .collect();

/** The last time each person was given this one, however it ended. */
function lastOfEach(
  given: Assignment[],
  { _id }: Doc<"onboardingTasks">,
): Assignment[] {
  const people = new Set<Id<"adminUsers">>();
  return given.filter(({ taskId, userId }) => {
    if (taskId !== _id || people.has(userId)) return false;
    people.add(userId);
    return true;
  });
}

const wordsOf = (ctx: QueryCtx, versionId: Id<"onboardingVersions">) =>
  ctx.db
    .query("signVersions")
    .withIndex("by_version", (q) => q.eq("versionId", versionId))
    .first();

/** Its edition as it is given now. */
async function editionOf(ctx: QueryCtx, task: Doc<"onboardingTasks">) {
  const versionId = task.currentVersion;
  const version = versionId && (await ctx.db.get(versionId));
  const words = versionId && (await wordsOf(ctx, versionId));
  return version && words ? { version, words } : null;
}

const nameOf = (person: Doc<"adminUsers"> | null): string =>
  person ? shownName(person) : unnamed(null);

const mayReadOpenings = ({ user, role }: Access): boolean =>
  role === "owner" || isSigningDeveloper(user);

async function messageOf(ctx: QueryCtx, assignment: Assignment) {
  const message = await wontSignOf(ctx, assignment);
  if (!message) return {};
  const { _id: messageId, text, at, handledAt, handledBy } = message;
  const textRemoved = message.textRemovedAt !== undefined;
  const handled = handledAt ? await done(ctx, handledBy, handledAt) : null;
  return {
    message: { messageId, text: text ?? null, textRemoved, at, handled },
  };
}

/** What the accounts that run signing are told on top, and nobody else. */
async function forSigning(
  ctx: QueryCtx,
  access: Access,
  assignment: Assignment,
  person: Doc<"adminUsers"> | null,
) {
  if (!(await mayRunSigning(ctx, access.user))) return {};
  const refusal = await refusalOf(ctx, assignment);
  const open = assignment.state === "open";
  const decides = await mayDecideAbout(ctx, access, assignment);
  // Nobody is told why their own document was closed, only by whom and when.
  const own = assignment.userId === access.user._id;
  return {
    ...(person && !own && { userId: person._id }),
    ...(person && { email: person.email }),
    ...(assignment.ended && !own && { reason: assignment.ended.reason }),
    ...(refusal && {
      refused: {
        said: refusal.why.startsWith("refused") ? "refused" : "wontSign",
        earlier: refusal.why.endsWith("Earlier"),
        at: refusal.at,
      },
      ...(!decides && { otherDecides: true as const }),
    }),
    mayClose: open && (await mayClose(ctx, access, assignment)).may,
    ...(decides && (await messageOf(ctx, assignment))),
  };
}

async function copyOf(ctx: QueryCtx, access: Access, assignment: Assignment) {
  if (assignment.state !== "done") return null;
  const own = assignment.userId === access.user._id;
  if (!own && !access.permissions.has(OTHERS_COPIES)) return "no";
  const record = await ownRecord(ctx, assignment.userId, assignment._id);
  if (!record) return "making";
  if (await finishedFile(ctx, record._id)) return "ready";
  const job = await ctx.db
    .query("signCopyJobs")
    .withIndex("by_record", (q) => q.eq("recordId", record._id))
    .unique();
  return job && isCopyStopped(job, Date.now()) ? "stopped" : "making";
}

async function problemOf(
  ctx: QueryCtx,
  { state, versionId }: Assignment,
  person: Doc<"adminUsers"> | null,
) {
  if (!person || statusOf(person) !== "active") return "accountOff";
  if (!canHavePaper(person)) return "noLongerFits";
  if (state !== "open") return null;
  const words = await wordsOf(ctx, versionId);
  return words && (await hasCurrentConsent(words)) ? null : "approveAgain";
}

async function holderOf(
  ctx: QueryCtx,
  access: Access,
  assignment: Assignment,
): Promise<Infer<typeof holderValidator>> {
  const { ended, finishedAt } = assignment;
  const person = await ctx.db.get(assignment.userId);
  return {
    assignmentId: assignment._id,
    name: nameOf(person),
    state: stateOf(assignment),
    givenAt: assignment.assignedAt,
    closed: ended ? await done(ctx, ended.by, ended.at) : null,
    signedAt: finishedAt ?? null,
    problem: await problemOf(ctx, assignment, person),
    copy: await copyOf(ctx, access, assignment),
    ...(await forSigning(ctx, access, assignment, person)),
  };
}

async function eachOf(
  ctx: QueryCtx,
  access: Access,
  task: Doc<"onboardingTasks">,
  assignment: Assignment,
): Promise<Infer<typeof eachValidator>> {
  return {
    ...(await holderOf(ctx, access, assignment)),
    // Let the giver match the open task to the person they just picked.
    ...(assignment.state === "open" &&
      assignment.assignedBy === access.user._id &&
      mayGiveAnyone(access) && { userId: assignment.userId }),
    mayGive:
      (await mayRunSigning(ctx, access.user)) &&
      (await mayGivePaper(ctx, access, task, assignment.userId)),
    ...(assignment.state === "done" &&
      mayReadOpenings(access) && { mayReadOpenings: true as const }),
  };
}

/** Whether this account can stop it or bring it back. `retireTask` refuses a starter
 * task, and `unretireTask` an account that doesn't run signing. */
async function changeOf(
  ctx: QueryCtx,
  { _id, active, replacedBy }: Doc<"onboardingTasks">,
  withdrawn: boolean,
  runs: boolean,
) {
  if (withdrawn || replacedBy) return null;
  if (!active) return runs ? "bringBack" : null;
  return (await isStarter(ctx, _id)) ? null : "stop";
}

async function runsSigning(ctx: QueryCtx, { user, role }: Access) {
  if (await mayRunSigning(ctx, user)) return "yes";
  const told = role === "owner" || role === "developer";
  return told && !(await designatedOwner(ctx)) ? "nobody" : "no";
}

const rowHolder = v.object({ name: v.string(), state: stateValidator });

/** Every published document to sign, the newest first. */
export const list = query({
  args: { token: v.string() },
  returns: v.array(
    v.object({
      taskId: v.id("onboardingTasks"),
      title: v.string(),
      editionLabel: v.string(),
      editionDate: v.number(),
      act: signAct,
      publishedAt: v.number(),
      active: v.boolean(),
      withdrawn: v.boolean(),
      /** Everybody who has it or had it, whoever got it last first. */
      holders: v.array(rowHolder),
      holder: v.union(rowHolder, v.null()),
    }),
  ),
  handler: async (ctx, { token }) => {
    await requireAccess(ctx, token, "onboarding.manage");
    const tasks = await ctx.db.query("onboardingTasks").order("desc").collect();
    const given = await allGiven(ctx);
    const rows = [];
    for (const task of tasks) {
      const edition = task.kind === "sign" && (await editionOf(ctx, task));
      if (!edition) continue;
      const { editionLabel, editionDate, act } = edition.words;
      const holders = await Promise.all(
        lastOfEach(given, task).map(async (assignment) => ({
          name: nameOf(await ctx.db.get(assignment.userId)),
          state: stateOf(assignment),
        })),
      );
      rows.push({
        ...{ taskId: task._id, title: task.title, active: task.active },
        ...{ editionLabel, editionDate, act },
        publishedAt: edition.version.createdAt,
        withdrawn: (await withdrawnAt(ctx, edition.version.file)) !== null,
        holders,
        holder: holders[0] ?? null,
      });
    }
    return rows;
  },
});

const one = { token: v.string(), taskId: v.string() };

/** One published document. Null for one that isn't there and for any other ID. */
export const document = query({
  args: one,
  returns: v.union(documentValidator, v.null()),
  handler: async (
    ctx,
    asked,
  ): Promise<Infer<typeof documentValidator> | null> => {
    const access = await requireAccess(ctx, asked.token, "onboarding.manage");
    const task = await paperBy(ctx, asked.taskId);
    const edition = task && (await editionOf(ctx, task));
    if (!edition) return null;
    const { editionLabel, editionDate, pages, act, statement } = edition.words;
    const { file } = edition.version;
    const withdrawn = await withdrawnAt(ctx, file);
    const everybody = lastOfEach(await allGiven(ctx), task);
    const given = everybody.at(0);
    const runs = await runsSigning(ctx, access);
    return {
      ...{ taskId: task._id, title: task.title },
      ...{ editionLabel, editionDate, pages, act, statement },
      audience: task.audience ?? null,
      published: await publishedOf(ctx, task),
      sha256: !given && "sha256" in file ? file.sha256 : null,
      active: task.active,
      stopped: await stoppedOf(ctx, task),
      withdrawnAt: withdrawn,
      runsSigning: runs,
      change: await changeOf(ctx, task, withdrawn !== null, runs === "yes"),
      mayGive:
        (!given || runs === "yes") &&
        (await mayGivePaper(ctx, access, task, given?.userId)),
      mayGiveAnyone: await mayGivePaper(ctx, access, task),
      holders: await Promise.all(
        everybody.map((each) => eachOf(ctx, access, task, each)),
      ),
      holder: given ? await holderOf(ctx, access, given) : null,
      ...(given?.state === "done" &&
        mayReadOpenings(access) && { mayReadOpenings: true as const }),
    };
  },
});

const openings = v.object({
  rows: v.array(v.object({ by: v.string(), at: v.number() })),
  more: v.boolean(),
});

/** Who opened the signed copy, apart from the person who signed it: only for owners
 * and the second account that runs signing. Everybody else gets the same refusal,
 * whatever they ask for. */
async function requireReadsOpenings(ctx: QueryCtx, token: string) {
  const access = await requireAccess(ctx, token, "onboarding.manage");
  if (!mayReadOpenings(access)) {
    throw new ConvexError("You do not have access to that.");
  }
}

async function openingsOf(
  ctx: QueryCtx,
  given: Assignment | null | undefined,
): Promise<Infer<typeof openings>> {
  const record = given && (await ownRecord(ctx, given.userId, given._id));
  if (!record) return { rows: [], more: false };
  const { rows, more } = await copyOpenings(ctx, OPENINGS, record);
  return { rows: rows.map(({ by, at }) => ({ by, at })), more };
}

/** Who opened what one person signed. Nobody for an ID of anything else. */
export const openedCopy = query({
  args: { token: v.string(), assignmentId: v.string() },
  returns: openings,
  handler: async (ctx, { token, assignmentId }) => {
    await requireReadsOpenings(ctx, token);
    const id = ctx.db.normalizeId("onboardingAssignments", assignmentId);
    const given = id && (await ctx.db.get(id));
    return openingsOf(ctx, given?.kind === "sign" ? given : null);
  },
});

/** The same for whoever got the document last. */
export const openedBy = query({
  args: one,
  returns: openings,
  handler: async (ctx, { token, taskId }) => {
    await requireReadsOpenings(ctx, token);
    const task = await paperBy(ctx, taskId);
    return openingsOf(ctx, task && lastOfEach(await allGiven(ctx), task).at(0));
  },
});

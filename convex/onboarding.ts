import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { type MutationCtx, mutation, query } from "./_generated/server";
import {
  mayRunSigning,
  requireAccess,
  requireSessionEvenLocked,
} from "./lib/access";
import { writeAudit } from "./lib/audit";
import {
  audienceValidator,
  newestReplacement,
  taskKindValidator,
} from "./lib/onboarding";
import {
  assignTasks,
  notReadyValidator,
  ownTasks,
  ownTaskValidator,
  personTasks,
  personTaskValidator,
  startVideo,
  videoToGiveValidator,
} from "./lib/onboardingAssign";
import {
  isInUse,
  isVideoGone,
  requireNotFromResource,
  requireNotStarter,
  requireTask,
  requireTitle,
  saveActive,
} from "./lib/onboardingCatalog";
import { closeAssignment } from "./lib/onboardingClose";
import { lengthOf, videoStateOf } from "./lib/onboardingFiles";
import { readUsualLists, usualListValidator } from "./lib/onboardingUsualLists";
import { isWithdrawn } from "./lib/paperJobs";
import { mayGiveVideos } from "./lib/resourceAccess";
import { openShiftOf } from "./timeClock";

/**
 * Required onboarding: the list of tasks and what a manager may do to it, reading
 * the usual lists (lib/onboardingUsualLists.ts), giving tasks to a person, closing
 * one of theirs, starting a video, and the lists of one person's tasks. Nothing
 * here takes or returns where a file is kept, its size or its fingerprint. Tasks
 * and versions are made in lib/onboardingCatalog.ts: a video's when it is saved in
 * Resources (resourceTasks.ts makes the ones for videos from before that), and no
 * public function makes one for a document yet.
 */

/** Every task, retired and replaced ones too. It can name a video whose resource
 * the caller can't see, but gives no way to open it. `null` is never an answer
 * filled in for them: it means there is none, or it isn't known. */
export const tasks = query({
  args: { token: v.string() },
  returns: v.array(
    v.object({
      taskId: v.id("onboardingTasks"),
      kind: taskKindValidator,
      /** The task's own, not its version's: a rename changes no version. */
      title: v.string(),
      active: v.boolean(),
      /** `null` for a video, and for a document that doesn't say. */
      audience: v.union(audienceValidator, v.null()),
      /** How long a browser said a video is, not the length that counts. */
      seconds: v.union(v.number(), v.null()),
      /** What the server knows about the files of a video's newest version. Left
       * out for a document. */
      video: v.optional(
        v.object({
          state: v.union(
            v.literal("ready"),
            v.literal("checking"),
            v.literal("notChecked"),
            v.literal("failed"),
          ),
          /** The length the server read, and the one that counts. `null` while
           * it has none. */
          lengthMs: v.union(v.number(), v.null()),
          /** Only there when it was deleted in Resources, so it can't be
           * brought back. */
          deleted: v.optional(v.literal(true)),
        }),
      ),
      /** The label on a document, such as "1.0". Never our own version number.
       * Always `null` until signing gives it. */
      edition: v.union(v.string(), v.null()),
      /** The newest document in its place. */
      replacement: v.union(
        v.object({
          taskId: v.id("onboardingTasks"),
          title: v.string(),
          active: v.boolean(),
        }),
        v.null(),
      ),
      /** Whether it is the no-coverage notice. Always `null` until signing says
       * so, which doesn't mean no. */
      notice: v.union(v.boolean(), v.null()),
    }),
  ),
  handler: async (ctx, { token }) => {
    await requireAccess(ctx, token, "onboarding.manage");
    const rows = await ctx.db.query("onboardingTasks").collect();
    rows.sort((a, b) => a.title.localeCompare(b.title, "en-US"));
    return Promise.all(
      rows.map(async (task) => {
        const version =
          task.kind === "video" && task.currentVersion
            ? await ctx.db.get(task.currentVersion)
            : null;
        const newest = await newestReplacement(ctx, task);
        const active = await isInUse(ctx, task);
        const deleted = !active && (await isVideoGone(ctx, task));
        return {
          taskId: task._id,
          kind: task.kind,
          title: task.title,
          active,
          audience: task.audience ?? null,
          seconds: version?.seconds ?? null,
          ...(version && {
            video: {
              state: await videoStateOf(ctx, version),
              lengthMs: await lengthOf(ctx, version),
              ...(deleted && { deleted }),
            },
          }),
          edition: null,
          replacement: newest && {
            taskId: newest._id,
            title: newest.title,
            active: newest.active,
          },
          notice: null,
        };
      }),
    );
  },
});

/** The usual lists the caller may change, and never a word about the others. */
export const usualLists = query({
  args: { token: v.string() },
  returns: v.array(usualListValidator),
  handler: async (ctx, { token }) =>
    readUsualLists(ctx, await requireAccess(ctx, token, "onboarding.manage")),
});

/** Only the name on the managers' list: versions and assignments stay as they
 * are. A document is signed under its title, so that one changes only with a
 * new version. A video in Resources is renamed there. */
export const renameTask = mutation({
  args: {
    token: v.string(),
    taskId: v.id("onboardingTasks"),
    title: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { token, taskId, title }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const task = await requireTask(ctx, taskId);
    if (task.kind !== "video") {
      throw new ConvexError(
        "A document's title changes only when a new version is published.",
      );
    }
    requireNotFromResource(task);
    const after = requireTitle(title);
    if (after === task.title) return null;
    await ctx.db.patch(taskId, { title: after, updatedAt: Date.now() });
    await writeAudit(ctx, {
      actorId: access.user._id,
      action: "onboarding.task.updated",
      recordId: taskId,
      before: { title: task.title },
      after: { title: after },
    });
    return null;
  },
});

async function setActive(
  ctx: MutationCtx,
  token: string,
  taskId: Id<"onboardingTasks">,
  active: boolean,
): Promise<null> {
  const access = await requireAccess(ctx, token, "onboarding.manage");
  const task = await requireTask(ctx, taskId);
  if ((await isInUse(ctx, task)) === active) return null;
  if (active && (await isVideoGone(ctx, task))) {
    throw new ConvexError(
      `${task.title} can't be brought back. Its video was deleted in Resources.`,
    );
  }
  if (active && task.replacedBy) {
    const { title } = await requireTask(ctx, task.replacedBy);
    throw new ConvexError(`${task.title} was replaced by ${title}.`);
  }
  const version =
    active && task.currentVersion && (await ctx.db.get(task.currentVersion));
  if (version && (await isWithdrawn(ctx, version.file))) {
    throw new ConvexError(
      `${task.title} was withdrawn, so it can't be brought back.`,
    );
  }
  if (
    active &&
    task.kind === "sign" &&
    !(await mayRunSigning(ctx, access.user))
  ) {
    throw new ConvexError(
      "Only an account that runs signing can bring this document back.",
    );
  }
  // The same words when the video is hidden from them.
  if (active && task.kind === "video" && !mayGiveVideos(access)) {
    throw new ConvexError(
      "Only somebody who manages Resources can bring this video back.",
    );
  }
  if (!active && task.kind === "taxform") {
    throw new ConvexError("The W-9 can't be removed.");
  }
  if (!active) await requireNotStarter(ctx, taskId);
  await saveActive(ctx, access.user._id, taskId, active);
  return null;
}

/** Whoever has the task open still has to do it. Never the W-9 or a starter
 * task. */
export const retireTask = mutation({
  args: { token: v.string(), taskId: v.id("onboardingTasks") },
  returns: v.null(),
  handler: (ctx, { token, taskId }) => setActive(ctx, token, taskId, false),
});

/** Brings a retired task back. Without this, the next edition of a retired
 * document would need a new task, and an earlier refusal would be lost. One
 * that was replaced or withdrawn, or whose video was deleted in Resources,
 * stays retired. A document to sign is brought back only by an account that runs
 * signing, and a video only by who may give videos: either can be on a usual
 * list, which gives it out again. */
export const unretireTask = mutation({
  args: { token: v.string(), taskId: v.id("onboardingTasks") },
  returns: v.null(),
  handler: (ctx, { token, taskId }) => setActive(ctx, token, taskId, true),
});

/** The caller's own tasks, ended ones too, in the order they were given. Needs
 * no permission, and is for the caller only, so it works while locked. */
export const mine = query({
  args: { token: v.string() },
  returns: v.object({
    /** On a break too. */
    clockedIn: v.boolean(),
    tasks: v.array(ownTaskValidator),
  }),
  handler: async (ctx, { token }) => {
    const { user } = await requireSessionEvenLocked(ctx, token);
    return {
      clockedIn: (await openShiftOf(ctx, user._id)) !== null,
      tasks: await ownTasks(ctx, user),
    };
  },
});

/** Starts the caller's own open task of a video in Resources, and gives the
 * version they do from then on: a later one doesn't change it. The first start
 * is refused until the server has read the files of the newest version. Works
 * while locked. Playing the video is `onboardingVideos.start`. */
export const start = mutation({
  args: { token: v.string(), assignmentId: v.id("onboardingAssignments") },
  returns: v.object({ versionId: v.id("onboardingVersions") }),
  handler: async (ctx, { token, assignmentId }) => ({
    versionId: await startVideo(ctx, token, assignmentId),
  }),
});

/** The tasks of one person, ended ones too, in the order they were given, for
 * whoever may see their tasks. The two accounts that run signing get the documents
 * to sign of everybody else too. */
export const forPerson = query({
  args: { token: v.string(), userId: v.id("adminUsers") },
  returns: v.object({
    /** False once deactivated, and for somebody of whom the caller sees only the
     * documents to sign. The list can still be read. */
    canGive: v.boolean(),
    tasks: v.array(personTaskValidator),
  }),
  handler: async (ctx, { token, userId }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    return await personTasks(ctx, access, userId);
  },
});

/** Gives a person 1 to 50 tasks, all of them or none: `taskIds`, and the videos
 * in `resources`, which can be optional. `given` doesn't count the ones they
 * already had open. The other two are there only when there are any:
 * `madeRequired` counts the open optional videos that are required now, and with
 * `notReady`, the videos that can't be required yet, nothing was given. */
export const assign = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    taskIds: v.array(v.id("onboardingTasks")),
    resources: v.optional(v.array(videoToGiveValidator)),
  },
  returns: v.object({
    given: v.number(),
    madeRequired: v.optional(v.number()),
    notReady: v.optional(v.array(notReadyValidator)),
  }),
  handler: async (ctx, { token, userId, taskIds, resources }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const { given, madeRequired, notReady } = await assignTasks(
      ctx,
      access,
      userId,
      taskIds,
      { resources },
    );
    return {
      given: given.length,
      ...(madeRequired.length > 0 && { madeRequired: madeRequired.length }),
      ...(notReady.length > 0 && { notReady }),
    };
  },
});

/** Takes a task of any kind off somebody's list, for good: of somebody below the
 * caller, and a document to sign by the rule in `mayClose`. That person sees who
 * closed it and when, never the reason. */
export const closeTask = mutation({
  args: {
    token: v.string(),
    assignmentId: v.id("onboardingAssignments"),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { token, assignmentId, reason }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    await closeAssignment(ctx, access, assignmentId, reason);
    return null;
  },
});

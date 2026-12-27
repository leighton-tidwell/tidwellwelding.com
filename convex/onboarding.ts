import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { type MutationCtx, mutation, query } from "./_generated/server";
import { requireAccess, requireSessionEvenLocked } from "./lib/access";
import { writeAudit } from "./lib/audit";
import {
  audienceValidator,
  newestReplacement,
  taskKindValidator,
} from "./lib/onboarding";
import {
  assignTasks,
  isStarted,
  ownTasks,
  ownTaskValidator,
  startVideo,
} from "./lib/onboardingAssign";
import {
  requireNotFromResource,
  requireTask,
  requireTitle,
} from "./lib/onboardingCatalog";
import { savedFileOf } from "./lib/onboardingFiles";
import { RESOURCE_FILES } from "./lib/resources";
import { openShiftOf } from "./timeClock";

/**
 * Required onboarding: the list of tasks and what a manager may do to it, giving
 * tasks to a person, the caller's own tasks, and starting a video of them.
 * Nothing here takes where a file is kept, its size or its fingerprint, and only
 * `fileFor` returns any of it. Tasks and versions are made in
 * lib/onboardingCatalog.ts: a video's when it is saved in Resources, and no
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
        return {
          taskId: task._id,
          kind: task.kind,
          title: task.title,
          active: task.active,
          audience: task.audience ?? null,
          seconds: version?.seconds ?? null,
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
  if (task.active === active) return null;
  if (active && task.replacedBy) {
    const { title } = await requireTask(ctx, task.replacedBy);
    throw new ConvexError(`${task.title} was replaced by ${title}.`);
  }
  await ctx.db.patch(taskId, { active, updatedAt: Date.now() });
  await writeAudit(ctx, {
    actorId: access.user._id,
    action: "onboarding.task.updated",
    recordId: taskId,
    before: { active: task.active },
    after: { active },
  });
  return null;
}

/** Whoever has the task open still has to do it. */
export const retireTask = mutation({
  args: { token: v.string(), taskId: v.id("onboardingTasks") },
  returns: v.null(),
  handler: (ctx, { token, taskId }) => setActive(ctx, token, taskId, false),
});

/** Brings a retired task back. Without this, the next edition of a retired
 * document would need a new task, and an earlier refusal would be lost. One
 * that was replaced stays retired. */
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

/** The parts of a video, as the addresses of files name them. */
const VIDEO_PARTS = [
  { part: "file", type: RESOURCE_FILES.video.type },
  { part: "captions", type: RESOURCE_FILES.captions.type },
  { part: "cover", type: RESOURCE_FILES.cover.type },
] as const;

const storedFile = { key: v.string(), type: v.string(), name: v.string() };

/** A file of the caller's own video task from Resources, once they have started
 * it: the one in their version, whatever the resource has now. For the site's
 * server (src/app/admin/resources/task), which asks on every request.
 *
 * `null` means no access, or no such part, and never says which. With `etag`
 * and `size` null the file isn't read and ready, so it can't be opened. */
export const fileFor = query({
  // Any text, so that a wrong address gets `null` too.
  args: { token: v.string(), id: v.string(), part: v.string() },
  returns: v.union(
    v.object({ ...storedFile, etag: v.string(), size: v.number() }),
    v.object({ ...storedFile, etag: v.null(), size: v.null() }),
    v.null(),
  ),
  handler: async (ctx, { token, id, part }) => {
    const access = await requireSessionEvenLocked(ctx, token).catch(() => null);
    const assignmentId = ctx.db.normalizeId("onboardingAssignments", id);
    const assignment = assignmentId && (await ctx.db.get(assignmentId));
    if (!access || assignment?.userId !== access.user._id) return null;
    if (assignment.state !== "open" && assignment.state !== "done") return null;
    const task = await ctx.db.get(assignment.taskId);
    if (task?.kind !== "video" || !task.resourceId) return null;
    if (!(await isStarted(ctx, assignment))) return null;
    const version = await ctx.db.get(assignment.versionId);
    const asked = VIDEO_PARTS.find((known) => known.part === part);
    const file = asked && version?.[asked.part];
    if (!file) return null;
    return {
      key: file.key,
      type: asked.type,
      name: version.title,
      ...(await savedFileOf(ctx, file.key)),
    };
  },
});

/** Gives a person 1 to 50 tasks, all of them or none. `given` doesn't count the
 * ones they already had open. */
export const assign = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    taskIds: v.array(v.id("onboardingTasks")),
  },
  returns: v.object({ given: v.number() }),
  handler: async (ctx, { token, userId, taskIds }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    return { given: await assignTasks(ctx, access, userId, taskIds) };
  },
});

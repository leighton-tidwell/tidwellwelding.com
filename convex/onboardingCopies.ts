import { ConvexError, type Infer, v } from "convex/values";
import { mutation, type QueryCtx } from "./_generated/server";
import { requireAccess } from "./lib/access";
import { copiedFile } from "./lib/onboarding";
import {
  addVersion,
  makeTask,
  requireTask,
  type TaskFiles,
} from "./lib/onboardingCatalog";
import { RESOURCE_FILES } from "./lib/resources";

/**
 * Making a video task from a resource's video. A version never uses the
 * resource's own file, which can be replaced or deleted, so the site's server
 * copies it in between: `start`, then the copying, then `finish`.
 */

/** What the site's server found while copying one file. Its key is not here:
 * that is never taken from the caller. */
const report = v.object({ sha256: v.string(), bytes: v.number() });

/** Both, before anything is read, so nobody else learns what exists. */
async function requireMayCopy(ctx: QueryCtx, token: string) {
  await requireAccess(ctx, token, "resources.manage");
  return await requireAccess(ctx, token, "onboarding.manage");
}

const newCopy = (from: string) => ({ from, to: crypto.randomUUID() });

/** Picks a new key for each file of a video. The site's server needs the keys to
 * copy the files; it asks as the manager, so they go to whoever started the copy
 * and to nobody else. A copy that fails is started again, with new keys. */
export const start = mutation({
  args: { token: v.string(), resourceId: v.id("resources") },
  returns: v.object({
    copyId: v.id("onboardingCopies"),
    file: copiedFile,
    captions: v.optional(copiedFile),
    cover: v.optional(copiedFile),
  }),
  handler: async (ctx, { token, resourceId }) => {
    const access = await requireMayCopy(ctx, token);
    const resource = await ctx.db.get(resourceId);
    if (resource?.kind !== "video" || !resource.file) {
      throw new ConvexError("Choose a video that is still in Resources.");
    }
    const { captions, cover, seconds } = resource;
    const files = {
      file: newCopy(resource.file),
      ...(captions && { captions: newCopy(captions) }),
      ...(cover && { cover: newCopy(cover) }),
    };
    const copyId = await ctx.db.insert("onboardingCopies", {
      resourceId,
      askedBy: access.user._id,
      askedAt: Date.now(),
      ...files,
      seconds,
    });
    return { copyId, ...files };
  },
});

/** One file as a version pins it: our key, and what the server found. */
function pinned(
  what: "video" | "captions" | "cover",
  { to: key }: Infer<typeof copiedFile>,
  { sha256, bytes }: Infer<typeof report>,
): TaskFiles["file"] {
  if (bytes > RESOURCE_FILES[what].max) {
    throw new Error(`Too big for a copy of the ${what}`);
  }
  return { key, sha256, bytes };
}

/**
 * Makes a new video task from a finished copy, or the next version of the task
 * the same resource's video is already in. All or nothing, and once for each
 * copy.
 *
 * The size and fingerprint are the caller's word. The site's server sends them
 * with the manager's own session, so a manager could make them up, or finish a
 * copy that never arrived: nothing here can look. They are for finding a damaged
 * file, not proof of what somebody watched.
 */
export const finish = mutation({
  args: {
    token: v.string(),
    copyId: v.id("onboardingCopies"),
    resourceId: v.id("resources"),
    file: report,
    captions: v.optional(report),
    cover: v.optional(report),
    /** A new task with this title, or the next version of this one. */
    target: v.union(
      v.object({ title: v.string() }),
      v.object({ taskId: v.id("onboardingTasks") }),
    ),
  },
  returns: v.id("onboardingTasks"),
  handler: async (ctx, { token, copyId, resourceId, target, ...found }) => {
    const access = await requireMayCopy(ctx, token);
    const copy = await ctx.db.get(copyId);
    // One answer for all three, so nobody learns of somebody else's copy.
    if (
      copy?.askedBy !== access.user._id ||
      copy.resourceId !== resourceId ||
      copy.versionId
    ) {
      throw new ConvexError("That copy can't be used. Start again.");
    }
    const { captions, cover } = copy;
    if (!captions !== !found.captions || !cover !== !found.cover) {
      throw new Error("Report the files that were asked for, and no others");
    }
    const files: TaskFiles = {
      bucket: "resources",
      file: pinned("video", copy.file, found.file),
      captions:
        captions &&
        found.captions &&
        pinned("captions", captions, found.captions),
      cover: cover && found.cover && pinned("cover", cover, found.cover),
      seconds: copy.seconds,
      resourceId,
    };

    if ("title" in target) {
      const taskId = await makeTask(ctx, access, {
        kind: "video",
        title: target.title,
        audience: undefined,
        files,
      });
      const { currentVersion } = await requireTask(ctx, taskId);
      await ctx.db.patch(copyId, { versionId: currentVersion });
      return taskId;
    }

    const { taskId } = target;
    const task = await requireTask(ctx, taskId);
    const current =
      task.currentVersion && (await ctx.db.get(task.currentVersion));
    if (
      task.kind !== "video" ||
      !current ||
      current.resourceId !== resourceId
    ) {
      throw new ConvexError("That task was not made from this video.");
    }
    // This copy can be of an older file than the version made since. A video
    // replaced in Resources with no newer version is fine: it can be updated.
    if (current.createdAt >= copy.askedAt) {
      throw new ConvexError(
        "Somebody else has just updated this video. Start again.",
      );
    }
    const versionId = await addVersion(ctx, access, taskId, {
      title: task.title,
      files,
    });
    await ctx.db.patch(copyId, { versionId });
    return taskId;
  },
});

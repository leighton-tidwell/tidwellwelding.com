import { v } from "convex/values";
import { requireSessionEvenLocked } from "./lib/access";
import { isStarted } from "./lib/onboardingAssign";
import { savedFileOf } from "./lib/onboardingFiles";
import { RESOURCE_FILES } from "./lib/resources";
import { mutation } from "./lib/server";

/** The only public function in the onboarding*.ts files that says where a file is
 * kept. */

/** The parts of a video, as the addresses of files name them. */
const VIDEO_PARTS = [
  { part: "file", type: RESOURCE_FILES.video.type },
  { part: "captions", type: RESOURCE_FILES.captions.type },
  { part: "cover", type: RESOURCE_FILES.cover.type },
] as const;

const storedFile = { key: v.string(), type: v.string(), name: v.string() };

/** A file of the caller's own video task from Resources, once they have started
 * it: the one in their version, whatever the resource has now. For the site's
 * server (src/app/admin/resources/task), which asks on every request. It changes
 * nothing, and has to stay a mutation, as `resources.openFile` does.
 *
 * `null` means no access, or no such part, and never says which. With `etag`
 * and `size` null the file isn't read and ready, so it can't be opened. */
export const openFile = mutation({
  // Any text, so that a wrong address gets `null` too.
  args: { token: v.string(), id: v.string(), part: v.string() },
  returns: v.union(
    v.object({ ...storedFile, etag: v.string(), size: v.number() }),
    v.object({ ...storedFile, etag: v.null(), size: v.null() }),
    v.null(),
  ),
  handler: async (ctx, { token, id, part }) => {
    const access = await requireSessionEvenLocked(ctx, token).catch(() => null);
    if (!access) return null;
    const assignmentId = ctx.db.normalizeId("onboardingAssignments", id);
    const assignment = assignmentId && (await ctx.db.get(assignmentId));
    if (assignment?.userId !== access.user._id) return null;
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

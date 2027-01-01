import { type Infer, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { writeAudit } from "./lib/audit";
import {
  designatedOwner,
  isName,
  isWithdrawn,
  papersHere,
} from "./lib/paperJobs";
import { internalMutation, type MutationCtx } from "./lib/server";
import { isSha256, type signWithdrawReason } from "./lib/signPapers";

type Reason = Infer<typeof signWithdrawReason>;
type Version = Doc<"onboardingVersions">;

const versionsWith = (ctx: MutationCtx, sha256: string) =>
  ctx.db
    .query("onboardingVersions")
    .withIndex("by_sha256", (q) => q.eq("file.sha256", sha256));

/** Why this file can't be withdrawn with this version, if there is a reason. A
 * version is only left out for a paper that was never published. */
async function whyNotThisFile(
  ctx: MutationCtx,
  sha256: string,
  isVersionSent: boolean,
  version: Version | null,
): Promise<Reason | undefined> {
  if (isVersionSent) {
    const task = version && (await ctx.db.get(version.taskId));
    if (!version || task?.kind !== "sign") return "bad version";
    const isSame = "sha256" in version.file && version.file.sha256 === sha256;
    return isSame ? undefined : "other file";
  }
  if (await versionsWith(ctx, sha256).first()) return "version needed";
  // Its place on the list is enough: a draft can be missing after a restore.
  if (papersHere()?.some(({ cleaned }) => cleaned === sha256)) return;
  const draft = await ctx.db
    .query("signDrafts")
    .withIndex("by_sha256", (q) => q.eq("sha256", sha256))
    .first();
  if (!draft) return "not known";
}

/** The open tasks and the saved signatures with this file, over all versions. */
async function countsOf(ctx: MutationCtx, sha256: string) {
  let openTasks = 0;
  for await (const { _id } of versionsWith(ctx, sha256)) {
    const open = await ctx.db
      .query("onboardingAssignments")
      .withIndex("by_version_state", (q) =>
        q.eq("versionId", _id).eq("state", "open"),
      )
      .collect();
    openTasks += open.length;
  }
  const signed = await ctx.db
    .query("signRecords")
    .withIndex("by_sha256", (q) => q.eq("sha256", sha256))
    .collect();
  return { openTasks, signatures: signed.length };
}

type Sent = {
  sha256: string;
  isNamed: boolean;
  isVersionSent: boolean;
  version: Version | null;
};

/** Checks everything, then blocks the file. A second time changes nothing. */
async function withdraw(
  ctx: MutationCtx,
  { sha256, isNamed, isVersionSent, version }: Sent,
): Promise<Reason> {
  if (!papersHere()) return "unknown site";
  if (!isNamed) return "bad name";
  if (!isSha256(sha256)) return "bad SHA-256";
  const problem = await whyNotThisFile(ctx, sha256, isVersionSent, version);
  if (problem) return problem;
  if (await isWithdrawn(ctx, { sha256 })) return "already withdrawn";

  const what = { sha256, ...(version && { versionId: version._id }) };
  // Only noted: a paper can be withdrawn without a designated owner too.
  const ownerId = await designatedOwner(ctx);
  await ctx.db.insert("signWithdrawals", {
    ...what,
    ...(ownerId && { ownerId }),
    at: Date.now(),
  });
  await writeAudit(ctx, { action: "paper.withdrawn", after: what });
  return "withdrawn";
}

/**
 * Withdraws one paper for good, from the command line only: its file can't be
 * loaded, given, opened to sign or signed any more, in any version. What was
 * signed before stays, and its lasting copy is still made. A refusal is an
 * answer, not an error, so that its record is saved. The reason is in
 * `signWithdrawTries`.
 */
export const withdrawPaper = internalMutation({
  args: {
    /** Of the cleaned file. */
    sha256: v.string(),
    /** The ID of a version with that file. Left out only for a paper that was
     * never published. */
    version: v.optional(v.string()),
    /** Who is at the command line, as typed. */
    typedName: v.string(),
  },
  returns: v.union(
    v.object({
      result: v.literal("accepted"),
      openTasks: v.number(),
      signatures: v.number(),
    }),
    v.object({ result: v.literal("refused") }),
  ),
  handler: async (ctx, { sha256, version: sentId, typedName }) => {
    const isNamed = isName(typedName);
    const isVersionSent = sentId !== undefined;
    const id = ctx.db.normalizeId("onboardingVersions", sentId ?? "");
    const version = id && (await ctx.db.get(id));
    const reason = await withdraw(ctx, {
      sha256,
      isNamed,
      isVersionSent,
      version,
    });
    const isAccepted = reason === "withdrawn" || reason === "already withdrawn";
    const answer = isAccepted
      ? { result: "accepted" as const, ...(await countsOf(ctx, sha256)) }
      : { result: "refused" as const };
    await ctx.db.insert("signWithdrawTries", {
      at: Date.now(),
      by: "command line",
      ...(isNamed && { typedName }),
      ...(isSha256(sha256) && { sha256 }),
      ...(version && { versionId: version._id }),
      ...answer,
      reason,
    });
    return answer;
  },
});

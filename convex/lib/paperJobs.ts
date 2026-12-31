import { whyNotPrintable } from "../../src/lib/signed-pdf/signature-page";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { MAX_NAME } from "../people";
import { isAdminOwnerId, roleOf, statusOf } from "./access";
import { HIDDEN } from "./onboarding";
import {
  areSoundLists,
  LIVE_URL,
  REAL_PAPERS,
  type SignPaper,
  TEST_PAPERS,
} from "./signPapers";

/**
 * What the two command-line jobs with papers share: the one that loads a paper
 * and the one that withdraws it. Showing a loaded paper uses part of it too.
 */

type Ctx = Pick<QueryCtx, "db">;

const LOCAL_URL = /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/;

/** The papers for the site this runs on. Convex sets the address itself. */
export function papersHere(): readonly SignPaper[] | undefined {
  const url = process.env.CONVEX_CLOUD_URL ?? "";
  if (url === LIVE_URL) return REAL_PAPERS;
  if (LOCAL_URL.test(url)) return TEST_PAPERS;
}

/** The paper with this file on the list for the site this runs on, if both lists
 * can be used. */
export function listedPaper(sha256: string): SignPaper | undefined {
  if (!areSoundLists(REAL_PAPERS, TEST_PAPERS)) return;
  return papersHere()?.find(({ cleaned }) => cleaned === sha256);
}

/** One line that can be read back, with single plain spaces and only between
 * words. The length comes first: the other checks take long on a long text. */
export const isName = (typed: string) =>
  typed.length <= MAX_NAME &&
  !HIDDEN.test(typed) &&
  !/^\s|\s$|\s{2}|[^\S ]/.test(typed) &&
  !whyNotPrintable(typed);

/** The account in `ADMIN_OWNER_ID`, if it is an owner's and active. */
export async function designatedOwner(
  ctx: Ctx,
): Promise<Id<"adminUsers"> | undefined> {
  const id = ctx.db.normalizeId("adminUsers", process.env.ADMIN_OWNER_ID ?? "");
  const user = id && (await ctx.db.get(id));
  if (!user || !isAdminOwnerId(user._id)) return;
  if (roleOf(user) === "owner" && statusOf(user) === "active") return user._id;
}

/** Whether a document, in use or not, has this file. */
export async function isPublished(ctx: Ctx, sha256: string): Promise<boolean> {
  const version = await ctx.db
    .query("onboardingVersions")
    .withIndex("by_sha256", (q) => q.eq("file.sha256", sha256))
    .first();
  return version !== null;
}

type AnyFile = Doc<"onboardingVersions">["file"] | { sha256: string };

/** When a file was withdrawn, or null, by its SHA-256: a loaded paper's, or the
 * one a version pins. A version's file without one can't have been. */
export async function withdrawnAt(
  ctx: Ctx,
  file: AnyFile,
): Promise<number | null> {
  if (!("sha256" in file)) return null;
  const row = await ctx.db
    .query("signWithdrawals")
    .withIndex("by_sha256", (q) => q.eq("sha256", file.sha256))
    .first();
  return row?.at ?? null;
}

export async function isWithdrawn(ctx: Ctx, file: AnyFile): Promise<boolean> {
  return (await withdrawnAt(ctx, file)) !== null;
}

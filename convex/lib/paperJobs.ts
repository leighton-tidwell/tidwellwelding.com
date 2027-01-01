import { whyNotPrintable } from "../../src/lib/signed-pdf/signature-page";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isAdminOwnerId, roleOf, statusOf } from "./access";
import { MAX_NAME } from "./names";
import { HIDDEN } from "./onboarding";
import { LIVE_URL, type SignPaper, TEST_PAPERS } from "./signPapers";

/**
 * What uploading, showing, publishing and withdrawing a paper share, and the job
 * that loads a test paper.
 */

type Ctx = Pick<QueryCtx, "db">;

const LOCAL_URL = /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/;

// Convex sets the address itself.
const siteHere = () => process.env.CONVEX_CLOUD_URL ?? "";
const isLocal = () => LOCAL_URL.test(siteHere());

/** Whether this runs on the live site or a local backend. Nowhere else is a paper
 * taken, shown, published or withdrawn. */
export const isKnownSite = () => siteHere() === LIVE_URL || isLocal();

/** The papers that may be loaded here: the test papers, on a local backend only. */
export function testPapersHere(): readonly SignPaper[] | undefined {
  if (isLocal()) return TEST_PAPERS;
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

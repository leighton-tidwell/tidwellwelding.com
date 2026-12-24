import { type Infer, v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { Access } from "./access";
import { isArchived } from "./archive";
import { type Root, rootLabel } from "./archiveAll";
import { shownName } from "./names";
import type { ArchiveKind } from "./permissions";
import { type Reason, reasonValidator } from "./reason";

/** What an auditLog row says of a record that was archived or restored, for
 * whoever may read that record. */

type Ctx = Pick<QueryCtx, "db">;

/** The customer or job a record went with (archive.setAll), with no label for
 * one the caller may not open. */
export async function wentWith(
  ctx: Ctx,
  access: Access,
  row: Doc<"auditLog">,
): Promise<{ kind: Root["kind"]; label: string | null } | null> {
  const root: Root | undefined = row.after?.with;
  if (!root) return null;
  return { kind: root.kind, label: await rootLabel(ctx, access, root) };
}

/** The reason on a row. What was typed is about the customer or job it went
 * with, so it is left out for a caller who may not open that. What was picked
 * says nothing about it. */
export function reasonShown(
  { reason }: Doc<"auditLog">,
  went: { label: string | null } | null,
): Reason | null {
  if (!reason) return null;
  if (went?.label !== null) return reason;
  return typeof reason === "string" ? null : { kind: reason.kind };
}

/** What a list says about a record that is put away. */
export const putAwayValidator = v.object({
  /** Null for a customer from before it was written down. */
  at: v.union(v.number(), v.null()),
  /** Null when nobody knows, or the account is gone. */
  by: v.union(v.string(), v.null()),
  /** Null for one from before a reason was asked for. */
  reason: v.union(reasonValidator, v.null()),
});
export type PutAway = Infer<typeof putAwayValidator>;

/** When a record was archived, by whom and why: the newest such row of its
 * History (convex/history.ts). Undefined for a live one. */
export async function putAway(
  ctx: Ctx,
  access: Access,
  kind: ArchiveKind,
  record: { _id: string; archivedAt?: number; status?: string },
): Promise<PutAway | undefined> {
  if (!isArchived(record) && record.status !== "archived") return undefined;
  const row = await ctx.db
    .query("auditLog")
    .withIndex("by_record", (q) => q.eq("recordId", record._id))
    .order("desc")
    .filter((q) => q.eq(q.field("action"), `${kind}.archive`))
    .first();
  const by = row?.actorId && (await ctx.db.get(row.actorId));
  return {
    at: row?.at ?? record.archivedAt ?? null,
    by: by ? shownName(by) : null,
    reason: row && reasonShown(row, await wentWith(ctx, access, row)),
  };
}

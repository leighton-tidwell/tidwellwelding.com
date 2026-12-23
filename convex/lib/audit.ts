import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { ArchivableId } from "./archive";

/**
 * One row in auditLog. Every change to a person, role, override, supervisor,
 * link or password writes one, and so does archiving or restoring a record,
 * changing an invoice's status, and adding, changing or deleting a resource
 * (docs/admin-rbac-jobs.md). actorId is left out
 * for changes made by a migration or the CLI, where nobody is signed in.
 */
export async function writeAudit(
  ctx: MutationCtx,
  entry: {
    actorId?: Id<"adminUsers">;
    action: string;
    before?: unknown;
    after?: unknown;
  } & (
    | { targetId: Id<"adminUsers"> }
    | { recordId: ArchivableId | Id<"resources"> }
  ),
): Promise<void> {
  await ctx.db.insert("auditLog", { ...entry, at: Date.now() });
}

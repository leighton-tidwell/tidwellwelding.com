import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/**
 * One row in auditLog. Every change to a person, role, override, supervisor,
 * link or password writes one (docs/admin-rbac-jobs.md). actorId is left out
 * for changes made by a migration or the CLI, where nobody is signed in.
 */
export async function writeAudit(
  ctx: MutationCtx,
  entry: {
    actorId?: Id<"adminUsers">;
    action: string;
    targetId: Id<"adminUsers">;
    before?: unknown;
    after?: unknown;
  },
): Promise<void> {
  await ctx.db.insert("auditLog", { ...entry, at: Date.now() });
}

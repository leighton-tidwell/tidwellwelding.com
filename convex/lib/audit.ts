import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { ArchivableId } from "./archive";
import type { Reason } from "./reason";

/**
 * One row in auditLog. Every change to a person, role, override, supervisor,
 * link or password writes one, and so does archiving or restoring a record or
 * a customer, changing a quote's or an invoice's status or what was paid on it,
 * making an invoice, changing the price, milestones or terms of a quote or
 * proposal that has been sent, adding, changing or deleting a resource,
 * making, renaming, retiring, bringing back, replacing, starting, finishing or
 * closing an onboarding task, giving it a new version, giving it to a person or
 * changing its due date, setting or clearing the task behind a starter key,
 * sending or handling a message about a task or removing its text, opening a
 * signed copy or starting a stopped one again, withdrawing a paper, throwing an
 * uploaded one away, changing a usual list, and changing what new proposals
 * start with
 * (docs/admin-rbac-jobs.md).
 * actorId is left out for changes made by a migration or the CLI, where nobody
 * is signed in.
 */
export async function writeAudit(
  ctx: MutationCtx,
  entry: {
    actorId?: Id<"adminUsers">;
    action: string;
    before?: unknown;
    after?: unknown;
    reason?: Reason;
  } & (
    | { targetId: Id<"adminUsers"> }
    | {
        recordId:
          | ArchivableId
          | Id<"customers" | "resources" | "onboardingTasks">;
      }
    // The shop's settings are nobody's and no record's.
    | { action: `settings.${string}` }
    // A paper is a file, by its SHA-256.
    | { action: "paper.withdrawn" | "paper.thrownAway" }
  ),
): Promise<void> {
  await ctx.db.insert("auditLog", { ...entry, at: Date.now() });
}

import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { Access } from "./access";

/** Who sees a resource. The one rule for that. In a file of its own, because
 * ../resources.ts and ./onboardingAssign.ts both ask it. */
export function canSee(access: Access, resource: Doc<"resources">): boolean {
  return (
    access.permissions.has("resources.manage") ||
    resource.roles.includes(access.role) ||
    resource.people.includes(access.user._id)
  );
}

/** Who gives videos, by hand or by putting one on a default list, and brings a
 * stopped one back: whoever manages resources or is an owner. Seeing a video
 * isn't enough. */
export const mayGiveVideos = ({ role, permissions }: Access): boolean =>
  role === "owner" || permissions.has("resources.manage");

/** The resource, or null: the same for one that is hidden from this person,
 * deleted, or never there. */
export async function seenResource(
  ctx: Pick<QueryCtx, "db">,
  access: Access,
  resourceId: Id<"resources">,
): Promise<Doc<"resources"> | null> {
  const resource = await ctx.db.get(resourceId);
  return resource && canSee(access, resource) ? resource : null;
}

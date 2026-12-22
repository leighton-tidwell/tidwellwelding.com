import type { Doc } from "../_generated/dataModel";

/** A person's name on screens workers can open. Never their sign-in email. */
export const shownName = (user: Doc<"adminUsers">): string =>
  user.name ?? "Name not set";

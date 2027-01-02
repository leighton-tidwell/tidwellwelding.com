import type { Doc } from "../_generated/dataModel";
import { ROLE_LABELS, type Role } from "./permissions";

export { MAX_NAME } from "./typedName";

/** Stands in for a name nobody has filled in: "Unnamed owner". */
export const unnamed = (role: Role | null | undefined): string =>
  `Unnamed ${!role ? "person" : role === "hr" ? "HR" : ROLE_LABELS[role].toLowerCase()}`;

/** A person's name on screens workers can open. Never their sign-in email.
 * Accounts from before names were asked for have none until someone fills it
 * in on the People screen; their role tells them apart until then. */
export const shownName = (user: Doc<"adminUsers">): string =>
  user.name ?? unnamed(user.role);

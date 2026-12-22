import type { Doc } from "../_generated/dataModel";
import { ROLE_LABELS } from "./permissions";

/** A person's name on screens workers can open. Never their sign-in email.
 * Accounts from before names were asked for have none until someone fills it
 * in on the People screen; their role tells them apart until then. */
export const shownName = (user: Doc<"adminUsers">): string =>
  user.name ??
  (user.role ? `Name not set (${ROLE_LABELS[user.role]})` : "Name not set");

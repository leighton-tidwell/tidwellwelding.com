import type { Doc } from "../_generated/dataModel";
import { type Access, roleOf } from "./access";
import { shownName } from "./names";

type Person = Doc<"adminUsers">;

/** What a row on a page shows of somebody. */
const looksOf = (one: Person) =>
  JSON.stringify([shownName(one), roleOf(one), one.workType]);

/** For a list of `people`: the email of one of them, only if somebody else in
 * it looks the same and the caller may see email addresses in People. */
export function emailIfAlike(access: Access, people: Person[]) {
  const looks = access.permissions.has("users.read") ? people.map(looksOf) : [];
  return (one: Person): { email?: string } =>
    looks.filter((other) => other === looksOf(one)).length > 1
      ? { email: one.email }
      : {};
}

import { ConvexError } from "convex/values";
import { formatPhone } from "../emailTemplates";

/** The boxes of a form, when two people change them at once. Shared by the
 * server, for a save, and the admin's forms, for what they show meanwhile. */

/** Whether two values of a box read the same. An empty box is stored as nothing,
 * text without the spaces around it, and a phone number is only laid out. */
export function sameBox(box: string, a: unknown, b: unknown): boolean {
  const read = (value: unknown) => {
    if (typeof value !== "string") return value ?? "";
    return box === "phone" ? formatPhone(value.trim()) : value.trim();
  };
  return read(a) === read(b);
}

/** The names of the boxes a validator lists. */
export const keysOf = <Boxes extends object>(boxes: Boxes) =>
  Object.keys(boxes) as (keyof Boxes & string)[];

/**
 * Refuses a save that would undo a change its sender could not see yet. `were`
 * holds what the boxes they changed said on their page. A second save, sent once
 * the page shows the other change, has seen it and goes through.
 *
 * A page opened before this was added sends no `were`, and is not checked.
 */
export function assertSeen<Box extends string>(
  boxes: readonly Box[],
  stored: Partial<Record<Box, unknown>>,
  sent: Partial<Record<Box, unknown>>,
  were: Partial<Record<Box, unknown>> | undefined,
): void {
  if (!were) return;
  const clash = boxes.some(
    (box) =>
      sent[box] !== undefined &&
      !sameBox(box, were[box], stored[box]) &&
      !sameBox(box, sent[box], stored[box]),
  );
  if (clash) {
    throw new ConvexError(
      "Not saved. Someone else has just changed a box that you changed too. The note below says what they changed. Check it, then save again.",
    );
  }
}

/** The same for the status of a quote or invoice, which is saved by itself. */
export function assertStatusSeen(stored: string, was: string | undefined) {
  if (was === undefined || was === stored) return;
  throw new ConvexError(
    `Status not changed. Someone else has just set it to ${stored[0]?.toUpperCase()}${stored.slice(1)}. Check it, then press Update status again.`,
  );
}

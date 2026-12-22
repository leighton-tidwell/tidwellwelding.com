import { ConvexError } from "convex/values";

/** What to show when a save fails. The server words a ConvexError for the
 * person at the screen; anything else is a fault they cannot act on. */
export function failureText(
  err: unknown,
  fallback = "Something went wrong. Try again.",
): string {
  return err instanceof ConvexError ? String(err.data) : fallback;
}

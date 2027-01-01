import { ConvexError } from "convex/values";

/** What to show when a save fails. The server words a ConvexError for the
 * person at the screen, as plain text or as the `message` beside the box it is
 * about; anything else is a fault they cannot act on. */
export function failureText(
  err: unknown,
  fallback = "Something went wrong. Try again.",
): string {
  if (!(err instanceof ConvexError)) return fallback;
  const words = err.data?.message ?? err.data;
  return typeof words === "string" && words ? words : fallback;
}

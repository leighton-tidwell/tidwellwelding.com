import { ConvexError } from "convex/values";

/** Refuses every video for now. `requireGivable` (./onboardingAssign.ts) asks it
 * last, right before a video would be saved as given. In a file of its own, so
 * that a test can replace it and try what giving one does. */
export function requireVideosCanBeGiven(): void {
  throw new ConvexError("Videos can't be given yet. Untick them.");
}

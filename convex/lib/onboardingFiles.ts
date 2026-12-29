import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/** Reading the files of a video task's version is asked for here, and only
 * here. `saveResourceTask` calls it once for each version it makes, in the same
 * mutation, once the row is saved. Nothing reads them yet, so it does nothing. */
export async function askToReadFiles(
  _ctx: MutationCtx,
  _version: Doc<"onboardingVersions">,
): Promise<void> {}

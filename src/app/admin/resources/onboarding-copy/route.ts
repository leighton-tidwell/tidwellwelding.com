import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
// Cloudflare's own type for the same headers.
import type { Headers as CfHeaders } from "@cloudflare/workers-types";
import { fetchMutation } from "convex/nextjs";
import type { FunctionArgs } from "convex/server";
import { ConvexError, type Infer } from "convex/values";
import { z } from "zod";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import type { copiedFile } from "../../../../../convex/lib/onboarding";
import { RESOURCE_FILES } from "../../../../../convex/lib/resources";
import { failureText } from "../../failure-text";
import { bucket, notFound, tokenOf } from "../server";

/**
 * Makes an onboarding task, or the next version of one, from a video in
 * Resources: `start`, the copying, then `finish`. The browser names only the
 * video and what to make. Nothing here logs or passes on an error, since one
 * from the bucket can name a key, and nothing deletes a file.
 */

type Answer =
  | { result: "made"; taskId: Id<"onboardingTasks"> }
  /** Nothing was made. */
  | { result: "refused"; message: string }
  /** It may have been made: look before trying again. */
  | { result: "unknown" };

const say = (answer: Answer) =>
  Response.json(answer, { headers: { "Cache-Control": "no-store" } });

const COPY_FAILED = "The video could not be copied. Start again.";
const refused = (error?: unknown) =>
  say({ result: "refused", message: failureText(error, COPY_FAILED) });

const asked = z.strictObject({
  resourceId: z.string().transform((id) => id as Id<"resources">),
  target: z.union([
    z.strictObject({ title: z.string() }),
    z.strictObject({
      taskId: z.string().transform((id) => id as Id<"onboardingTasks">),
    }),
  ]),
});

/** Copies one file, and measures the copy itself by reading it back. Throws
 * unless all of it worked. */
async function copy(
  what: "video" | "captions" | "cover",
  { from, to }: Infer<typeof copiedFile>,
) {
  const { max } = RESOURCE_FILES[what];
  const source = await bucket().get(from);
  if (!source || source.size > max) throw new Error("No file to copy");
  // Never over a file that is there: then this stores nothing and gives null.
  const onlyIf = new Headers({ "If-None-Match": "*" }) as unknown as CfHeaders;
  const stored =
    (await bucket().put(to, source.body, { onlyIf })) &&
    (await bucket().get(to));
  if (!stored) throw new Error("Not stored");
  const hash = createHash("sha256");
  let bytes = 0;
  // A piece at a time: a video can be bigger than the memory there is.
  for await (const piece of stored.body) {
    hash.update(piece);
    bytes += piece.length;
  }
  if (bytes === 0 || bytes > max) throw new Error("Not a size to keep");
  return { sha256: hash.digest("hex"), bytes };
}

export async function POST(request: Request) {
  const token = tokenOf(request);
  if (!token) return notFound();
  const body = asked.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return new Response(null, {
      status: 400,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const { resourceId, target } = body.data;

  let report: FunctionArgs<typeof api.onboardingCopies.finish>;
  try {
    const { copyId, file, captions, cover } = await fetchMutation(
      api.onboardingCopies.start,
      { token, resourceId },
    );
    report = {
      token,
      copyId,
      resourceId,
      target,
      // The small ones first, so that a missing one leaves no video behind.
      ...(captions && { captions: await copy("captions", captions) }),
      ...(cover && { cover: await copy("cover", cover) }),
      file: await copy("video", file),
    };
  } catch (error) {
    return refused(error);
  }

  // Asking again is safe: the same copy never makes a second task.
  for (let attempt = 1; attempt <= 3; attempt++) {
    // The database can be away for a moment.
    if (attempt > 1) await pause(1000);
    try {
      const taskId = await fetchMutation(api.onboardingCopies.finish, report);
      return say({ result: "made", taskId });
    } catch (error) {
      if (!(error instanceof ConvexError)) continue;
      // After a lost answer a refusal proves nothing: that one may have worked.
      return attempt === 1 ? refused(error) : say({ result: "unknown" });
    }
  }
  return say({ result: "unknown" });
}

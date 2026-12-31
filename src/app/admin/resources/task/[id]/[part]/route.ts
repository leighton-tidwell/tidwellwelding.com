import { fetchMutation } from "convex/nextjs";
import type { NextRequest } from "next/server";
import { api } from "../../../../../../../convex/_generated/api";
import {
  bucket,
  cookieTokenOf,
  inPlainWords,
  notFound,
  sendFile,
} from "../../../server";

/**
 * A file of a video task that whoever is signed in has started. The database
 * decides that on every request, so for every piece of a video, and says which
 * file it has to be. Another file under the same name is never sent.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; part: string }> },
) {
  const { id, part } = await params;
  const token = cookieTokenOf(request);
  if (!token) return notFound();
  const found = await fetchMutation(api.onboardingOpenFile.openFile, {
    token,
    id,
    part,
  });
  if (!found) return notFound();
  const { key, type, name, etag, size } = found;
  // An empty etag would be no condition at all.
  if (!etag || !size) return notAsSaved(id);
  try {
    const answer = await sendFile(
      request,
      { type, name, size },
      async (range) => {
        const file = await bucket().get(key, {
          range,
          onlyIf: { etagMatches: etag },
        });
        // Another file comes without a body.
        const body = file && "body" in file ? file.body : null;
        if (body && file?.size === size) return inPlainWords(body);
        // The answer is the same if the bucket minds.
        await body?.cancel().catch(() => null);
        return null;
      },
    );
    return answer ?? notAsSaved(id);
  } catch {
    // Not the bucket's own words: they may name the file.
    console.error(`[onboarding] the bucket gave an error: assignment ${id}`);
    return cantOpen(500);
  }
}

/** They may open it, but the file isn't there as it was saved. */
function notAsSaved(id: string) {
  console.error(`[onboarding] a file can't be opened: assignment ${id}`);
  return cantOpen(409);
}

/** Not a 404, so that a player can say so. */
function cantOpen(status: 409 | 500) {
  return new Response("This file can't be opened.", {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

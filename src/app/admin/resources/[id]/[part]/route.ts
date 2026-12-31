import { fetchMutation } from "convex/nextjs";
import type { NextRequest } from "next/server";
import { api } from "../../../../../../convex/_generated/api";
import { bucket, cookieTokenOf, notFound, sendFile } from "../../server";

const PARTS = ["file", "captions", "cover"] as const;

/**
 * A file of a resource. Asks on every request whether whoever is signed in may
 * see it, then passes it along from the bucket.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; part: string }> },
) {
  const { id, part: last } = await params;
  const part = PARTS.find((name) => name === last);
  const token = cookieTokenOf(request);
  if (!part || !token) return notFound();
  const found = await fetchMutation(api.resources.openFile, {
    token,
    id,
    part,
  });
  const stored = found && (await bucket().head(found.key));
  if (!stored) return notFound();
  const { key, type, name } = found;
  const answer = await sendFile(
    request,
    { type, name, size: stored.size },
    async (range) => (await bucket().get(key, { range }))?.body,
  );
  return answer ?? notFound();
}

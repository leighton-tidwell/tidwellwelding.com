import { fetchMutation } from "convex/nextjs";
import type { NextRequest } from "next/server";
import { api } from "../../../../../../convex/_generated/api";
import { bucket, cookieName, notFound } from "../../server";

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
  const tab = request.nextUrl.searchParams.get("tab") ?? "";
  const token = request.cookies.get(cookieName(tab))?.value;
  if (!part || !token) return notFound();
  const found = await fetchMutation(api.resources.openFile, {
    token,
    id,
    part,
  });
  const stored = found && (await bucket().head(found.key));
  if (!stored) return notFound();

  const { size } = stored;
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    // Ours, never what the upload called itself.
    "Content-Type": found.type,
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(found.name)}`,
    // Neither a browser nor Cloudflare keeps a copy.
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });

  // A phone asks for a video in pieces. Any other way to ask, such as for two
  // pieces at once, gets the whole file, which is allowed.
  const range = request.headers.get("Range") ?? "";
  const piece = /^bytes=(\d+)-(\d*)$/.exec(range);
  const start = Number(piece?.[1] ?? 0);
  if (piece && start >= size) {
    headers.set("Content-Range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  const end = Math.min(Number(piece?.[2] || Infinity), size - 1);
  const inOrder = piece !== null && end >= start;
  const [offset, length] = inOrder ? [start, end - start + 1] : [0, size];
  const file = await bucket().get(found.key, { range: { offset, length } });
  if (!file) return notFound();
  headers.set("Content-Length", String(length));
  if (inOrder) headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  // Cloudflare's own type for the same stream.
  const body = file.body as unknown as ReadableStream;
  return new Response(body, { status: inOrder ? 206 : 200, headers });
}

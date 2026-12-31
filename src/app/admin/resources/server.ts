import { createHash } from "node:crypto";
import type { R2Bucket, R2ObjectBody } from "@cloudflare/workers-types";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { NextRequest } from "next/server";

declare global {
  interface CloudflareEnv {
    /** Videos, PDFs, captions and covers (wrangler.jsonc). Private: only these
     * routes open it, so no address in it is ever made or given out. */
    RESOURCES: R2Bucket;
  }
}

export const bucket = () => getCloudflareContext().env.RESOURCES;

/** Which sign-in an address is for, without giving it away. Each tab has its
 * own. */
export const tabOf = (token: string) =>
  createHash("sha256").update(token).digest("hex").slice(0, 16);

/** Holds a sign-in for the addresses of files, since a video player can't send
 * a header. Only reading takes it. One each, so that signing out in one tab
 * doesn't stop a video in another. */
export const cookieName = (tab: string) => `tsws_files_${tab}`;

/** The sign-in in the cookie of the tab that a file's address names. */
export const cookieTokenOf = ({ nextUrl, cookies }: NextRequest) =>
  cookies.get(cookieName(nextUrl.searchParams.get("tab") ?? ""))?.value;

/** The sign-in, or the ticket for `read`, that a request brings in its header,
 * which no other site can make a browser send. */
export const tokenOf = (request: Request) =>
  /^Bearer ([\da-f]{64})$/.exec(
    request.headers.get("Authorization") ?? "",
  )?.[1];

/** The same for a wrong sign-in or ticket, a hidden file and one that is not
 * there. */
export const notFound = () =>
  new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });

/** What the bucket gives. The first is Cloudflare's own type for the second. */
type Bytes = R2ObjectBody["body"] | ReadableStream;

/** Answers with a file of `size` bytes, or the piece of it that was asked for.
 * `read` gets those bytes, and is asked once at most. Null when it has none. */
export async function sendFile(
  request: Request,
  { type, name, size }: { type: string; name: string; size: number },
  read: (range: {
    offset: number;
    length: number;
  }) => Promise<Bytes | null | undefined>,
): Promise<Response | null> {
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    // Ours, never what the upload called itself.
    "Content-Type": type,
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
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
  const bytes = await read({ offset, length });
  if (!bytes) return null;
  headers.set("Content-Length", String(length));
  if (inOrder) headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  return new Response(bytes as ReadableStream, {
    status: inOrder ? 206 : 200,
    headers,
  });
}

/** The same bytes, as they come, with one fixed error if they break off. */
export function inPlainWords(body: Bytes): ReadableStream {
  const bytes = (body as ReadableStream).getReader();
  let left = false;
  return new ReadableStream({
    pull: async (to) => {
      const next = await bytes.read().catch(() => null);
      // Nobody is reading any more.
      if (left) return;
      if (!next) to.error(new Error("The file broke off"));
      else if (next.done) to.close();
      else to.enqueue(next.value);
    },
    cancel: async () => {
      left = true;
      await bytes.cancel().catch(() => null);
    },
  });
}

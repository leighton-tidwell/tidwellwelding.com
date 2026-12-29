import type { R2Object, R2ObjectBody } from "@cloudflare/workers-types";
import { fetchMutation } from "convex/nextjs";
import { api } from "../../../../../convex/_generated/api";
import { READ_BYTES } from "../../../../../convex/lib/resources";
import { bucket, notFound, tokenOf } from "../server";

type Piece = { key: string; first: number; last: number; etag?: string };

/** What every answer here has, whatever it says. */
const PRIVATE = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

const refused = () => {
  const answer = notFound();
  for (const [name, value] of Object.entries(PRIVATE)) {
    answer.headers.set(name, value);
  }
  return answer;
};
const empty = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers: { ...PRIVATE, ...headers } });
const outside = (size: number) =>
  empty(416, { "Content-Range": `bytes */${size}` });

/**
 * One exact piece of a file, for a ticket that works once
 * (docs/onboarding-video-files.md). Only the ticket says which piece: a cookie,
 * a `Range` header and the rest of the address count for nothing.
 */
export async function GET(request: Request) {
  const ticket = tokenOf(request);
  if (!ticket) return refused();
  const piece = await fetchMutation(api.fileReads.takeReadTicket, {
    ticket,
  }).catch(() => null);
  if (!piece || !isPiece(piece)) return refused();
  try {
    return await read(piece);
  } catch {
    // Not logged: the bucket's own words can name the file.
    return empty(503);
  }
}

const isPiece = ({ first, last }: Piece) =>
  Number.isSafeInteger(first) &&
  Number.isSafeInteger(last) &&
  first >= 0 &&
  last >= first &&
  last - first < READ_BYTES;

async function read({ key, first, last, etag }: Piece): Promise<Response> {
  const length = last - first + 1;
  let found: R2ObjectBody | R2Object | null;
  try {
    found = await bucket().get(key, {
      range: { offset: first, length },
      onlyIf: etag === undefined ? undefined : { etagMatches: etag },
    });
  } catch (error) {
    // The bucket's number for a piece that starts past the end.
    if (!(error instanceof Error && error.message.endsWith("(10039)"))) {
      throw error;
    }
    const now = await bucket().head(key);
    if (!now) return refused();
    return isOther(now, etag) ? empty(412) : outside(now.size);
  }
  if (!found) return refused();

  const { size, httpEtag } = found;
  // Cloudflare's own type for the same stream. There is none for another etag.
  const body = ("body" in found ? found.body : undefined) as
    | ReadableStream
    | undefined;
  const wrong = isOther(found, etag)
    ? empty(412)
    : // The bucket would give what there is of it, which is too short.
      last >= size
      ? outside(size)
      : null;
  if (wrong) {
    // The answer is the same if the bucket minds.
    await body?.cancel().catch(() => null);
    return wrong;
  }
  if (!body) return empty(etag === undefined ? 503 : 412);
  return new Response(inPlainWords(body), {
    status: 206,
    headers: {
      ...PRIVATE,
      "Content-Type": "application/octet-stream",
      "Content-Length": String(length),
      "Content-Range": `bytes ${first}-${last}/${size}`,
      ETag: httpEtag,
    },
  });
}

/** The same bytes, as they come, with one fixed error if they break off. */
function inPlainWords(body: ReadableStream): ReadableStream {
  const bytes = body.getReader();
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

const isOther = (file: R2Object, etag: string | undefined) =>
  etag !== undefined && file.etag !== etag;

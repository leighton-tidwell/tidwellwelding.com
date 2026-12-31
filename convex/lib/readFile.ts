import type { Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { makeTicket } from "./fileTickets";
import type { filePart } from "./onboarding";
import { RESOURCE_FILES } from "./resources";
import type { ActionCtx } from "./server";
import { siteWithFiles } from "./siteAddress";
import { videoLength } from "./videoLength";

/** The longest one request can take, its body included. The attempt's end can come
 * sooner. */
const REQUEST_MS = 30_000;
/** How often in a row making a ticket can throw before the attempt gives up. */
const MOST_THROWS = 5;

type Failure = NonNullable<Doc<"onboardingFiles">["reason"]>;
type Attempt = Omit<
  Parameters<typeof makeTicket>[1],
  "first" | "last" | "etag"
>;
type Ctx = Pick<ActionCtx, "runMutation">;
type Facts = { etag: string; size: number; lengthMs?: number };

/** Ends the reading, with the reason the file's row gets. */
class Stopped extends Error {
  constructor(readonly reason: Failure | "notOurs") {
    super(reason);
  }
}

const MAX = {
  file: RESOURCE_FILES.video.max,
  captions: RESOURCE_FILES.captions.max,
  cover: RESOURCE_FILES.cover.max,
} satisfies Record<Infer<typeof filePart>, number>;

/**
 * Reads what there is to know of one file from the site, a piece at a time: the
 * etag and size, and a video's length. Null when a ticket is refused: this attempt
 * isn't the one going on any more, or the resource no longer has the file.
 */
export async function readFile(
  ctx: Ctx,
  attempt: Attempt,
  endsAt: number,
): Promise<Facts | { reason: Failure } | null> {
  const address = siteWithFiles();
  if (!address) return { reason: "notSetUp" };
  const site = { address, endsAt };
  try {
    const { etag, size } = await readPiece(ctx, site, attempt, 0, 0);
    if (size > MAX[attempt.part]) return { reason: "overLimit" };
    if (attempt.part !== "file") return { etag, size };
    const length = await videoLength(async (start, end) => {
      const known = { etag, size };
      return (await readPiece(ctx, site, attempt, start, end - 1, known)).bytes;
    }, size);
    return "reason" in length ? length : { etag, size, ...length };
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    return error.reason === "notOurs" ? null : { reason: error.reason };
  }
}

/** One piece, from its first to its last byte. `known` is what the first answer
 * said of the file. */
async function readPiece(
  ctx: Ctx,
  site: { address: string; endsAt: number },
  attempt: Attempt,
  first: number,
  last: number,
  known?: { etag: string; size: number },
) {
  const ticket = await ticketFor(ctx, {
    ...attempt,
    first,
    last,
    etag: known?.etag,
  });
  const request = new AbortController();
  let isLate = false;
  const timer = setTimeout(
    () => {
      isLate = true;
      request.abort();
    },
    Math.min(REQUEST_MS, site.endsAt - Date.now()),
  );
  try {
    const answer = await fetch(`${site.address}/admin/resources/read`, {
      headers: { Authorization: `Bearer ${ticket}` },
      // A ticket goes to this one site only.
      redirect: "manual",
      signal: request.signal,
    });
    const facts = factsOf(answer, first, last, known);
    return { ...facts, bytes: await exactly(answer, last - first + 1) };
  } catch (error) {
    if (isLate) throw new Stopped("timeout");
    // The error's own words can name the address, so they go nowhere.
    throw error instanceof Stopped ? error : new Stopped("badAnswer");
  } finally {
    clearTimeout(timer);
    // Also ends an answer whose body wasn't read to its end. Only once: in Convex's
    // runtime a second abort ends the whole action.
    if (!isLate) request.abort();
  }
}

/** Waits for a free place as long as the attempt goes on: from its end on, the
 * answer is "refused". */
async function ticketFor(
  ctx: Ctx,
  piece: Parameters<typeof makeTicket>[1],
): Promise<string> {
  let throws = 0;
  for (;;) {
    try {
      const made = await makeTicket(ctx, piece);
      if (made === "refused") throw new Stopped("notOurs");
      if (made !== "busy") return made.ticket;
      throws = 0;
    } catch (error) {
      if (error instanceof Stopped || ++throws >= MOST_THROWS) throw error;
    }
    // Not all at the same moment again.
    const pause = 250 + Math.random() * 750;
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}

/** The etag and size, from an answer that has exactly this piece. */
function factsOf(
  { status, headers }: Response,
  first: number,
  last: number,
  known?: { etag: string; size: number },
) {
  const range = headers.get("Content-Range") ?? "";
  if (status === 404) throw new Stopped("missing");
  if (status === 412 && known) throw new Stopped("changedWhileReading");
  if (status === 416 && !known && range === "bytes */0") {
    throw new Stopped("empty");
  }
  const size = Number(/^bytes \d+-\d+\/(\d+)$/.exec(range)?.[1]);
  // An etag that starts with W/ doesn't promise the same bytes. R2's have 38
  // characters at most.
  const etag = /^"([^"]{1,60})"$/.exec(headers.get("ETag") ?? "")?.[1];
  if (
    status !== 206 ||
    !etag ||
    last >= size ||
    range !== `bytes ${first}-${last}/${size}`
  ) {
    throw new Stopped("badAnswer");
  }
  if (known && etag !== known.etag) throw new Stopped("changedWhileReading");
  if (known && size !== known.size) throw new Stopped("badAnswer");
  return { etag, size };
}

/** The body, if it has exactly this many bytes. Reads no further than the first
 * one too many. */
async function exactly({ body }: Response, length: number) {
  if (!body) throw new Stopped("badAnswer");
  const bytes = new Uint8Array(length);
  const reader = body.getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > length) throw new Stopped("badAnswer");
    bytes.set(value, at);
    at += value.length;
  }
  if (at !== length) throw new Stopped("badAnswer");
  return bytes;
}

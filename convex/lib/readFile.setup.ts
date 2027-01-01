import { afterEach, beforeEach, expect, vi } from "vitest";
import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { person, setup, type T } from "../testing.setup";

export const NOW = 1_800_000_000_000;
/** When an attempt that starts now ends. */
export const ENDS = NOW + 5 * 60_000;
export const SITE = "https://preview.example.com";
/** How far the clock of the test database can be ahead, in ms. */
export const LATE = 5;
export const about = (at: number) => expect.closeTo(at, -1);
export const soon = globalThis.setTimeout.bind(globalThis);

export type Row = Doc<"onboardingFiles">;
export type Part = "file" | "captions" | "cover";
export type Piece = { key: string; first: number; last: number; etag?: string };
/** What the site says instead of giving the piece. */
export type Say = (
  piece: Piece,
  request: RequestInit,
) => Response | Promise<Response>;

export let t: T;
export let owner: Id<"adminUsers">;
/** The files in the made-up bucket, by key. */
let files: Map<string, Uint8Array>;
/** Every request the made-up site got. */
export let asked: {
  url: string;
  request: RequestInit;
  piece: Piece | null;
}[];
let say: Say | undefined;
/** From now on the site answers with this, or as it should without one. */
export function answerWith(answer?: Say) {
  say = answer;
}

/** A new database, clock and site for every test of the file that calls this. */
export function setUpSite() {
  beforeEach(async () => {
    // The test database counts on by itself after two writes at one moment.
    vi.useFakeTimers({
      now: NOW - 10_000,
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    // The test database plans what is for now a millisecond late.
    const plan = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", (run: () => void, ms = 0) =>
      ms > LATE ? plan(run, ms) : soon(run),
    );
    // As in Convex's runtime: a request can't be broken off twice.
    vi.stubGlobal(
      "AbortController",
      class extends AbortController {
        override abort(reason?: unknown) {
          if (this.signal.aborted) throw new TypeError("Already aborted");
          super.abort(reason);
        }
      },
    );
    vi.stubEnv("ADMIN_SITE_URL", SITE);
    t = setup();
    owner = (await person(t, "owner")).id;
    vi.setSystemTime(NOW);
    files = new Map();
    asked = [];
    say = undefined;
    vi.stubGlobal("fetch", async (url: string, request: RequestInit) => {
      const ticket = new Headers(request.headers)
        .get("Authorization")
        ?.slice(7);
      const piece = await t.mutation(api.fileReads.takeReadTicket, {
        ticket: ticket ?? "",
      });
      asked.push({ url, request, piece });
      if (!piece) return new Response(null, { status: 404 });
      return say ? say(piece, request) : give(piece);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
}

/** The answer of the real site (src/app/admin/resources/read). */
export function give(
  { key, first, last }: Piece,
  more: Record<string, string> = {},
) {
  const file = files.get(key);
  if (!file) return new Response(null, { status: 404 });
  const size = file.length;
  if (last >= size) {
    const headers = { "Content-Range": `bytes */${size}` };
    return new Response(null, { status: 416, headers });
  }
  return new Response(file.slice(first, last + 1), {
    status: 206,
    headers: {
      "Content-Range": `bytes ${first}-${last}/${size}`,
      ETag: `"etag-${key}"`,
      ...more,
    },
  });
}

/** Puts a file in the made-up bucket. */
export function store(key: string, file: Uint8Array) {
  files.set(key, file);
}

export const rowOf = (key: string) =>
  t.run((ctx) =>
    ctx.db
      .query("onboardingFiles")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique(),
  );
export const setRow = (key: string, more: Partial<Row>) =>
  t.run(async (ctx) => {
    const row = await ctx.db
      .query("onboardingFiles")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (row) await ctx.db.patch(row._id, more);
    else {
      await ctx.db.insert("onboardingFiles", {
        key,
        state: "waiting",
        askedBy: owner,
        ...more,
      });
    }
  });

/** The answer to the first read is good, and this comes for the next. */
export const later =
  (answer: Say): Say =>
  (piece, request) =>
    piece.etag === undefined ? give(piece) : answer(piece, request);
export const status = (code: number, headers?: Record<string, string>): Say => {
  return () => new Response(null, { status: code, headers });
};
export const bytes = (count: number): Say => {
  return ({ key, first, last }) =>
    new Response(new Uint8Array(last - first + 1 + count), {
      status: 206,
      headers: {
        "Content-Range": `bytes ${first}-${last}/${files.get(key)?.length}`,
        ETag: `"etag-${key}"`,
      },
    });
};

import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET } from "./route";

type Options = {
  range: { offset: number; length: number };
  onlyIf?: { etagMatches: string };
};

const h = vi.hoisted(() => ({
  /** What the database says about the ticket. */
  answer: null as unknown,
  asked: [] as unknown[],
  file: null as { bytes: Uint8Array; etag: string } | null,
  /** What the bucket was asked for. */
  read: [] as unknown[],
  heads: 0,
  dropped: 0,
  /** What goes wrong in the bucket. */
  getError: null as Error | null,
  headError: null as Error | null,
  body: null as ReadableStream | null,
}));

vi.mock("convex/nextjs", () => ({
  fetchMutation: async (
    fn: Parameters<typeof getFunctionName>[0],
    args: unknown,
  ) => {
    h.asked.push([getFunctionName(fn), args]);
    if (h.answer instanceof Error) throw h.answer;
    return h.answer;
  },
}));

/** The bucket, with the answers Cloudflare documents: no body when the etag is
 * another one, an error for a start past the end, and a shorter piece when only
 * its end is. */
const RESOURCES = {
  head: async () => {
    h.heads += 1;
    if (h.headError) throw h.headError;
    return h.file && { size: h.file.bytes.length, etag: h.file.etag };
  },
  get: async (key: string, { range, onlyIf }: Options) => {
    h.read.push({ key, range, onlyIf });
    if (h.getError) throw h.getError;
    if (!h.file) return null;
    const { bytes, etag } = h.file;
    const object = { size: bytes.length, etag, httpEtag: `"${etag}"` };
    if (onlyIf && onlyIf.etagMatches !== etag) return object;
    if (range.offset >= bytes.length) throw PAST_THE_END;
    const piece = bytes.slice(range.offset, range.offset + range.length);
    const body = new ReadableStream({
      start: (to) => to.enqueue(piece),
      pull: (to) => to.close(),
      cancel: () => {
        h.dropped += 1;
      },
    });
    return { ...object, body: h.body ?? body };
  },
};
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env: { RESOURCES } }),
}));

const PAST_THE_END = new Error(
  "get: The requested range is not satisfiable (10039)",
);
const TICKET = "0123456789abcdef".repeat(4);
const SITE = "https://example.com/admin/resources/read";
const LOGS = ["debug", "error", "info", "log", "warn"] as const;

let logs: ReturnType<typeof vi.spyOn>[];
beforeEach(() => {
  h.answer = { key: "secret-key", first: 2, last: 4, etag: "e1" };
  h.asked = [];
  h.file = { bytes: new TextEncoder().encode("0123456789"), etag: "e1" };
  h.read = [];
  h.heads = 0;
  h.dropped = 0;
  h.getError = null;
  h.headError = null;
  h.body = null;
  logs = LOGS.map((name) => vi.spyOn(console, name));
});
afterEach(() => {
  for (const log of logs) expect(log).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const ask = (
  headers: Record<string, string> = { Authorization: `Bearer ${TICKET}` },
  address = SITE,
) => GET(new Request(address, { headers }));

/** Checks a whole answer that has no piece in it. */
async function expectNoPiece(
  answer: Response,
  status: number,
  more: Record<string, string> = {},
) {
  expect(answer.status).toBe(status);
  const { "content-type": _, ...headers } = Object.fromEntries(answer.headers);
  expect(headers).toEqual({
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    ...more,
  });
  expect(await answer.text()).toBe(status === 404 ? "Not found" : "");
}

test("a ticket gives exactly its piece", async () => {
  const answer = await ask();
  expect(answer.status).toBe(206);
  expect(Object.fromEntries(answer.headers)).toEqual({
    "cache-control": "private, no-store",
    "content-length": "3",
    "content-range": "bytes 2-4/10",
    "content-type": "application/octet-stream",
    etag: '"e1"',
    "x-content-type-options": "nosniff",
  });
  expect(await answer.text()).toBe("234");
  expect(h.asked).toEqual([["fileReads:takeReadTicket", { ticket: TICKET }]]);
  expect(h.read).toEqual([
    {
      key: "secret-key",
      range: { offset: 2, length: 3 },
      onlyIf: { etagMatches: "e1" },
    },
  ]);
});

test("a ticket without an etag takes the file as it is", async () => {
  h.answer = { key: "secret-key", first: 0, last: 0 };
  const answer = await ask();
  expect(answer.status).toBe(206);
  expect(answer.headers.get("ETag")).toBe('"e1"');
  expect(answer.headers.get("Content-Range")).toBe("bytes 0-0/10");
  expect(await answer.text()).toBe("0");
  expect(h.read).toEqual([
    { key: "secret-key", range: { offset: 0, length: 1 }, onlyIf: undefined },
  ]);
});

test("the bytes are passed on as they come", async () => {
  let bucket: ReadableStreamDefaultController | undefined;
  h.body = new ReadableStream({
    start: (to) => {
      bucket = to;
    },
  });
  // Answers while the bucket has given nothing yet.
  const reader = (await ask()).body?.getReader();
  bucket?.enqueue(new Uint8Array([50]));
  expect(await reader?.read()).toEqual({
    done: false,
    value: new Uint8Array([50]),
  });
  bucket?.close();
  expect((await reader?.read())?.done).toBe(true);
});

test("a file that breaks off halfway doesn't say why", async () => {
  let bucket: ReadableStreamDefaultController | undefined;
  h.body = new ReadableStream({
    start: (to) => {
      bucket = to;
    },
  });
  const reader = (await ask()).body?.getReader();
  bucket?.enqueue(new Uint8Array([50]));
  expect((await reader?.read())?.value).toEqual(new Uint8Array([50]));
  bucket?.error(new Error("get: secret-key broke (10001)"));
  const why = await reader?.read().catch((error: unknown) => error);
  expect(why).toEqual(new Error("The file broke off"));
  expect((why as Error).cause).toBeUndefined();
});

test("a reader who leaves ends the read, also if the bucket minds", async () => {
  const cancel = vi.fn().mockRejectedValue(new Error("secret-key broke"));
  h.body = new ReadableStream({ cancel });
  const reader = (await ask()).body?.getReader();
  const waiting = reader?.read();
  await reader?.cancel();
  expect((await waiting)?.done).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
});

test.each<[string, Record<string, string>]>([
  ["none", {}],
  ["another scheme", { Authorization: `Basic ${TICKET}` }],
  ["capitals", { Authorization: `Bearer ${TICKET.toUpperCase()}` }],
  ["too short", { Authorization: `Bearer ${TICKET.slice(1)}` }],
  ["very long", { Authorization: `Bearer ${"a".repeat(100_000)}` }],
  ["a cookie", { Cookie: `admin_session=${TICKET}; ticket=${TICKET}` }],
  ["another header", { "X-Ticket": TICKET }],
])(
  "a ticket of the wrong form or place asks nothing: %s",
  async (_, headers) => {
    await expectNoPiece(await ask(headers, `${SITE}?ticket=${TICKET}`), 404);
    expect(h.asked).toEqual([]);
    expect(h.read).toEqual([]);
  },
);

test.each([
  ["refused", null],
  ["unanswered", new Error(`down: ${TICKET}`)],
  ["over 8 MiB", { key: "secret-key", first: 1, last: 8 * 1024 * 1024 + 1 }],
  ["backwards", { key: "secret-key", first: 3, last: 2 }],
  ["before the start", { key: "secret-key", first: -1, last: 2 }],
  ["not whole numbers", { key: "secret-key", first: 0, last: 1.5 }],
  ["not a number", { key: "secret-key", first: 0, last: Number.NaN }],
])("a ticket that is %s never reaches the bucket", async (_, answer) => {
  h.answer = answer;
  await expectNoPiece(await ask(), 404);
  expect(h.read).toEqual([]);
  expect(h.heads).toBe(0);
});

test("a piece of exactly 8 MiB is given", async () => {
  h.file = { bytes: new Uint8Array(8 * 1024 * 1024 + 1), etag: "e1" };
  h.answer = { key: "secret-key", first: 1, last: 8 * 1024 * 1024 };
  const answer = await ask();
  expect(answer.status).toBe(206);
  expect((await answer.arrayBuffer()).byteLength).toBe(8 * 1024 * 1024);
});

test("a file with another etag gives no bytes", async () => {
  h.file = { bytes: new Uint8Array(10), etag: "e2" };
  await expectNoPiece(await ask(), 412);
});

test("a file that is gone is not found", async () => {
  h.file = null;
  await expectNoPiece(await ask(), 404);
});

test.each([
  ["starts at the end", 10, 10, "e1", 0],
  ["starts at the end, for any etag", 10, 10, undefined, 0],
  ["ends past the end", 8, 10, "e1", 1],
  ["ends past the end, for any etag", 8, 10, undefined, 1],
])(
  "a piece that %s is refused whole",
  async (_, first, last, etag, dropped) => {
    h.answer = { key: "secret-key", first, last, etag };
    await expectNoPiece(await ask(), 416, { "content-range": "bytes */10" });
    expect(h.dropped).toBe(dropped);
  },
);

test("an empty file has no piece, and says its size", async () => {
  h.file = { bytes: new Uint8Array(), etag: "e0" };
  h.answer = { key: "secret-key", first: 0, last: 0 };
  await expectNoPiece(await ask(), 416, { "content-range": "bytes */0" });
});

test("an empty file the bucket does hand over has no piece either", async () => {
  vi.spyOn(RESOURCES, "get").mockResolvedValueOnce({
    size: 0,
    etag: "e0",
    httpEtag: '"e0"',
  });
  h.answer = { key: "secret-key", first: 0, last: 0 };
  await expectNoPiece(await ask(), 416, { "content-range": "bytes */0" });
});

test.each([
  ["gone", null, 404],
  ["another one", { bytes: new Uint8Array(3), etag: "e2" }, 412],
])("past the end, the file may by then be %s", async (_, file, status) => {
  h.getError = PAST_THE_END;
  h.file = file;
  await expectNoPiece(await ask(), status);
});

test("any other trouble in the bucket is a plain 503", async () => {
  h.getError = new Error("get: secret-key broke (10001)");
  await expectNoPiece(await ask(), 503);
  expect(h.heads).toBe(0);

  h.getError = PAST_THE_END;
  h.headError = new Error("head: secret-key broke (10001)");
  await expectNoPiece(await ask(), 503);
});

test("only the ticket says which piece", async () => {
  const seen = vi.spyOn(Headers.prototype, "get");
  const answer = await ask(
    {
      Authorization: `Bearer ${TICKET}`,
      Range: "bytes=0-9",
      "If-None-Match": '"e1"',
      Cookie: "admin_session=x",
    },
    `${SITE}?key=other&first=0&last=9`,
  );
  // The one header that is read, by a name that says what is in it.
  expect(seen.mock.calls).toEqual([["Authorization"]]);
  expect(answer.status).toBe(206);
  expect(await answer.text()).toBe("234");
  expect(h.asked).toEqual([["fileReads:takeReadTicket", { ticket: TICKET }]]);
});

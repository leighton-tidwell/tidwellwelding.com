import { createHash } from "node:crypto";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RESOURCE_FILES } from "../../../../../convex/lib/resources";
import { POST } from "./route";

type File = { size: number; body: ReadableStream<Uint8Array> };

const h = vi.hoisted(() => ({
  start: vi.fn(),
  finish: vi.fn(),
  pause: vi.fn(),
  files: new Map<string, string>(),
  /** Every use of the bucket, in order. */
  used: [] as string[],
  /** What the bucket does instead, by use. */
  instead: {} as Record<string, () => unknown>,
}));

vi.mock("convex/nextjs", () => ({
  fetchMutation: async (
    fn: Parameters<typeof getFunctionName>[0],
    args: unknown,
  ) =>
    getFunctionName(fn) === "onboardingCopies:start"
      ? h.start(args)
      : h.finish(args),
}));

vi.mock("node:timers/promises", async (original) => ({
  ...(await original<object>()),
  setTimeout: h.pause,
}));

const fileOf = (text: string): File => {
  const { body } = new Response(text);
  if (!body) throw new Error("No body");
  return { size: new TextEncoder().encode(text).length, body };
};

/** The bucket, in memory. What the real one does with the same condition was
 * tried by hand, on the local bucket. */
const use = async (name: string, normally: () => unknown) => {
  h.used.push(name);
  return await (h.instead[name] ?? normally)();
};
const RESOURCES = {
  get: (key: string) =>
    use(`get ${key}`, () => {
      const text = h.files.get(key);
      return text === undefined ? null : fileOf(text);
    }),
  put: (key: string, body: ReadableStream, options?: { onlyIf?: Headers }) =>
    use(`put ${key}`, async () => {
      const text = await new Response(body).text();
      const createOnly = options?.onlyIf?.get("If-None-Match") === "*";
      if (createOnly && h.files.has(key)) return null;
      h.files.set(key, text);
      return { key };
    }),
  delete: (key: string) => use(`delete ${key}`, () => h.files.delete(key)),
};
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env: { RESOURCES } }),
}));

const TOKEN = "a".repeat(64);
const SIGNED_IN = { Authorization: `Bearer ${TOKEN}` };
const FAILED = {
  result: "refused",
  message: "The video could not be copied. Start again.",
};
const PARTS = ["file", "captions", "cover"] as const;
const SOURCES = { file: "the vidéo", captions: "WEBVTT", cover: "a picture" };
const pair = (part: string) => ({ from: `key-${part}`, to: `key-${part}-2` });
const measured = (text: string) => ({
  sha256: createHash("sha256").update(text).digest("hex"),
  bytes: Buffer.byteLength(text),
});

const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
  vi.spyOn(console, level),
);
/** All that came out of the route: answers with their headers. */
let out = "";

beforeEach(() => {
  out = "";
  for (const log of logs) log.mockReset();
  h.used = [];
  h.instead = {};
  h.files = new Map(PARTS.map((part) => [pair(part).from, SOURCES[part]]));
  h.start.mockReset().mockResolvedValue({
    copyId: "copy1",
    file: pair("file"),
    captions: pair("captions"),
    cover: pair("cover"),
  });
  h.finish.mockReset().mockResolvedValue("task1");
  h.pause.mockReset();
});

// Whatever happened in a test: no key and no sign-in got out, nothing was
// deleted, and the resource's own files are as they were.
afterEach(() => {
  const said =
    out + JSON.stringify(logs.map((log) => log.mock.calls.map(String)));
  expect(said).not.toContain("key-");
  expect(said).not.toContain(TOKEN);
  expect(h.used.filter((name) => name.startsWith("delete"))).toEqual([]);
});

const send = async (
  body: unknown = { resourceId: "r1", target: { title: "Clock in" } },
  headers: Record<string, string> = SIGNED_IN,
) => {
  const answer = await POST(
    new Request("https://example.com/admin/resources/onboarding-copy", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
  const text = await answer.text();
  out += text + JSON.stringify([...answer.headers]);
  expect(answer.headers.get("Cache-Control")).toBe("no-store");
  return { status: answer.status, text };
};
const ask = async (body?: unknown) => {
  const { status, text } = await send(body);
  expect(status).toBe(200);
  return JSON.parse(text);
};
const lost = () => new TypeError(`fetch failed for ${TOKEN}, key-file-2`);

test("a video is copied with its captions and cover, and measured", async () => {
  expect(await ask()).toEqual({ result: "made", taskId: "task1" });
  for (const part of PARTS) {
    expect(h.files.get(pair(part).to)).toBe(SOURCES[part]);
    expect(h.files.get(pair(part).from)).toBe(SOURCES[part]);
  }
  expect(h.start.mock.calls).toEqual([[{ token: TOKEN, resourceId: "r1" }]]);
  expect(h.finish.mock.calls).toEqual([
    [
      {
        token: TOKEN,
        copyId: "copy1",
        resourceId: "r1",
        target: { title: "Clock in" },
        file: measured(SOURCES.file),
        captions: measured(SOURCES.captions),
        cover: measured(SOURCES.cover),
      },
    ],
  ]);
});

test("a video with nothing beside it becomes the next version", async () => {
  h.start.mockResolvedValue({ copyId: "copy1", file: pair("file") });
  const body = { resourceId: "r1", target: { taskId: "task1" } };
  expect(await ask(body)).toEqual({ result: "made", taskId: "task1" });
  expect(h.finish.mock.calls).toEqual([
    [
      {
        token: TOKEN,
        copyId: "copy1",
        ...body,
        file: measured(SOURCES.file),
      },
    ],
  ]);
  expect(h.used).toEqual(["get key-file", "put key-file-2", "get key-file-2"]);
});

test.each([
  "This video was just updated. Start again.",
  "That task was not made from this video.",
])("the server's own refusal arrives: %s", async (message) => {
  h.finish.mockRejectedValue(new ConvexError(message));
  expect(await ask()).toEqual({ result: "refused", message });
  expect(h.finish).toHaveBeenCalledTimes(1);
});

test.each(PARTS)("a %s that is there is never written over", async (part) => {
  h.files.set(pair(part).to, "the first");
  expect(await ask()).toEqual(FAILED);
  expect(h.files.get(pair(part).to)).toBe("the first");
  expect(h.finish).not.toHaveBeenCalled();
});

test.each(PARTS)("without the resource's %s nothing is made", async (part) => {
  h.files.delete(pair(part).from);
  expect(await ask()).toEqual(FAILED);
  expect(h.finish).not.toHaveBeenCalled();
  // The big one goes last, so it is not left behind for a small one's sake.
  expect(h.files.has("key-file-2")).toBe(false);
});

const broken = () => ({
  size: 9,
  body: new ReadableStream({
    pull: (stream) => stream.error(new Error("key-file-2 broke off")),
  }),
});
const fails = () => {
  throw new Error("key-file-2: internal error");
};
const { max } = RESOURCE_FILES.captions;
const tooBig = () => fileOf("x".repeat(max + 1));

test.each([
  ["breaks off on its way", "get key-file", broken],
  ["can't be stored", "put key-file-2", fails],
  ["is gone when it is read back", "get key-file-2", () => null],
  ["can't be read back", "get key-file-2", fails],
  ["breaks off when it is read back", "get key-file-2", broken],
  ["was stored empty", "get key-file-2", () => fileOf("")],
  ["is over its limit", "get key-captions", tooBig],
  ["was stored over its limit", "get key-captions-2", tooBig],
])("nothing is made of a file that %s", async (_, name, instead) => {
  h.instead[name] = instead;
  expect(await ask()).toEqual(FAILED);
  expect(h.used).toContain(name);
  expect(h.finish).not.toHaveBeenCalled();
});

test("a file over its limit is not even copied", async () => {
  h.instead["get key-captions"] = tooBig;
  await ask();
  expect(h.used).toEqual(["get key-captions"]);
});

test("the copy is measured, not the file it came from", async () => {
  h.instead["put key-file-2"] = () => h.files.set("key-file-2", "damaged");
  await ask();
  expect(h.finish.mock.calls[0]?.[0].file).toEqual(measured("damaged"));
});

test("after a lost answer only the finish is asked again", async () => {
  h.finish.mockRejectedValueOnce(lost());
  expect(await ask()).toEqual({ result: "made", taskId: "task1" });
  expect(h.finish).toHaveBeenCalledTimes(2);
  expect(h.finish.mock.calls[1]).toEqual(h.finish.mock.calls[0]);
  expect(h.start).toHaveBeenCalledTimes(1);
  expect(h.used.filter((name) => name.startsWith("put"))).toHaveLength(3);
});

test("with no answer at all, it is not known if it was made", async () => {
  h.finish.mockRejectedValue(lost());
  expect(await ask()).toEqual({ result: "unknown" });
  expect(h.finish).toHaveBeenCalledTimes(3);
  // A moment before each repeat, for a database that is only just away.
  expect(h.pause.mock.calls).toEqual([[1000], [1000]]);
});

test("a refusal after a lost answer does not say nothing was made", async () => {
  h.finish
    .mockRejectedValueOnce(lost())
    .mockRejectedValue(new ConvexError("Not signed in."));
  expect(await ask()).toEqual({ result: "unknown" });
  expect(h.finish).toHaveBeenCalledTimes(2);
});

test.each<Record<string, string>>([
  {},
  { Cookie: `tsws_files_${"b".repeat(16)}=${TOKEN}` },
  { Authorization: "Bearer guess" },
])("without a sign-in in the header nothing is asked: %o", async (headers) => {
  const answer = await send(undefined, headers);
  expect(answer).toEqual({ status: 404, text: "Not found" });
  expect(h.start).not.toHaveBeenCalled();
  expect(h.used).toEqual([]);
});

test.each([
  // A wrong sign-in, either right missing, and no such video.
  [new ConvexError("Not signed in."), "Not signed in."],
  [
    new ConvexError("You do not have access to that."),
    "You do not have access to that.",
  ],
  [
    new ConvexError("Choose a video that is still in Resources."),
    "Choose a video that is still in Resources.",
  ],
  [lost(), FAILED.message],
])("the bucket stays shut when the start fails: %s", async (error, message) => {
  h.start.mockRejectedValue(error);
  expect(await ask()).toEqual({ result: "refused", message });
  expect(h.used).toEqual([]);
  expect(h.finish).not.toHaveBeenCalled();
});

const target = { title: "Clock in" };
test.each([
  null,
  { target },
  { resourceId: "r1" },
  { resourceId: "r1", target: {} },
  { resourceId: "r1", target: { ...target, taskId: "task1" } },
  { resourceId: "r1", target: { ...target, key: "k" } },
  { resourceId: "r1", target, copyId: "copy1" },
  { resourceId: "r1", target, key: "k" },
  { resourceId: "r1", target, sha256: "0".repeat(64) },
  { resourceId: "r1", target, bytes: 5 },
  { resourceId: "r1", target, file: measured("x") },
])("a request with anything else in it is refused: %j", async (body) => {
  expect(await send(body)).toEqual({ status: 400, text: "" });
  expect(h.start).not.toHaveBeenCalled();
  expect(h.used).toEqual([]);
});

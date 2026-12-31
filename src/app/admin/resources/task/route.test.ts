import { getFunctionName } from "convex/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { tabOf } from "../server";
import { GET } from "./[id]/[part]/route";

type Args = { token: string; id: string; part: string };
type Options = {
  range: { offset: number; length: number };
  onlyIf?: { etagMatches?: string };
};

const h = vi.hoisted(() => ({
  /** What the database says about a part. */
  answer: (() => null) as (part: string) => unknown,
  asked: [] as unknown[],
  files: new Map<string, { etag: string; text: string }>(),
  reads: 0,
  /** What the bucket sends instead of the text. */
  body: null as ReadableStream | null,
  /** The bucket itself is out of order. */
  broken: false,
}));

vi.mock("convex/nextjs", () => ({
  fetchMutation: async (
    fn: Parameters<typeof getFunctionName>[0],
    args: Args,
  ) => {
    h.asked.push([getFunctionName(fn), args]);
    return h.answer(args.part);
  },
}));

/** The bucket, in memory, with R2's answers: null for no file, a file without
 * a body when the condition fails, and an error for a piece it doesn't have. */
const RESOURCES = {
  get: async (key: string, { range, onlyIf }: Options) => {
    h.reads += 1;
    if (h.broken) throw new Error(`get: ${key} broke (10001)`);
    const file = h.files.get(key);
    if (!file) return null;
    const about = { key, etag: file.etag, size: file.text.length };
    if (onlyIf?.etagMatches && onlyIf.etagMatches !== file.etag) return about;
    if (range.offset >= file.text.length) {
      throw new Error(`get: ${key} can't satisfy the range (10039)`);
    }
    const to = range.offset + range.length;
    const { body } = new Response(file.text.slice(range.offset, to));
    return { ...about, body: h.body ?? body };
  },
};
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env: { RESOURCES } }),
}));

const TOKEN = "a".repeat(64);
const TAB = tabOf(TOKEN);
const PARTS = ["file", "captions", "cover"] as const;
const TYPES = { file: "video/mp4", captions: "text/vtt", cover: "image/jpeg" };
const TEXT = "the bytes";
const log = vi.spyOn(console, "error");

beforeEach(() => {
  h.asked = [];
  h.reads = 0;
  h.body = null;
  h.broken = false;
  h.files.clear();
  for (const part of PARTS) {
    h.files.set(`key-${part}`, { etag: `etag-${part}`, text: TEXT });
  }
  h.answer = saved({});
  log.mockReset();
});

/** The answer for a file the person may open, with some of it different. */
const saved = (different: object) => (part: string) => ({
  key: `key-${part}`,
  type: TYPES[part as keyof typeof TYPES],
  name: "Gate – 9 ft",
  etag: `etag-${part}`,
  size: TEXT.length,
  ...different,
});

const open = (
  part: string,
  headers: Record<string, string> = {},
  { id = "a1", tab = TAB } = {},
) =>
  GET(
    new NextRequest(
      `https://example.com/admin/resources/task/${id}/${part}?tab=${tab}`,
      { headers: { Cookie: `tsws_files_${TAB}=${TOKEN}`, ...headers } },
    ),
    { params: Promise.resolve({ id, part }) },
  );

const expectNotFound = async (answer: Response) => {
  expect(answer.status).toBe(404);
  expect(await answer.text()).toBe("Not found");
  expect(answer.headers.get("Cache-Control")).toBe("no-store");
};

/** An error that is not the 404, with nothing about the file. */
const expectCantOpen = async (answer: Response, status: 409 | 500) => {
  expect(answer.status).toBe(status);
  expect(await answer.text()).toBe("This file can't be opened.");
  expect(Object.fromEntries(answer.headers)).toEqual({
    "cache-control": "private, no-store",
    "content-type": "text/plain;charset=UTF-8",
  });
  const why =
    status === 409 ? "a file can't be opened" : "the bucket gave an error";
  expect(log.mock.calls).toEqual([[`[onboarding] ${why}: assignment a1`]]);
};

describe.each(PARTS)("the %s of a started task", (part) => {
  test("comes whole, for nobody to keep a copy of", async () => {
    const answer = await open(part);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe(TEXT);
    expect(Object.fromEntries(answer.headers)).toEqual({
      "accept-ranges": "bytes",
      "cache-control": "private, no-store",
      "content-disposition":
        "inline; filename*=UTF-8''Gate%20%E2%80%93%209%20ft",
      "content-length": "9",
      "content-type": TYPES[part],
      "x-content-type-options": "nosniff",
    });
    expect(h.asked).toEqual([
      ["onboardingOpenFile:openFile", { token: TOKEN, id: "a1", part }],
    ]);
  });

  test.each([
    ["bytes=0-2", 206, "the", "bytes 0-2/9"],
    ["bytes=4-", 206, "bytes", "bytes 4-8/9"],
    ["bytes=4-999999", 206, "bytes", "bytes 4-8/9"],
    ["bytes=9-", 416, "", "bytes */9"],
    ["bytes=-4", 200, TEXT, null],
  ])("answers %s with %i", async (Range, status, text, range) => {
    const answer = await open(part, { Range });
    expect(answer.status).toBe(status);
    expect(await answer.text()).toBe(text);
    expect(answer.headers.get("Content-Range")).toBe(range);
  });

  describe.each([
    ["whole", {}],
    ["in a piece", { Range: "bytes=4-6" }],
    ["in its last piece", { Range: "bytes=7-" }],
  ])("asked for %s", (_, headers) => {
    test.each<[string, () => unknown]>([
      ["is gone", () => h.files.delete(`key-${part}`)],
      [
        "was changed",
        () => h.files.set(`key-${part}`, { etag: "new", text: TEXT }),
      ],
      [
        "is shorter than was saved",
        () =>
          h.files.set(`key-${part}`, {
            etag: `etag-${part}`,
            text: TEXT.slice(0, -1),
          }),
      ],
      [
        "is longer than was saved",
        () =>
          h.files.set(`key-${part}`, {
            etag: `etag-${part}`,
            text: `${TEXT} and more`,
          }),
      ],
    ])("isn't sent when it %s, or read a second time", async (_, change) => {
      change();
      await expectCantOpen(await open(part, headers), 409);
      expect(h.reads).toBe(1);
    });

    test.each([
      ["neither", { etag: null, size: null }],
      ["no etag", { etag: null }],
      ["an empty etag", { etag: "" }],
      ["no size", { size: null }],
    ])("isn't looked for with %s saved", async (_, missing) => {
      h.answer = saved(missing);
      await expectCantOpen(await open(part, headers), 409);
      expect(h.reads).toBe(0);
    });

    test("isn't sent when the bucket gives an error, or tried again", async () => {
      h.broken = true;
      await expectCantOpen(await open(part, headers), 500);
      expect(h.reads).toBe(1);
    });
  });

  test("is a bucket error for a piece that a shorter file doesn't have", async () => {
    h.files.set(`key-${part}`, { etag: `etag-${part}`, text: "the" });
    await expectCantOpen(await open(part, { Range: "bytes=4-6" }), 500);
    expect(h.reads).toBe(1);
  });

  test("is asked about again for every piece, and stops when access does", async () => {
    const piece = (from: number) => open(part, { Range: `bytes=${from}-` });
    expect((await piece(0)).status).toBe(206);
    expect((await piece(4)).status).toBe(206);
    expect(h.asked).toHaveLength(2);
    h.answer = () => null;
    await expectNotFound(await piece(4));
    expect(h.asked).toHaveLength(3);
    expect(h.reads).toBe(2);
  });
});

test("a file of another size is a 409, also when the bucket won't stop sending it", async () => {
  h.files.set("key-file", { etag: "etag-file", text: `${TEXT} and more` });
  h.body = new ReadableStream({
    cancel: () => Promise.reject(new Error("get: key-file broke (10001)")),
  });
  await expectCantOpen(await open("file"), 409);
});

test("a file that breaks off halfway doesn't say why", async () => {
  let sender: ReadableStreamDefaultController | undefined;
  h.body = new ReadableStream({
    start: (to) => {
      sender = to;
    },
  });
  const reader = (await open("file")).body?.getReader();
  sender?.enqueue(new Uint8Array([50]));
  expect((await reader?.read())?.value).toEqual(new Uint8Array([50]));
  sender?.error(new Error("get: key-file broke (10001)"));
  const why = await reader?.read().catch((error: unknown) => error);
  expect(why).toEqual(new Error("The file broke off"));
  expect((why as Error).cause).toBeUndefined();
});

test("a refusal is the same 404 whatever the reason, and isn't logged", async () => {
  const signedOut = await open("file", { Cookie: "" });
  const otherTab = await open("file", {}, { tab: tabOf("b".repeat(64)) });
  expect(h.asked).toEqual([]);
  h.answer = () => null;
  const refused = await open("secret", {}, { id: "made-up" });
  for (const answer of [signedOut, otherTab, refused]) {
    await expectNotFound(answer);
  }
  expect(h.reads).toBe(0);
  expect(log).not.toHaveBeenCalled();
});

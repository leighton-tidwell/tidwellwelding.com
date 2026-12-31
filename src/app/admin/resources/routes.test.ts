import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";
import { PART_BYTES } from "../../../../convex/lib/resources";
import { GET } from "./[id]/[part]/route";
import { tabOf } from "./server";
import { DELETE, POST as renew } from "./session/route";
import { DELETE as giveUp, PATCH, POST, PUT } from "./upload/[file]/route";

const h = vi.hoisted(() => ({
  /** What the database says, by function. */
  answers: {} as Record<string, unknown>,
  asked: [] as unknown[],
  called: [] as string[],
  files: new Map<string, Uint8Array>(),
  parts: new Map<number, Uint8Array>(),
  later: [] as (() => Promise<void>)[],
}));

const convex = vi.hoisted(
  () => async (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    h.asked.push(args);
    h.called.push(getFunctionName(fn));
    const answer = h.answers[getFunctionName(fn)];
    if (answer instanceof Error) throw answer;
    return typeof answer === "function" ? answer(args) : answer;
  },
);
vi.mock("convex/nextjs", () => ({ fetchQuery: convex, fetchMutation: convex }));

vi.mock("next/server", async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<void>) => h.later.push(work),
}));

type Piece = { range: { offset: number; length: number } };
/** The bucket, in memory. */
const RESOURCES = {
  head: async (key: string) => {
    const file = h.files.get(key);
    return file ? { size: file.length } : null;
  },
  get: async (key: string, { range }: Piece) => {
    const from = range.offset;
    const bytes = h.files.get(key)?.slice(from, from + range.length);
    return bytes ? { body: new Response(bytes).body } : null;
  },
  delete: async (keys: string | string[]) => {
    for (const key of [keys].flat()) h.files.delete(key);
  },
  createMultipartUpload: async () => ({ uploadId: "u1" }),
  resumeMultipartUpload: (key: string) => ({
    abort: async () => {
      if (h.files.has(key)) throw new Error("NoSuchUpload");
      h.parts.clear();
    },
    uploadPart: async (part: number, body: ArrayBuffer) => {
      h.parts.set(part, new Uint8Array(body));
      return { etag: `e${part}` };
    },
    complete: async (parts: { partNumber: number; etag: string }[]) => {
      const bytes = parts.flatMap(({ partNumber }) => [
        ...(h.parts.get(partNumber) ?? []),
      ]);
      h.files.set(key, new Uint8Array(bytes));
      return { size: bytes.length };
    },
  }),
};
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env: { RESOURCES } }),
}));

const TOKEN = "a".repeat(64);
const SIGNED_IN = { Authorization: `Bearer ${TOKEN}` };
const TAB = tabOf(TOKEN);
const SITE = "https://example.com/admin/resources";

beforeEach(() => {
  h.asked = [];
  h.called = [];
  h.later = [];
  h.parts.clear();
  h.files.clear();
  h.files.set("k1", new TextEncoder().encode("the video"));
  h.answers = {
    "resources:openFile": { key: "k1", type: "video/mp4", name: "Gate – 9 ft" },
    "resources:openUpload": { id: "f1", key: "k2", size: 5, uploadId: "u1" },
    "resources:beginUpload": true,
    "resources:finishUpload": true,
    "resources:looseFiles": [],
    "people:signedIn": null,
  };
});

const open = (headers: Record<string, string> = {}, part = "file", tab = TAB) =>
  GET(
    new NextRequest(`${SITE}/r1/${part}?tab=${tab}`, {
      headers: { Cookie: `tsws_files_${TAB}=${TOKEN}`, ...headers },
    }),
    { params: Promise.resolve({ id: "r1", part }) },
  );

test("a file comes whole, for nobody to keep a copy of", async () => {
  const answer = await open();
  expect(answer.status).toBe(200);
  expect(await answer.text()).toBe("the video");
  expect(Object.fromEntries(answer.headers)).toEqual({
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "content-disposition": "inline; filename*=UTF-8''Gate%20%E2%80%93%209%20ft",
    "content-length": "9",
    "content-type": "video/mp4",
    "x-content-type-options": "nosniff",
  });
  expect(h.asked).toEqual([{ token: TOKEN, id: "r1", part: "file" }]);
});

test.each([
  ["bytes=0-2", 206, "the", "bytes 0-2/9"],
  ["bytes=0-0", 206, "t", "bytes 0-0/9"],
  ["bytes=4-", 206, "video", "bytes 4-8/9"],
  ["bytes=4-999999", 206, "video", "bytes 4-8/9"],
  ["bytes=9-", 416, "", "bytes */9"],
  // These may be answered with the whole file.
  ["bytes=-4", 200, "the video", null],
  ["bytes=0-1,4-5", 200, "the video", null],
  ["bytes=5-2", 200, "the video", null],
])("a player that asks for %s gets %i", async (Range, status, text, range) => {
  const answer = await open({ Range });
  expect(answer.status).toBe(status);
  expect(await answer.text()).toBe(text);
  expect(answer.headers.get("Content-Range")).toBe(range);
});

test("a refusal is the same whatever the reason", async () => {
  const noCookie = await open({ Cookie: "" });
  const noPart = await open({}, "secret");
  const otherTab = await open({}, "file", tabOf("b".repeat(64)));
  expect(h.asked).toEqual([]);
  h.files.clear();
  const notInBucket = await open();
  h.answers["resources:openFile"] = null;
  const hidden = await open();
  for (const answer of [noCookie, noPart, otherTab, notInBucket, hidden]) {
    expect(answer.status).toBe(404);
    expect(await answer.text()).toBe("Not found");
    expect(answer.headers.get("Cache-Control")).toBe("no-store");
  }
});

const upload = (
  send: typeof POST,
  init: RequestInit = {},
  { query = "", headers = SIGNED_IN as Record<string, string> } = {},
) =>
  send(
    new Request(`${SITE}/upload/f1${query}`, {
      method: "POST",
      headers,
      ...init,
    }),
    { params: Promise.resolve({ file: "f1" }) },
  );
const part = (
  body: string | Uint8Array<ArrayBuffer>,
  number: number | string,
  says: string | null = String(body.length),
) =>
  upload(
    PUT,
    { body },
    {
      query: `?part=${number}`,
      headers: says ? { ...SIGNED_IN, "Content-Length": says } : SIGNED_IN,
    },
  );
const finish = (etags: string[]) =>
  upload(PATCH, { body: JSON.stringify({ etags }) });

test("an upload is put together where the database said", async () => {
  expect(await (await upload(POST)).json()).toEqual({});
  expect(await (await part("hello", 1)).json()).toEqual({ etag: "e1" });
  expect((await finish(["e1"])).status).toBe(200);
  expect(new TextDecoder().decode(h.files.get("k2"))).toBe("hello");
  expect(h.asked.at(-1)).toEqual({ token: TOKEN, id: "f1" });
  expect(h.called.at(-1)).toBe("resources:finishUpload");
});

test("an upload that is not as big as it said is refused, and left for its row", async () => {
  await part("hello, and more", 1);
  expect((await finish(["e1"])).status).toBe(400);
  expect([...h.files.keys()]).toEqual(["k1", "k2"]);
  expect(h.called).not.toContain("resources:finishUpload");
});

test("a part that is too big, or one too many, is not stored", async () => {
  expect((await part(new Uint8Array(PART_BYTES + 1), 1)).status).toBe(413);
  expect((await part("x", 2)).status).toBe(413);
  expect((await part("x", "nonsense")).status).toBe(400);
  expect(h.parts.size).toBe(0);
});

test("a part is refused by the size it says, before it is read", async () => {
  const read = vi.spyOn(Request.prototype, "arrayBuffer");
  for (const says of [String(PART_BYTES + 1), "lots", null]) {
    expect((await part("x", 1, says)).status).toBe(413);
  }
  expect(read).not.toHaveBeenCalled();
  // A size that is a lie does not help.
  expect((await part(new Uint8Array(PART_BYTES + 1), 1, "1")).status).toBe(413);
  expect(h.parts.size).toBe(0);
  read.mockRestore();
});

test("giving up an upload drops its parts, but no file that is whole", async () => {
  const stop = () => upload(giveUp);
  await part("hello", 1);
  expect((await stop()).status).toBe(204);
  expect(h.parts.size).toBe(0);

  await part("hello", 1);
  await finish(["e1"]);
  expect((await stop()).status).toBe(204);
  expect(h.files.has("k2")).toBe(true);
});

test("nobody sends a file without a sign-in that may", async () => {
  // A cookie is not enough: another site could make a browser send it.
  const headers = { Cookie: `tsws_files_${TAB}=${TOKEN}` };
  for (const send of [POST, PUT, PATCH, giveUp]) {
    expect((await upload(send, {}, { headers })).status).toBe(404);
  }
  expect(h.asked).toEqual([]);
  for (const answer of [null, new Error("You do not have access to that.")]) {
    h.answers["resources:openUpload"] = answer;
    expect((await upload(POST)).status).toBe(404);
    expect((await upload(giveUp)).status).toBe(404);
    expect((await part("hello", 1)).status).toBe(404);
    expect((await finish(["e1"])).status).toBe(404);
  }
  expect(h.parts.size).toBe(0);
});

test("the sign-in for files is out of reach of scripts and other sites", async () => {
  const session = async (
    send: typeof renew | typeof DELETE,
    headers: Record<string, string>,
  ) => send(new Request(`${SITE}/session`, { method: "POST", headers }));
  const answer = await session(renew, SIGNED_IN);
  expect(await answer.json()).toEqual({ tab: TAB });
  expect(TOKEN).not.toContain(TAB);
  const cookie = answer.headers.get("Set-Cookie");
  expect(cookie).toContain(
    `tsws_files_${TAB}=${TOKEN}; Path=/admin/resources;`,
  );
  expect(cookie).toContain("Max-Age=900");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=strict");
  const ended = (await session(DELETE, SIGNED_IN)).headers.get("Set-Cookie");
  expect(ended).toMatch(/Max-Age=0/);
  expect(ended?.startsWith(`tsws_files_${TAB}=;`)).toBe(true);

  for (const send of [renew, DELETE]) {
    const refused = await session(send, { Authorization: "Bearer guess" });
    expect(refused.status).toBe(404);
    expect(refused.headers.get("Set-Cookie")).toBeNull();
  }

  h.later = [];
  h.answers["people:signedIn"] = new ConvexError("Not signed in.");
  const over = await session(renew, SIGNED_IN);
  expect(over.status).toBe(404);
  expect(over.headers.get("Set-Cookie")).toBeNull();
  expect(h.later).toEqual([]);
});

test("files that nothing needs are deleted, then forgotten", async () => {
  h.files.set("k3", new Uint8Array(1));
  const due = [
    [{ id: "l1", key: "k3" }],
    [{ id: "l2", key: "already gone" }],
    [],
  ];
  h.answers["resources:looseFiles"] = () => due.shift();
  await renew(new Request(SITE, { method: "POST", headers: SIGNED_IN }));
  // The answer doesn't wait for it.
  expect(h.called).toEqual(["people:signedIn"]);
  for (const work of h.later) await work();
  expect([...h.files.keys()]).toEqual(["k1"]);
  expect(h.asked).toEqual([
    { token: TOKEN },
    { token: TOKEN, gone: [] },
    { token: TOKEN, gone: ["l1"] },
    { token: TOKEN, gone: ["l2"] },
  ]);
});

test.each([
  ["has none to delete", [], []],
  ["may not delete any", new ConvexError("Not signed in."), []],
  [
    "can't be told which",
    new Error(`Server Error for ${TOKEN}`),
    [["[resources] asking which files to delete failed"]],
  ],
])(
  "someone who %s still gets the sign-in for files",
  async (_, says, logged) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    h.answers["resources:looseFiles"] = says;
    const answer = await renew(
      new Request(SITE, { method: "POST", headers: SIGNED_IN }),
    );
    expect(answer.headers.get("Set-Cookie")).toContain(TOKEN);
    for (const work of h.later) await work();
    expect(h.called).toEqual(["people:signedIn", "resources:looseFiles"]);
    expect([...h.files.keys()]).toEqual(["k1"]);
    expect(log.mock.calls).toEqual(logged);
    log.mockRestore();
  },
);

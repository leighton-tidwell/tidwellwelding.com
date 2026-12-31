import { type FunctionReference, getFunctionName } from "convex/server";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { LOCKED_MESSAGE } from "../../../../convex/lib/onboardingLock";
import {
  everyRow,
  giveTask,
  type NewHire,
  newHire,
  readyVideo,
  setLock,
} from "../../../../convex/lock.setup";
import { person, setup, type T } from "../../../../convex/testing.setup";
import { GET } from "./[id]/[part]/route";
import { cookieName, tabOf } from "./server";
import { POST as startSession } from "./session/route";
import { GET as GET_TASK } from "./task/[id]/[part]/route";
import { DELETE, PATCH, POST, PUT } from "./upload/[file]/route";

/** The file routes for somebody whom open onboarding tasks lock, with the real
 * database functions. */

type Asked = FunctionReference<"query">;
type Told = Parameters<T["mutation"]>[0];
const h = vi.hoisted(() => ({
  t: null as unknown as T,
  said: new Map<string, unknown>(),
  /** What the bucket was asked for. */
  touched: [] as string[],
  /** What runs once an answer is sent. */
  later: [] as (() => Promise<void>)[],
}));

vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (work: () => Promise<void>) => h.later.push(work),
}));
// Each query is answered once.
vi.mock("convex/nextjs", () => ({
  fetchQuery: async (asked: Asked, args: object) => {
    const key = JSON.stringify([getFunctionName(asked), args]);
    if (!h.said.has(key)) h.said.set(key, await h.t.query(asked, args));
    return h.said.get(key);
  },
  fetchMutation: (asked: Told, args: object) => h.t.mutation(asked, args),
}));

const touch = (name: string) => h.touched.push(name);
type Range = { offset: number; length: number };
const RESOURCES = {
  head: async () => ({ size: 5 }),
  get: async (key: string, options?: { range?: Range }) => {
    touch(key);
    const { offset = 0, length = 5 } = options?.range ?? {};
    const text = "hello".slice(offset, offset + length);
    return { size: 5, body: new Response(text).body };
  },
  delete: async () => touch("delete"),
  createMultipartUpload: async () => {
    touch("createMultipartUpload");
    return { uploadId: "u1", abort: async () => {} };
  },
  resumeMultipartUpload: () => {
    touch("resumeMultipartUpload");
    return {
      uploadPart: async () => ({ etag: "e1" }),
      complete: async () => ({ size: 5 }),
      abort: async () => {},
    };
  },
};
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env: { RESOURCES } }),
}));

const SITE = "https://example.com/admin/resources";
/** Midnight in Granbury after January 15. */
const MIDNIGHT = Date.UTC(2027, 0, 16, 6);
const MINUTE = 60_000;

let me: NewHire;
let video: Id<"onboardingAssignments">;
let resource: Id<"resources">;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(MIDNIGHT - 60 * MINUTE);
  h.t = setup();
  h.said.clear();
  h.touched.length = 0;
  h.later.length = 0;
  me = await newHire(h.t, { role: "hr" });
  video = me.taskOf("6A");
  resource = await readyVideo(h.t, video);
  await h.t.run((ctx) =>
    ctx.db.patch(resource, {
      captions: `captions-${video}`,
      cover: `cover-${video}`,
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
});

const signedIn = () => ({ Authorization: `Bearer ${me.token}` });

/** Asks for the cookie, and does what comes after the answer. */
async function session() {
  const headers = signedIn();
  const answer = await startSession(
    new Request(`${SITE}/session`, { method: "POST", headers }),
  );
  for (const work of h.later.splice(0)) await work();
  const cookie = answer.headers.get("Set-Cookie")?.split(";")[0];
  return { status: answer.status, cookie: cookie ?? "" };
}

type Part = "file" | "captions" | "cover";
const PARTS: Part[] = ["file", "captions", "cover"];
const ask = (path: string, cookie: string, headers = {}) =>
  new NextRequest(`${SITE}/${path}?tab=${tabOf(me.token)}`, {
    headers: { Cookie: cookie, ...headers },
  });
const openTask = (id: string, part: Part, cookie: string, headers = {}) =>
  GET_TASK(ask(`task/${id}/${part}`, cookie, headers), {
    params: Promise.resolve({ id, part }),
  });
const openResource = (part: Part, cookie: string) =>
  GET(ask(`${resource}/${part}`, cookie), {
    params: Promise.resolve({ id: resource, part }),
  });

test("a locked person opens the files of a video they started, and no other file", async () => {
  await h.t.mutation(api.onboarding.start, {
    ...{ token: me.token, assignmentId: video },
  });
  // Also one more of their own, not started, and one of somebody else, started.
  const other = await person(h.t, "employee");
  const own = await giveTask(h.t, { userId: me.id, by: me.by }, "video");
  await readyVideo(h.t, own);
  const others = await giveTask(h.t, { userId: other.id, by: me.by }, "video", {
    startedAt: 1,
  });
  await readyVideo(h.t, others);
  // Before the lock, a normal file opens.
  const old = `${cookieName(tabOf(me.token))}=${me.token}`;
  expect((await openResource("file", old)).status).toBe(200);
  await setLock(h.t, true);

  const { status, cookie } = await session();
  expect(status).toBe(200);
  expect(cookie).toBe(old);
  h.touched.length = 0;
  for (const part of PARTS) {
    const answer = await openTask(video, part, cookie);
    expect(await answer.text()).toBe("hello");
  }
  const piece = await openTask(video, "file", cookie, { Range: "bytes=1-3" });
  expect([piece.status, await piece.text()]).toEqual([206, "ell"]);
  expect(h.touched).toHaveLength(4);

  for (const part of PARTS) {
    expect((await openResource(part, cookie)).status).toBe(404);
    expect((await openTask(own, part, cookie)).status).toBe(404);
    expect((await openTask(others, part, cookie)).status).toBe(404);
  }
  expect(h.touched).toHaveLength(4);

  // Done with everything, in the same session.
  for (const id of [video, own]) {
    await h.t.run((ctx) =>
      ctx.db.patch(id, { state: "done", ended: { by: me.id, at: 2 } }),
    );
  }
  for (const part of PARTS) {
    expect((await openResource(part, cookie)).status).toBe(200);
  }
});

test("a locked person's cookie comes without cleaning up files", async () => {
  const { token } = me;
  await h.t.run((ctx) =>
    ctx.db.insert("looseFiles", { key: "loose", deleteAt: 1 }),
  );
  await setLock(h.t, true);
  await expect(
    h.t.mutation(api.resources.looseFiles, { token, gone: [] }),
  ).rejects.toMatchObject({ data: LOCKED_MESSAGE });
  const before = await everyRow(h.t);
  expect((await session()).status).toBe(200);
  expect(h.touched).toEqual([]);
  expect(await everyRow(h.t)).toEqual(before);

  await setLock(h.t, false);
  expect((await session()).status).toBe(200);
  expect(h.touched).toEqual(["delete"]);
});

/** Lets the open video be due on the day that ends at `MIDNIGHT`. */
async function dueToday() {
  await me.account({ onboardedAt: 1 });
  await h.t.run((ctx) => ctx.db.patch(video, { dueOn: "2027-01-15" }));
  await setLock(h.t, true);
}

test("the same request for a file gets nothing more from the minute of the lock", async () => {
  await dueToday();
  const cookie = `${cookieName(tabOf(me.token))}=${me.token}`;
  vi.setSystemTime(MIDNIGHT - MINUTE);
  expect((await openResource("file", cookie)).status).toBe(200);
  h.touched.length = 0;
  vi.setSystemTime(MIDNIGHT + MINUTE);
  expect((await openResource("file", cookie)).status).toBe(404);
  expect(h.touched).toEqual([]);
});

const HANDLERS = { POST, PUT, PATCH, DELETE };
type Method = keyof typeof HANDLERS;

const upload = (method: Method, file: Id<"looseFiles">, query = "") =>
  HANDLERS[method](
    new Request(`${SITE}/upload/${file}${query}`, {
      method,
      headers: { ...signedIn(), "Content-Length": "5" },
      body: method === "PATCH" ? JSON.stringify({ etags: ["e1"] }) : "hello",
    }),
    { params: Promise.resolve({ file }) },
  );

test.each([
  { method: "POST", query: "", begun: false },
  { method: "PUT", query: "?part=1", begun: true },
  { method: "PATCH", query: "", begun: true },
  { method: "DELETE", query: "", begun: true },
] as const)(
  "$method for an upload does nothing from the minute of the lock",
  async ({ method, query, begun }) => {
    await dueToday();
    vi.setSystemTime(MIDNIGHT - MINUTE);
    const { token } = me;
    const file = await h.t.mutation(api.resources.startUpload, {
      ...{ token, what: "pdf", size: 5 },
    });
    if (begun) expect((await upload("POST", file)).status).toBe(200);
    // Looks the upload up and changes nothing: no part is named.
    expect((await upload("PUT", file)).status).toBe(begun ? 400 : 404);
    h.touched.length = 0;
    const before = await everyRow(h.t);

    vi.setSystemTime(MIDNIGHT + MINUTE);
    const answer = await upload(method, file, query).catch(() => null);
    expect(h.touched).toEqual([]);
    expect(answer?.status).toBe(404);
    expect(await everyRow(h.t)).toEqual(before);

    await setLock(h.t, false);
    expect((await upload(method, file, query)).ok).toBe(true);
  },
);

import { type FunctionReference, getFunctionName } from "convex/server";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { person, setup, type T } from "../../../../convex/testing.setup";
import { GET } from "./[id]/[part]/route";
import { cookieName, tabOf } from "./server";
import { DELETE, PATCH, POST, PUT } from "./upload/[file]/route";

/** The routes with the real database functions. Each query is answered once. */

type Asked = FunctionReference<"query">;
type Told = Parameters<T["mutation"]>[0];
const h = vi.hoisted(() => ({
  t: null as unknown as T,
  said: new Map<string, unknown>(),
  /** What the bucket was asked for. */
  touched: [] as string[],
}));

vi.mock("convex/nextjs", () => ({
  fetchQuery: async (asked: Asked, args: object) => {
    const key = JSON.stringify([getFunctionName(asked), args]);
    if (!h.said.has(key)) h.said.set(key, await h.t.query(asked, args));
    return h.said.get(key);
  },
  fetchMutation: (asked: Told, args: object) => h.t.mutation(asked, args),
}));

const touch = (name: string) => h.touched.push(name);
const RESOURCES = {
  head: async () => touch("head") && { size: 5 },
  get: async () => touch("get") && { body: new Response("hello").body },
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

const MINUTE = 60_000;
let token: string;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h.t = setup();
  ({ token } = await person(h.t, "hr"));
  // Ends before the day that an upload is waited for.
  await h.t.run(async (ctx) => {
    const session = await ctx.db.query("adminSessions").unique();
    if (!session) throw new Error("No session");
    await ctx.db.patch(session._id, { expiresAt: Date.now() + MINUTE });
  });
  h.said.clear();
  h.touched.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

const sessionEnds = () => {
  vi.setSystemTime(Date.now() + MINUTE + 1);
  h.touched.length = 0;
};
const room = () =>
  h.t.mutation(api.resources.startUpload, { token, what: "pdf", size: 5 });

test("a file needs a session that counts, each time", async () => {
  const file = await room();
  await h.t.mutation(api.resources.finishUpload, { token, id: file });
  const id = await h.t.mutation(api.resources.create, {
    token,
    kind: "pdf",
    name: "How do I clock in?",
    description: "",
    topic: "Time clock",
    credit: "",
    roles: [],
    people: [],
    file,
  });
  const tab = tabOf(token);
  const open = () =>
    GET(
      new NextRequest(
        `https://example.com/admin/resources/${id}/file?tab=${tab}`,
        { headers: { Cookie: `${cookieName(tab)}=${token}` } },
      ),
      { params: Promise.resolve({ id, part: "file" }) },
    );
  expect((await open()).status).toBe(200);
  sessionEnds();
  expect((await open()).status).toBe(404);
  expect(h.touched).toEqual([]);
});

const call = (send: typeof POST, file: Id<"looseFiles">, query = "") =>
  send(
    new Request(`https://example.com/admin/resources/upload/${file}${query}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Length": "5" },
      body: send === PATCH ? JSON.stringify({ etags: ["e1"] }) : "hello",
    }),
    { params: Promise.resolve({ file }) },
  );

test.each([
  { name: "POST", send: POST, query: "", begun: false },
  { name: "PUT", send: PUT, query: "?part=1", begun: true },
  { name: "PATCH", send: PATCH, query: "", begun: true },
  { name: "DELETE", send: DELETE, query: "", begun: true },
])(
  "$name for an upload needs a session that counts, each time",
  async ({ send, query, begun }) => {
    const file = await room();
    if (begun) expect((await call(POST, file)).status).toBe(200);
    h.said.clear();
    // Looks the upload up and changes nothing: no part is named.
    expect((await call(PUT, file)).status).toBe(begun ? 400 : 404);
    sessionEnds();
    const answer = await call(send, file, query).catch(() => null);
    expect(h.touched).toEqual([]);
    expect(answer?.status).toBe(404);
  },
);

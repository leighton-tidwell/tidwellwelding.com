import { type FunctionReference, getFunctionName } from "convex/server";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { person, setup, type T } from "../../../../../convex/testing.setup";
import { cookieName, tabOf } from "../server";
import { GET } from "./[id]/[part]/route";

/** The route with the real database functions. Each query is answered once. */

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

const RESOURCES = {
  get: async (key: string) => {
    h.touched.push(key);
    return { size: 5, body: new Response("hello").body };
  },
};
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env: { RESOURCES } }),
}));

const MINUTE = 60_000;
let me: Awaited<ReturnType<typeof person>>;
let id: Id<"onboardingAssignments">;
let key: string;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  h.t = setup();
  h.said.clear();
  h.touched.length = 0;
  me = await person(h.t, "hr");
  const { token } = me;
  const file = await h.t.mutation(api.resources.startUpload, {
    token,
    what: "video",
    size: 5,
  });
  await h.t.mutation(api.resources.finishUpload, { token, id: file });
  await h.t.mutation(api.resources.create, {
    token,
    kind: "video",
    name: "How do I clock in?",
    description: "",
    topic: "Time clock",
    credit: "",
    roles: [],
    people: [],
    seconds: 57,
    file,
  });
  // By hand: a video can't be given yet, and no real file is there to read.
  await h.t.run(async (ctx) => {
    const task = await ctx.db.query("onboardingTasks").unique();
    const version = await ctx.db.query("onboardingVersions").unique();
    const session = await ctx.db.query("adminSessions").unique();
    if (!task || !version?.file || !session) throw new Error("No task");
    ({ key } = version.file);
    await ctx.db.insert("onboardingFiles", {
      key,
      state: "ready",
      etag: "0a1b",
      size: 5,
      lengthMs: 57_000,
    });
    id = await ctx.db.insert("onboardingAssignments", {
      userId: me.id,
      taskId: task._id,
      versionId: version._id,
      kind: "video",
      order: 1,
      assignedBy: me.id,
      assignedAt: 1,
      startedAt: 2,
      state: "open",
    });
    await ctx.db.patch(session._id, { expiresAt: Date.now() + MINUTE });
  });
});
afterEach(() => {
  vi.useRealTimers();
});

const open = (asked: string = id) => {
  const tab = tabOf(me.token);
  return GET(
    new NextRequest(
      `https://example.com/admin/resources/task/${asked}/file?tab=${tab}`,
      { headers: { Cookie: `${cookieName(tab)}=${me.token}` } },
    ),
    { params: Promise.resolve({ id: asked, part: "file" }) },
  );
};

test.each<[string, () => unknown]>([
  ["the session ends", () => vi.setSystemTime(Date.now() + MINUTE + 1)],
  [
    "the task is waived",
    () =>
      h.t.run((ctx) =>
        ctx.db.patch(id, {
          state: "waived",
          ended: { by: me.id, at: 3, reason: "x" },
        }),
      ),
  ],
])("the same request gets nothing more once %s", async (_, change) => {
  const before = await open();
  expect(before.status).toBe(200);
  expect(await before.text()).toBe("hello");
  expect(h.touched).toEqual([key]);
  await change();
  expect((await open()).status).toBe(404);
  expect(h.touched).toEqual([key]);
});

test("an ID that is far too long gets the 404 too", async () => {
  expect((await open("a".repeat(5000))).status).toBe(404);
  expect(h.touched).toEqual([]);
});

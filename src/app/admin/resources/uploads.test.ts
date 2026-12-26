import { beforeEach, expect, test, vi } from "vitest";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { person, setup, type T } from "../../../../convex/testing.setup";
import { POST as openScreen } from "./session/route";
import { DELETE, PATCH, POST, PUT } from "./upload/[file]/route";

/** The routes with the real database functions, and a bucket that keeps parts
 * for each upload id and lets each id finish once, as R2 does. */

type Asked = Parameters<T["query"]>[0];
type Told = Parameters<T["mutation"]>[0];
type Upload = { key: string; parts: Map<string, string> };
const h = vi.hoisted(() => ({
  t: null as unknown as T,
  files: new Map<string, string>(),
  uploads: new Map<string, Upload>(),
  ids: [] as string[],
  later: [] as (() => Promise<void>)[],
  /** Holds the next finish until told. */
  slow: null as null | {
    when: "before" | "after";
    reached: () => void;
    until: Promise<void>;
  },
  /** What stopping an upload fails with, if it does. */
  abortFails: "",
  /** Whether a finished upload can be stopped too, without an error. */
  abortsFinished: false,
  /** The uploads that were asked to stop. */
  stops: [] as string[],
  deleteFails: false,
}));

vi.mock("convex/nextjs", () => ({
  fetchQuery: (asked: Asked, args: object) => h.t.query(asked, args),
  fetchMutation: (asked: Told, args: object) => h.t.mutation(asked, args),
}));
vi.mock("next/server", async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<void>) => h.later.push(work),
}));

const take = (id: string) => {
  const upload = h.uploads.get(id);
  if (!upload) throw new Error("The upload does not exist. (10024)");
  return upload;
};
const resume = (key: string, uploadId: string) => ({
  uploadId,
  uploadPart: async (part: number, body: ArrayBuffer) => {
    const text = new TextDecoder().decode(body);
    take(uploadId).parts.set(`${part} ${text}`, text);
    return { etag: text };
  },
  complete: async (parts: { partNumber: number; etag: string }[]) => {
    const { slow } = h;
    h.slow = null;
    if (slow?.when === "before") {
      slow.reached();
      await slow.until;
    }
    const sent = take(uploadId).parts;
    const body = parts.map((p) => sent.get(`${p.partNumber} ${p.etag}`));
    h.uploads.delete(uploadId);
    h.files.set(key, body.join(""));
    if (slow?.when === "after") {
      slow.reached();
      await slow.until;
    }
    return { size: body.join("").length };
  },
  abort: async () => {
    h.stops.push(uploadId);
    if (h.abortFails) throw new Error(h.abortFails);
    if (!h.abortsFinished) take(uploadId);
    h.uploads.delete(uploadId);
  },
});
const RESOURCES = {
  createMultipartUpload: async (key: string) => {
    const id = `u${h.ids.length + 1}`;
    h.ids.push(id);
    h.uploads.set(id, { key, parts: new Map() });
    return resume(key, id);
  },
  resumeMultipartUpload: resume,
  delete: async (keys: string | string[]) => {
    if (h.deleteFails) throw new Error("We encountered an error. (10001)");
    for (const key of [keys].flat()) h.files.delete(key);
  },
};
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env: { RESOURCES } }),
}));

let token: string;
beforeEach(async () => {
  Object.assign(h, { t: setup(), ids: [], later: [], slow: null, stops: [] });
  Object.assign(h, { abortFails: "", abortsFinished: false });
  h.deleteFails = false;
  h.files.clear();
  h.uploads.clear();
  ({ token } = await person(h.t, "hr"));
});

type File = Id<"looseFiles">;
const room = () =>
  h.t.mutation(api.resources.startUpload, { token, what: "pdf", size: 5 });
const row = (id: File) => h.t.run((ctx) => ctx.db.get(id));
const keyOf = async (id: File) => (await row(id))?.key ?? "";
const WEEK = 7 * 24 * 60 * 60 * 1000;
/** A day later, as far as this file goes, or longer. */
const runOut = (id: File, ago = 0) =>
  h.t.run((ctx) => ctx.db.patch(id, { deleteAt: Date.now() - ago }));
const save = (file: File) =>
  h.t.mutation(api.resources.create, {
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
const sayItArrived = (id: File) =>
  h.t.mutation(api.resources.finishUpload, { token, id });

const call = (send: typeof POST, file: File, query = "", body?: string) =>
  send(
    new Request(`https://example.com/admin/resources/upload/${file}${query}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Length": String(body?.length),
      },
      body,
    }),
    { params: Promise.resolve({ file }) },
  );
// Both send an upload id, as a page that was open during the update does.
const part = (file: File, uploadId: string, text: string) =>
  call(PUT, file, `?uploadId=${uploadId}&part=1`, text);
const finish = (file: File, uploadId: string, text: string) =>
  call(PATCH, file, "", JSON.stringify({ uploadId, etags: [text] }));
/** A finish that waits for `go`. */
async function slowly(when: "before" | "after", file: File, text: string) {
  let go = () => {};
  const until = new Promise<void>((done) => {
    go = done;
  });
  const reached = new Promise<void>((done) => {
    h.slow = { when, reached: done, until };
  });
  const answer = finish(file, "u1", text).catch((error: Error) => error);
  await reached;
  return { go, answer };
}
/** Opening a Resources screen, which deletes the files that nothing needs. */
async function cleanUp() {
  const headers = { Authorization: `Bearer ${token}` };
  await openScreen(new Request("https://example.com", { headers }));
  for (const work of h.later.splice(0)) await work();
}

test("one upload for each file: a second is refused", async () => {
  const file = await room();
  expect(await (await call(POST, file)).text()).toBe("{}");
  expect((await call(POST, file)).status).toBe(400);
  expect(h.ids).toEqual(["u1", "u2"]);
  expect([...h.uploads.keys()]).toEqual(["u1"]);

  const begin = { token, id: file, uploadId: "mine" };
  expect(await h.t.mutation(api.resources.beginUpload, begin)).toBe(false);
  expect((await row(file))?.uploadId).toBe("u1");
});

test("one upload for each file, sent from two pages", async () => {
  const file = await room();
  const key = await keyOf(file);
  await call(POST, file);
  await call(POST, file);
  await part(file, "u1", "AAAAA");
  await part(file, "u2", "BBBBB");
  const late = await slowly("before", file, "AAAAA");
  expect((await finish(file, "u2", "BBBBB")).status).toBe(200);
  await save(file);
  late.go();
  await late.answer;
  expect(h.files.get(key)).toBe("BBBBB");
});

test("one upload for each file, saved before the last answer", async () => {
  const file = await room();
  const key = await keyOf(file);
  await call(POST, file);
  await part(file, "u1", "AAAAA");
  const late = await slowly("after", file, "AAAAA");
  await sayItArrived(file);
  await save(file);
  late.go();
  expect(await late.answer).toMatchObject({ status: 400 });
  expect(h.files.get(key)).toBe("AAAAA");
});

test("one upload for each file, saved with another size", async () => {
  const file = await room();
  const key = await keyOf(file);
  await call(POST, file);
  await part(file, "u1", "AAAAA, and more");
  const late = await slowly("after", file, "AAAAA, and more");
  await sayItArrived(file);
  await save(file);
  late.go();
  expect(await late.answer).toMatchObject({ status: 400 });
  expect(h.files.get(key)).toBe("AAAAA, and more");
});

test("one upload for each file, with a row that runs out", async () => {
  const file = await room();
  await call(POST, file);
  await part(file, "u1", "AAAAA");
  const late = await slowly("before", file, "AAAAA");
  await runOut(file);
  await cleanUp();
  expect(await row(file)).toBeNull();
  late.go();
  expect(await late.answer).toBeInstanceOf(Error);
  expect(h.files.size).toBe(0);
});

test("a page that was open during the update can still upload a file", async () => {
  const file = await room();
  await call(POST, file);
  // What such a page makes of an answer without an id.
  await part(file, "undefined", "AAAAA");
  const body = JSON.stringify({ etags: ["AAAAA"] });
  expect((await call(PATCH, file, "", body)).status).toBe(200);
  await save(file);
  expect([...h.files.values()]).toEqual(["AAAAA"]);
});

test("a file whose upload can't be stopped waits for the next time, and holds up no other", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const stuck = await room();
  const key = await keyOf(stuck);
  await call(POST, stuck);
  await runOut(stuck);
  h.files.set(key, "AAAAA");
  for (const [message, code] of [
    [`We encountered an error with ${key}. (10001)`, "10001"],
    [`Network connection lost: ${key}`, "unknown"],
  ] as const) {
    const whole = await room();
    h.files.set(await keyOf(whole), "BBBBB");
    await runOut(whole);
    h.abortFails = message;
    await cleanUp();
    expect([...h.files.keys()]).toEqual([key]);
    expect(await row(whole)).toBeNull();
    expect((await row(stuck))?.uploadId).toBe("u1");
    expect(log.mock.calls).toEqual([
      [`[resources] stopping an upload failed: code ${code}, row ${stuck}`],
    ]);
    log.mockClear();
  }

  h.abortFails = "";
  await cleanUp();
  expect(h.uploads.size).toBe(0);
  expect(h.files.size).toBe(0);
  expect(await row(stuck)).toBeNull();
  expect(log).not.toHaveBeenCalled();
});

test("files whose upload can't be stopped hold up later ones for a week at most", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const ids = Array.from({ length: 100 }, (_, index) => `u${index}`);
  const stuck = await h.t.run((ctx) =>
    Promise.all(
      ids.map((uploadId) =>
        ctx.db.insert("looseFiles", {
          key: `key of ${uploadId}`,
          upload: { what: "pdf", size: 5 },
          uploadId,
          deleteAt: Date.now() - 1000,
        }),
      ),
    ),
  );
  const later = await room();
  h.files.set(await keyOf(later), "AAAAA");
  await runOut(later);
  h.abortFails = "We encountered an error. (10001)";
  await cleanUp();
  expect(h.stops).toEqual(ids);
  expect(log).toHaveBeenCalledTimes(100);
  expect(h.files.size).toBe(1);

  for (const id of stuck) await runOut(id, WEEK);
  await cleanUp();
  expect(h.stops).toHaveLength(100);
  expect(log).toHaveBeenCalledTimes(100);
  expect(h.files.size).toBe(0);
  expect(await h.t.run((ctx) => ctx.db.query("looseFiles").collect())).toEqual(
    [],
  );
});

test.each([
  ["says that it is over", false],
  ["stops it again", true],
])(
  "a finished file that no form took is deleted when the bucket %s",
  async (_, abortsFinished) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    h.abortsFinished = abortsFinished;
    const file = await room();
    await call(POST, file);
    await part(file, "u1", "AAAAA");
    expect((await finish(file, "u1", "AAAAA")).status).toBe(200);
    await runOut(file);
    expect(h.files.size).toBe(1);
    await cleanUp();
    expect(h.stops).toEqual(["u1"]);
    expect(h.files.size).toBe(0);
    expect(await row(file)).toBeNull();
    expect(log).not.toHaveBeenCalled();
  },
);

test("a file that can't be deleted keeps its row, also after a week", async () => {
  const file = await room();
  await call(POST, file);
  h.files.set(await keyOf(file), "AAAAA");
  h.deleteFails = true;
  for (const ago of [0, WEEK]) {
    await runOut(file, ago);
    await expect(cleanUp()).rejects.toThrow();
    expect((await row(file))?.uploadId).toBe("u1");
    expect(h.files.size).toBe(1);
  }
});

test("a file that is still waited for keeps its upload when others are deleted", async () => {
  const [file, old] = [await room(), await room()];
  await call(POST, file);
  await part(file, "u1", "AAAAA");
  await runOut(old);
  await cleanUp();
  expect(await row(old)).toBeNull();
  expect(h.stops).toEqual([]);
  expect((await row(file))?.uploadId).toBe("u1");
  expect((await finish(file, "u1", "AAAAA")).status).toBe(200);
  await save(file);
  expect([...h.files.values()]).toEqual(["AAAAA"]);
});

test("an upload whose id was not kept is not found", async () => {
  const file = await room();
  const { uploadId } = await RESOURCES.createMultipartUpload(await keyOf(file));
  expect((await part(file, uploadId, "AAAAA")).status).toBe(404);
  expect((await finish(file, uploadId, "AAAAA")).status).toBe(404);
  expect((await call(DELETE, file, "?uploadId=u1")).status).toBe(404);
  expect(h.uploads.get("u1")?.parts.size).toBe(0);
  expect(h.files.size).toBe(0);
});

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { isTypedName } from "./lib/resources";
import { person, setup, type T } from "./testing.setup";

const HOUR = 3_600_000;

type Person = Awaited<ReturnType<typeof person>>;

let t: T;
let hr: Person;
let manager: Person;
let worker: Person;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("CONVEX_SITE_URL", "https://files.example.com");
  t = setup();
  hr = await person(t, "hr");
  manager = await person(t, "manager");
  worker = await person(t, "employee");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** An upload, with what storage writes down about it. */
const upload = (type: string, text = "x") =>
  t.run((ctx) => ctx.storage.store(new Blob([text], { type })));
const stored = () =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_storage").collect()).map((f) => f._id),
  );
const audits = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("auditLog").collect()).filter((row) =>
      row.action.startsWith("resource."),
    ),
  );

const FORM = {
  name: "How do I clock in and out?",
  description: "",
  topic: "Time clock" as const,
  credit: "",
  roles: [],
  people: [],
};
const link = (
  form: Partial<{
    name: string;
    url: string;
    roles: ("employee" | "manager" | "hr")[];
    people: Id<"adminUsers">[];
  }> = {},
) =>
  t.mutation(api.resources.create, {
    token: hr.token,
    kind: "link",
    ...FORM,
    url: "https://example.com/clock",
    ...form,
  });
const video = async (
  form: { roles?: "employee"[]; description?: string; credit?: string } = {},
) => {
  const files = {
    file: await upload("video/mp4", "the video"),
    captions: await upload("text/vtt", "WEBVTT"),
  };
  const id = await t.mutation(api.resources.create, {
    token: hr.token,
    kind: "video",
    ...FORM,
    ...files,
    seconds: 56.7,
    ...form,
  });
  return { id, ...files };
};

const namesFor = async ({ token }: Person) =>
  (await t.query(api.resources.list, { token })).rows.map(({ name }) => name);
const meSees = async ({ token }: Person) =>
  (await t.query(api.people.me, { token }))?.seesResources;

test("a person sees a resource through their role, their name, or not at all", async () => {
  await link({ name: "For the crew", roles: ["employee"] });
  await link({ name: "For one manager", people: [manager.id] });
  const hidden = await link({ name: "For nobody" });

  expect(await namesFor(worker)).toEqual(["For the crew"]);
  expect(await namesFor(manager)).toEqual(["For one manager"]);
  expect(await namesFor(hr)).toEqual([
    "For nobody",
    "For one manager",
    "For the crew",
  ]);

  // Hidden reads the same as never there.
  const get = (id: string) =>
    t.query(api.resources.get, { token: worker.token, id });
  expect(await get(hidden)).toBeNull();
  expect(await get("nonsense")).toBeNull();
});

test("who a resource is shared with is told only to those who look after them", async () => {
  const id = await link({ roles: ["employee"], people: [manager.id] });
  const { rows } = await t.query(api.resources.list, { token: worker.token });
  expect(rows[0]?.sharedWith).toBeNull();
  const page = await t.query(api.resources.get, { token: worker.token, id });
  expect(page?.manage).toBeNull();
  const theirs = await t.query(api.resources.get, { token: hr.token, id });
  expect(theirs?.manage?.sharedWith).toEqual({
    roles: ["Employees"],
    people: ["manager"],
  });
});

test("the screen is there only for someone it has something for", async () => {
  expect(await meSees(hr)).toBe(true);
  expect(await meSees(worker)).toBe(false);
  await link({ people: [worker.id] });
  expect(await meSees(worker)).toBe(true);
  expect(await meSees(manager)).toBe(false);
});

test("only those who look after resources can add, change or delete one", async () => {
  const id = await link({ roles: ["employee", "manager"] });
  for (const { token } of [worker, manager]) {
    const refused = "You do not have access to that.";
    const url = "https://example.com";
    await expect(
      t.mutation(api.resources.create, { token, kind: "link", ...FORM, url }),
    ).rejects.toThrow(refused);
    await expect(
      t.mutation(api.resources.update, { token, id, seen: 0, ...FORM, url }),
    ).rejects.toThrow(refused);
    await expect(
      t.mutation(api.resources.remove, { token, id, typedName: FORM.name }),
    ).rejects.toThrow(refused);
    await expect(t.query(api.resources.people, { token })).rejects.toThrow(
      refused,
    );
    await expect(
      t.mutation(api.resources.uploadUrl, { token }),
    ).rejects.toThrow(refused);
  }
});

test("people who see everything anyway are not offered to share with", async () => {
  await person(t, "owner");
  const offered = await t.query(api.resources.people, { token: hr.token });
  expect(offered.map(({ role }) => role)).toEqual(["employee", "manager"]);
});

test("someone deactivated is not offered, but is still shown where they are listed", async () => {
  const id = await link({ people: [worker.id, manager.id] });
  await t.run(async (ctx) => {
    await ctx.db.patch(worker.id, { status: "deactivated" });
    await ctx.db.patch(manager.id, { role: "hr" });
  });
  expect(await t.query(api.resources.people, { token: hr.token })).toEqual([]);
  const page = await t.query(api.resources.get, { token: hr.token, id });
  expect(page?.manage?.people).toEqual([
    { id: worker.id, name: "employee", role: "employee", deactivated: true },
    { id: manager.id, name: "manager", role: "hr", deactivated: false },
  ]);
  expect(page?.manage?.sharedWith.people).toEqual([
    "employee (deactivated)",
    "manager",
  ]);
});

test("people without a name are told apart by their sign-in email", async () => {
  const id = await link({ people: [worker.id] });
  const user = await t.run(async (ctx) => {
    await ctx.db.patch(worker.id, { name: undefined });
    return await ctx.db.get(worker.id);
  });
  const name = `Unnamed employee (${user?.email})`;
  const offered = await t.query(api.resources.people, { token: hr.token });
  expect(offered.map((one) => one.name)).toContain(name);
  const page = await t.query(api.resources.get, { token: hr.token, id });
  expect(page?.manage?.people[0]?.name).toBe(name);
  expect(page?.manage?.sharedWith.people).toEqual([name]);
});

test("the sign-in email is left out for someone who can't see staff accounts", async () => {
  const id = await link({ people: [worker.id] });
  await t.run(async (ctx) => {
    await ctx.db.patch(worker.id, { name: undefined });
    await ctx.db.insert("permissionOverrides", {
      userId: manager.id,
      permission: "resources.manage",
      effect: "grant",
      reason: "test",
      grantedBy: manager.id,
      createdAt: Date.now(),
    });
  });
  const { token } = manager;
  const seen = [
    await t.query(api.resources.people, { token }),
    await t.query(api.resources.get, { token, id }),
  ];
  for (const one of seen) {
    expect(JSON.stringify(one)).toContain("Unnamed employee");
    expect(JSON.stringify(one)).not.toContain("@");
  }
});

test("nobody can use the public quote form on the files of a resource", async () => {
  const { id, file, captions } = await video({ roles: ["employee"] });
  const page = await t.query(api.resources.get, { token: worker.token, id });
  for (const secret of [file, captions]) {
    expect(JSON.stringify(page)).not.toContain(secret);
  }
  const sessionId = "session-for-the-quote-form";
  const submit = () =>
    t.action(api.quotes.submitQuote, {
      name: "Dana Whitfield",
      phone: "555-555-0101",
      job: { type: "Repair", desc: "Dock rail" },
      slot: "Morning",
      sessionId,
      files: [{ storageId: file, name: "weld.mp4" }],
    });
  // Refused before it gets to the files: they would be thrown away.
  await expect(submit()).rejects.toThrow("Verification failed");
  await t.run((ctx) =>
    ctx.db.insert("verifiedSessions", {
      sessionId,
      expiresAt: Date.now() + HOUR,
    }),
  );
  await expect(submit()).rejects.toThrow("A file did not upload");
  expect(await stored()).toEqual([file, captions]);
  expect(await t.run((ctx) => ctx.db.query("quoteRequests").collect())).toEqual(
    [],
  );
});

test("a link opens only over https", async () => {
  for (const url of [
    "javascript:alert(1)",
    "http://example.com",
    "https://user:pass@example.com",
    "",
  ]) {
    await expect(link({ url })).rejects.toThrow("Enter a web address");
  }
  const id = await link({ url: "example.com/how" });
  const page = await t.query(api.resources.get, { token: hr.token, id });
  expect(page?.url).toBe("https://example.com/how");
});

test("a resource takes no file that is another record's, old, or of the wrong type", async () => {
  const add = (file: Id<"_storage">) =>
    t.mutation(api.resources.create, {
      token: hr.token,
      kind: "pdf",
      ...FORM,
      file,
    });
  const held = await upload("application/pdf");
  await t.run((ctx) =>
    ctx.db.insert("quoteRequests", {
      requestId: "Q-26-1001",
      name: "Dana Whitfield",
      phone: "555-0101",
      job: { type: "Repair", desc: "Dock rail" },
      slot: "Morning",
      status: "new",
      createdAt: Date.now(),
      files: [{ storageId: held, name: "a.pdf", contentType: "", size: 1 }],
    }),
  );
  await expect(add(held)).rejects.toThrow("Choose the file again");
  await expect(add(await upload("text/html"))).rejects.toThrow("Choose a PDF");
  const old = await upload("application/pdf");
  vi.setSystemTime(Date.now() + 25 * HOUR);
  const { token } = await t
    .mutation(api.auth.login, {
      email: "hr@example.com",
      password: "a-long-enough-password",
    })
    .then((result) =>
      result.ok && result.token ? { token: result.token } : hr,
    );
  hr = { ...hr, token };
  await expect(add(old)).rejects.toThrow("Choose the file again");
});

test("a change made over somebody else's is refused, and a replaced file is deleted", async () => {
  const { id, file, captions } = await video();
  const page = () => t.query(api.resources.get, { token: hr.token, id });
  const before = (await page())?.files;
  const seen = (await page())?.manage?.updatedAt ?? 0;
  const save = (form: object) =>
    t.mutation(api.resources.update, {
      token: hr.token,
      id,
      seen,
      ...FORM,
      ...form,
    });

  vi.setSystemTime(Date.now() + 1000);
  const next = await upload("video/mp4", "a better one");
  await save({ file: next, seconds: 30 });
  expect(await stored()).not.toContain(file);
  expect(await stored()).toEqual(expect.arrayContaining([next, captions]));
  expect(await page()).toMatchObject({ seconds: 30, hasCaptions: true });
  // The page of someone watching takes this for a sign to load it again.
  expect((await page())?.files).not.toBe(before);

  await expect(save({ name: "Mine" })).rejects.toThrow(
    "Someone else has just changed this resource",
  );
});

test("deleting takes the name, removes the files, and says who did it", async () => {
  const { id, file, captions } = await video({ roles: ["employee"] });
  const remove = (typedName: string) =>
    t.mutation(api.resources.remove, { token: hr.token, id, typedName });

  await expect(remove("How do I clock in")).rejects.toThrow("Not deleted");
  expect(await stored()).toEqual([file, captions]);

  await remove(" how do i CLOCK in and out? ");
  expect(await stored()).toEqual([]);
  expect(await t.query(api.resources.get, { token: hr.token, id })).toBeNull();
  expect((await audits()).at(-1)).toMatchObject({
    actorId: hr.id,
    action: "resource.deleted",
    recordId: id,
    before: { name: FORM.name, roles: ["employee"] },
  });
});

test("captions that are taken off are deleted, and the video stays", async () => {
  const { id, file } = await video({
    description: "At the kiosk",
    credit: "Us",
  });
  const page = () => t.query(api.resources.get, { token: hr.token, id });
  const seen = (await page())?.manage?.updatedAt ?? 0;
  await t.mutation(api.resources.update, {
    token: hr.token,
    id,
    seen,
    ...FORM,
    captions: null,
  });
  expect(await stored()).toEqual([file]);
  expect((await page())?.hasCaptions).toBe(false);
  // What was there before can be read back.
  const [created, updated] = await audits();
  const was = { description: "At the kiosk", credit: "Us", file };
  expect(created?.after).toMatchObject({ ...was, kind: "video" });
  expect(updated?.before).toMatchObject({
    ...was,
    captions: expect.any(String),
  });
  expect(updated?.after).not.toHaveProperty("captions");
});

test("a file that is already gone stops neither a replacement nor a delete", async () => {
  const { id, file, captions } = await video();
  await t.run((ctx) => ctx.storage.delete(file));
  const page = await t.query(api.resources.get, { token: hr.token, id });
  const next = await upload("video/mp4", "a better one");
  await t.mutation(api.resources.update, {
    token: hr.token,
    id,
    seen: page?.manage?.updatedAt ?? 0,
    ...FORM,
    file: next,
  });
  expect(await stored()).toEqual([captions, next]);
  await t.run((ctx) => ctx.storage.delete(captions));
  await t.mutation(api.resources.remove, {
    token: hr.token,
    id,
    typedName: FORM.name,
  });
  expect(await stored()).toEqual([]);
});

test("a typed name matches however the keyboard writes it", () => {
  const name = "What’s the “big” café gate – 9 ft?";
  for (const typed of [
    name,
    `What's the "big" café gate - 9 ft?`,
    "what‘s  the „big‟ cafe\u0301 gate -- 9\u00a0ft? ",
  ]) {
    expect(isTypedName(typed, name)).toBe(true);
  }
  for (const typed of ["", "Whats the big café gate 9 ft?"]) {
    expect(isTypedName(typed, name)).toBe(false);
  }
});

/** Opens a file's address as a browser does. */
async function open(who: Person, path: string, headers = {}) {
  const { pass, site } = await t.mutation(api.resources.openFiles, {
    token: who.token,
  });
  expect(site).toBe("https://files.example.com");
  return await t.fetch(`/resources/${path}?pass=${pass}`, { headers });
}

test("a file opens only for someone who can see its resource", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    asked.push(new Headers(init.headers).get("Range") ?? "all");
    return new Response("the", {
      status: 206,
      headers: {
        "Content-Type": "text/html",
        "Content-Range": "bytes 0-2/9",
        "Content-Length": "3",
      },
    });
  });
  const { id } = await video({ roles: ["employee"] });

  const seen = await open(worker, `${id}/file`, { Range: "bytes=0-2" });
  expect(seen.status).toBe(206);
  expect(await seen.text()).toBe("the");
  expect(seen.headers.get("Content-Range")).toBe("bytes 0-2/9");
  // Never what the upload called itself.
  expect(seen.headers.get("Content-Type")).toBe("video/mp4");
  expect(seen.headers.get("X-Content-Type-Options")).toBe("nosniff");
  // Captions load from the admin's address only with this.
  expect(seen.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(asked).toEqual(["bytes=0-2"]);

  for (const path of [`${id}/file`, "nonsense/file"]) {
    expect((await open(manager, path)).status).toBe(404);
  }
  for (const path of [`${id}/cover`, `${id}/file/more`]) {
    expect((await open(worker, path)).status).toBe(404);
  }
  expect((await t.fetch(`/resources/${id}/file?pass=guess`)).status).toBe(404);
  expect((await t.fetch(`/resources/${id}/file`)).status).toBe(404);
  expect(asked).toHaveLength(1);
});

test("a player that asks past the end of a video is told so", async () => {
  // Storage answers this with an error of its own.
  vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
  const { id } = await video({ roles: ["employee"] });
  for (const Range of ["bytes=9-", "bytes=50-"]) {
    const answer = await open(worker, `${id}/file`, { Range });
    expect(answer.status).toBe(416);
    expect(answer.headers.get("Content-Range")).toBe("bytes */9");
  }
});

test("a piece that ends past the last byte ends at it", async () => {
  // Storage repeats back whatever end it was asked for.
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    const asked = new Headers(init.headers).get("Range")?.slice(6);
    return new Response("the video", {
      status: 206,
      headers: { "Content-Range": `bytes ${asked}/9` },
    });
  });
  const { id } = await video({ roles: ["employee"] });
  for (const Range of ["bytes=0-999999", "bytes=0-"]) {
    const answer = await open(worker, `${id}/file`, { Range });
    expect(answer.headers.get("Content-Range")).toBe("bytes 0-8/9");
  }
});

test("a piece that storage can't give is answered with the whole file", async () => {
  const asked: (string | null)[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    asked.push(new Headers(init.headers).get("Range"));
    return new Response("the video");
  });
  const { id } = await video({ roles: ["employee"] });
  for (const Range of ["bytes=-4", "bytes=0-1,4-5", "bytes=5-2"]) {
    const answer = await open(worker, `${id}/file`, { Range });
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe("the video");
  }
  expect(asked).toEqual([null, null, null]);
});

test("an open page keeps the same address working past the hour", async () => {
  vi.stubGlobal("fetch", async () => new Response("the video"));
  const { id } = await video({ roles: ["employee"] });
  const passOf = async () =>
    (await t.mutation(api.resources.openFiles, { token: worker.token })).pass;
  const start = Date.now();
  const first = await passOf();
  vi.setSystemTime(start + 40 * 60_000);
  expect(await passOf()).toBe(first);
  vi.setSystemTime(start + 70 * 60_000);
  const answer = await t.fetch(`/resources/${id}/file?pass=${first}`);
  expect(answer.status).toBe(200);
});

test("a file's address stops working after an hour, and when its person signs out", async () => {
  vi.stubGlobal("fetch", async () => new Response("the video"));
  const { id } = await video({ roles: ["employee"] });
  const passOf = async () =>
    (await t.mutation(api.resources.openFiles, { token: worker.token })).pass;
  const status = async (pass: string) =>
    (await t.fetch(`/resources/${id}/file?pass=${pass}`)).status;

  const first = await passOf();
  expect(await status(first)).toBe(200);
  vi.setSystemTime(Date.now() + HOUR + 1000);
  expect(await status(first)).toBe(404);

  const second = await passOf();
  expect(second).not.toBe(first);
  expect(await status(second)).toBe(200);
  await t.mutation(api.auth.logout, { token: worker.token });
  expect(await status(second)).toBe(404);
});

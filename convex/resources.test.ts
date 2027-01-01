import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ResourceFile } from "./lib/resources";
import { isTypedName } from "./lib/resources";
import { person, setup, type T } from "./testing.setup";

type Person = Awaited<ReturnType<typeof person>>;

let t: T;
let hr: Person;
let manager: Person;
let worker: Person;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  t = setup();
  hr = await person(t, "hr");
  manager = await person(t, "manager");
  worker = await person(t, "employee");
});
afterEach(() => {
  vi.useRealTimers();
});

const room = (what: ResourceFile, size = 9) =>
  t.mutation(api.resources.startUpload, { token: hr.token, what, size });
const arrive = ({ token }: Person, id: Id<"looseFiles">) =>
  t.mutation(api.resources.finishUpload, { token, id });
/** An upload, as the form makes one before it saves. */
const upload = async (what: ResourceFile) => {
  const id = await room(what);
  await arrive(hr, id);
  return id;
};
const keyOf = async (id: Id<"looseFiles">) =>
  (await t.run((ctx) => ctx.db.get(id)))?.key;
const begin = (id: Id<"looseFiles">, uploadId: string, token = hr.token) =>
  t.mutation(api.resources.beginUpload, { token, id, uploadId });
const uploadIdOf = async (id: Id<"looseFiles">) =>
  (await t.run((ctx) => ctx.db.get(id)))?.uploadId;
/** Where the server is told to delete, a moment later. */
const dueKeys = async () => {
  vi.setSystemTime(Date.now() + 1);
  const { token } = hr;
  const due = await t.mutation(api.resources.looseFiles, { token, gone: [] });
  return due.map(({ key }) => key);
};
/** What the server is told of a file it is asked for. */
const opens = ({ token }: Person, id: string, part: Part = "file") =>
  t.mutation(api.resources.openFile, { token, id, part });
type Part = "file" | "captions" | "cover";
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
  const picked = {
    file: await upload("video"),
    captions: await upload("captions"),
  };
  const file = await keyOf(picked.file);
  const captions = await keyOf(picked.captions);
  const id = await t.mutation(api.resources.create, {
    token: hr.token,
    kind: "video",
    ...FORM,
    ...picked,
    seconds: 56.7,
    ...form,
  });
  return { id, file, captions };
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
      t.mutation(api.resources.startUpload, { token, what: "pdf", size: 1 }),
    ).rejects.toThrow(refused);
    await expect(
      t.mutation(api.resources.openUpload, { token, id: await upload("pdf") }),
    ).rejects.toThrow(refused);
    await expect(
      arrive({ token } as Person, await room("pdf")),
    ).rejects.toThrow(refused);
    const file = await room("pdf");
    await expect(begin(file, "u1", token)).rejects.toThrow(refused);
    expect(await uploadIdOf(file)).toBeUndefined();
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

test("the page is not told where a file is kept", async () => {
  const { id, file, captions } = await video({ roles: ["employee"] });
  const { token } = hr;
  const told = JSON.stringify([
    await t.query(api.resources.get, { token, id }),
    await t.query(api.resources.list, { token }),
  ]);
  expect(told).toContain(FORM.name);
  expect(told).not.toContain(file);
  expect(told).not.toContain(captions);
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

test("a resource takes an upload once, within a day, all there and of the right type", async () => {
  const add = (file: Id<"looseFiles">) =>
    t.mutation(api.resources.create, {
      token: hr.token,
      kind: "pdf",
      ...FORM,
      file,
    });
  const again = "Choose the file again";
  await expect(add(await upload("video"))).rejects.toThrow(again);
  const once = await upload("pdf");
  await add(once);
  await expect(add(once)).rejects.toThrow(again);
  expect(await arrive(hr, once)).toBe(false);
  const old = await upload("pdf");
  await t.run((ctx) => ctx.db.patch(old, { deleteAt: Date.now() }));
  await expect(add(old)).rejects.toThrow(again);
  // Room was made for it, and it never came.
  await expect(add(await room("pdf"))).rejects.toThrow(again);
});

test("a file that a resource let go of can't be taken by another", async () => {
  const { id } = await video();
  await t.mutation(api.resources.remove, {
    token: hr.token,
    id,
    typedName: FORM.name,
  });
  const loose = await t.run((ctx) => ctx.db.query("looseFiles").first());
  if (!loose) throw new Error("nothing was let go of");
  await t.run((ctx) => ctx.db.patch(loose._id, { deleteAt: Infinity }));
  const { token } = hr;
  await expect(
    t.mutation(api.resources.create, {
      token,
      kind: "video",
      ...FORM,
      file: loose._id,
    }),
  ).rejects.toThrow("Choose the file again");
  expect(
    await t.mutation(api.resources.openUpload, { token, id: loose._id }),
  ).toBeNull();
});

test("a file that is too big or empty gets no room", async () => {
  await expect(room("pdf", 25_000_001)).rejects.toThrow(
    "This file is 26 MB. The limit is 25 MB.",
  );
  await expect(room("video", 0)).rejects.toThrow("This file is empty.");
});

test("the server is told where an upload goes until a resource has it", async () => {
  const { token } = hr;
  const file = await room("pdf", 1234);
  const where = (id: string) =>
    t.mutation(api.resources.openUpload, { token, id });
  expect(await where(file)).toEqual({
    id: file,
    key: await keyOf(file),
    size: 1234,
  });
  expect(await where("nonsense")).toBeNull();
  await expect(
    t.mutation(api.resources.openUpload, { token: "guess", id: file }),
  ).rejects.toThrow("Not signed in.");
  await arrive(hr, file);
  // Or whoever sent it could still change a video that people watch.
  await t.mutation(api.resources.create, { token, kind: "pdf", ...FORM, file });
  expect(await where(file)).toBeNull();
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
  const next = await upload("video");
  const nextKey = await keyOf(next);
  await save({ file: next, seconds: 30 });
  expect(await dueKeys()).toEqual([file]);
  expect((await opens(hr, id))?.key).toBe(nextKey);
  expect((await opens(hr, id, "captions"))?.key).toBe(captions);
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
  expect(await dueKeys()).toEqual([]);

  await remove(" how do i CLOCK in and out? ");
  expect(await dueKeys()).toEqual([file, captions]);
  expect(await opens(hr, id)).toBeNull();
  expect(await t.query(api.resources.get, { token: hr.token, id })).toBeNull();
  expect((await audits()).at(-1)).toMatchObject({
    actorId: hr.id,
    action: "resource.deleted",
    recordId: id,
    before: { name: FORM.name, roles: ["employee"] },
  });
});

test("captions that are taken off are deleted, and the video stays", async () => {
  const { id, file, captions } = await video({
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
  expect(await dueKeys()).toEqual([captions]);
  expect((await opens(hr, id))?.key).toBe(file);
  expect(await opens(hr, id, "captions")).toBeNull();
  expect((await page())?.hasCaptions).toBe(false);
  // What was there before can be read back.
  const [created, updated] = await audits();
  const was = { description: "At the kiosk", credit: "Us", file };
  expect(created?.after).toMatchObject({ ...was, kind: "video" });
  expect(updated?.before).toMatchObject({
    ...was,
    captions,
  });
  expect(updated?.after).not.toHaveProperty("captions");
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

test("a typed name matches up to 480 characters", () => {
  const { name } = FORM;
  expect(isTypedName(name.padEnd(480), name)).toBe(true);
  expect(isTypedName(name.padEnd(481), name)).toBe(false);
});

test("the longest name matches with its accents typed separately, and no longer than that", () => {
  // The most characters one letter can take: itself and three accents.
  const name = "\u1f82".repeat(120);
  const typed = name.normalize("NFD");
  expect(typed).toHaveLength(480);
  expect(isTypedName(typed, name)).toBe(true);
  expect(isTypedName(`${typed} `, name)).toBe(false);
});

test("a typed name that is too long deletes nothing", async () => {
  const { id, file, captions } = await video();
  const remove = (typedName: string) =>
    t.mutation(api.resources.remove, { token: hr.token, id, typedName });

  await expect(remove(FORM.name + " ".repeat(500))).rejects.toThrow(
    `Its name is now “${FORM.name}”`,
  );
  expect(await dueKeys()).toEqual([]);
  expect((await opens(hr, id))?.key).toBe(file);
  expect((await opens(hr, id, "captions"))?.key).toBe(captions);
});

test("a file opens only for someone who can see its resource now", async () => {
  const { id, file } = await video({ roles: ["employee"] });
  expect(await opens(worker, id)).toEqual({
    key: file,
    type: "video/mp4",
    name: FORM.name,
  });
  expect((await opens(worker, id, "captions"))?.type).toMatch("text/vtt");
  expect(await opens(manager, id)).toBeNull();
  expect(await opens({ ...worker, token: "guess" }, id)).toBeNull();
  // Not there at all reads the same.
  expect(await opens(worker, id, "cover")).toBeNull();
  expect(await opens(worker, "nonsense")).toBeNull();
  expect(await opens(hr, await upload("pdf"))).toBeNull();
  expect(await opens(hr, await link())).toBeNull();

  // Another role, then signed out: the very next piece of the video is refused.
  await t.run((ctx) => ctx.db.patch(worker.id, { role: "manager" }));
  expect(await opens(worker, id)).toBeNull();
  await t.run((ctx) => ctx.db.patch(worker.id, { role: "employee" }));
  expect(await opens(worker, id)).not.toBeNull();
  await t.mutation(api.auth.logout, { token: worker.token });
  expect(await opens(worker, id)).toBeNull();
});

test("only files that nothing needs are given out to delete, to who looks after them", async () => {
  const sweep = ({ token }: Person, gone: Id<"looseFiles">[] = []) =>
    t.mutation(api.resources.looseFiles, { token, gone });
  const kept = await video();
  const waiting = await upload("pdf");
  const left = await upload("pdf");
  const leftKey = await keyOf(left);
  await t.run((ctx) => ctx.db.patch(left, { deleteAt: Date.now() }));

  expect(await sweep(manager)).toEqual([]);
  expect(await sweep(hr)).toEqual([{ id: left, key: leftKey }]);
  // Still there until the server says it is gone from the bucket.
  expect(await sweep(manager, [left])).toEqual([]);
  expect(await sweep(hr)).toHaveLength(1);
  expect(await sweep(hr, [left, waiting])).toEqual([]);
  expect(await keyOf(left)).toBeUndefined();
  expect(await keyOf(waiting)).toBeDefined();
  expect((await opens(hr, kept.id))?.key).toBe(kept.file);
});

test("the id of an upload is kept up to 4096 characters", async () => {
  const file = await room("pdf");
  expect(await begin(file, "u".repeat(4097))).toBe(false);
  expect(await uploadIdOf(file)).toBeUndefined();
  expect(await begin(file, "u".repeat(4096))).toBe(true);
  expect(await uploadIdOf(file)).toHaveLength(4096);
});

test("the id of an upload is kept only for a file that is waited for", async () => {
  const late = await room("pdf");
  await t.run((ctx) => ctx.db.patch(late, { deleteAt: Date.now() }));
  const replaced = await t.run((ctx) =>
    ctx.db.insert("looseFiles", { key: "old", deleteAt: Date.now() + 1000 }),
  );
  for (const file of [late, replaced]) {
    expect(await begin(file, "u1")).toBe(false);
    expect(await uploadIdOf(file)).toBeUndefined();
  }
});

test("a file is given out to delete once its time is up, and for a week with its upload", async () => {
  const id = await room("pdf");
  await begin(id, "u1");
  const key = await keyOf(id);
  const { token } = hr;
  const given = async (left: number) => {
    await t.run((ctx) => ctx.db.patch(id, { deleteAt: Date.now() + left }));
    return t.mutation(api.resources.looseFiles, { token, gone: [] });
  };
  const week = 7 * 24 * 60 * 60 * 1000;

  expect(await given(1)).toEqual([]);
  expect(await given(0)).toEqual([{ id, key, uploadId: "u1" }]);
  expect(await given(1 - week)).toEqual([{ id, key, uploadId: "u1" }]);
  expect(await given(-week)).toEqual([{ id, key }]);
});

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import { makeTask } from "./lib/onboardingCatalog";
import type { Permission } from "./lib/permissions";
import { person, setup, type T } from "./testing.setup";

const NO_ACCESS = "You do not have access to that.";
const UNUSABLE = "That copy can't be used. Start again.";
const MB = 1_000_000;

const report = (digit: string, bytes = 1000) => ({
  sha256: digit.repeat(64),
  bytes,
});
/** What the site's server says about a video with captions and a cover. */
const found = {
  file: report("a", 100 * MB),
  captions: report("b", MB),
  cover: report("c", 2 * MB),
};

let t: T;
let hr: { id: Id<"adminUsers">; token: string };
let resourceId: Id<"resources">;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  t = setup();
  hr = await person(t, "hr");
  resourceId = await resource();
});
afterEach(() => {
  vi.useRealTimers();
});

const resource = (extra: Partial<Doc<"resources">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("resources", {
      kind: "video",
      name: "How to clock in",
      topic: "Time clock",
      file: "old-video",
      captions: "old-captions",
      cover: "old-cover",
      seconds: 90,
      roles: [],
      people: [],
      createdBy: hr.id,
      updatedAt: 1,
      ...extra,
    }),
  );

/** Later than everything before it. */
const start = (id = resourceId, token = hr.token) => {
  vi.setSystemTime(Date.now() + 1);
  return t.mutation(api.onboardingCopies.start, { token, resourceId: id });
};

type Finish = typeof api.onboardingCopies.finish._args;
const finish = (args: Pick<Finish, "copyId"> & Partial<Finish>) =>
  t.mutation(api.onboardingCopies.finish, {
    token: hr.token,
    resourceId,
    ...found,
    target: { title: "Clock in" },
    ...args,
  });
/** A video task made the whole way, from one copy. */
const made = async () => finish({ copyId: (await start()).copyId });

const deny = (permission: Permission) =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      userId: hr.id,
      permission,
      effect: "deny",
      reason: "test",
      grantedBy: hr.id,
      createdAt: 1,
    }),
  );

const stored = () =>
  t.run(async (ctx) => ({
    copies: await ctx.db.query("onboardingCopies").collect(),
    tasks: await ctx.db.query("onboardingTasks").collect(),
    versions: await ctx.db.query("onboardingVersions").collect(),
    audit: await ctx.db.query("auditLog").collect(),
  }));

describe("starting a copy", () => {
  test("keeps what the video was, and gives the keys to whoever asked", async () => {
    const { copyId, ...files } = await start();
    expect(files).toEqual({
      file: { from: "old-video", to: expect.any(String) },
      captions: { from: "old-captions", to: expect.any(String) },
      cover: { from: "old-cover", to: expect.any(String) },
    });
    const { copies, tasks, versions } = await stored();
    expect(copies).toEqual([
      {
        _id: copyId,
        _creationTime: expect.any(Number),
        resourceId,
        askedBy: hr.id,
        askedAt: expect.any(Number),
        ...files,
        seconds: 90,
      },
    ]);
    expect([...tasks, ...versions]).toEqual([]);
  });

  test("a video on its own gets one key", async () => {
    const bare = { captions: undefined, cover: undefined, seconds: undefined };
    const { copyId, ...files } = await start(await resource(bare));
    expect(Object.keys(files)).toEqual(["file"]);
    const [copy] = (await stored()).copies;
    for (const part of ["captions", "cover", "seconds"]) {
      expect(copy).not.toHaveProperty(part);
    }
  });

  test("two copies share no key with each other, a resource or an upload", async () => {
    await t.mutation(api.resources.startUpload, {
      token: hr.token,
      what: "video",
      size: 1,
    });
    const copies = [await start(), await start()];
    const keys = copies.flatMap(({ file, captions, cover }) =>
      [file, captions, cover].map((part) => part?.to),
    );
    const taken = await t.run(async (ctx) => [
      "old-video",
      "old-captions",
      "old-cover",
      ...(await ctx.db.query("looseFiles").collect()).map((l) => l.key),
    ]);
    expect(taken).toHaveLength(4);
    expect(new Set([...keys, ...taken]).size).toBe(6 + 4);
  });

  test.each(["onboarding.manage", "resources.manage"] as const)(
    "without %s nothing is copied, or said about what is there",
    async (permission) => {
      const gone = await resource();
      await t.run((ctx) => ctx.db.delete(gone));
      await deny(permission);
      const before = await stored();
      await expect(start()).rejects.toThrow(NO_ACCESS);
      await expect(start(gone)).rejects.toThrow(NO_ACCESS);
      expect(await stored()).toEqual(before);
    },
  );

  test("only a video that is still there can be copied", async () => {
    const gone = await resource();
    await t.run((ctx) => ctx.db.delete(gone));
    const pdf = await resource({ kind: "pdf" });
    const link = await resource({ kind: "link", file: undefined });
    for (const id of [gone, pdf, link]) {
      await expect(start(id)).rejects.toThrow("Choose a video");
    }
    expect((await stored()).copies).toEqual([]);
  });
});

describe("finishing a copy", () => {
  test("as a new task: the copy's keys, and the copy names its version", async () => {
    const { copyId, file, captions, cover } = await start();
    const taskId = await finish({ copyId });
    const { copies, tasks, versions, audit } = await stored();
    expect(tasks).toMatchObject([
      { _id: taskId, kind: "video", title: "Clock in" },
    ]);
    expect(versions).toMatchObject([
      {
        _id: tasks[0]?.currentVersion,
        taskId,
        number: 1,
        bucket: "resources",
        file: { key: file.to, ...found.file },
        captions: { key: captions?.to, ...found.captions },
        cover: { key: cover?.to, ...found.cover },
        seconds: 90,
        resourceId,
      },
    ]);
    expect(copies).toMatchObject([{ versionId: tasks[0]?.currentVersion }]);
    expect(
      audit.filter((row) => row.action.startsWith("onboarding.")),
    ).toMatchObject([{ action: "onboarding.task.created", actorId: hr.id }]);
  });

  test("as the next version: the task keeps the title it has now", async () => {
    const taskId = await made();
    await t.mutation(api.onboarding.renameTask, {
      token: hr.token,
      taskId,
      title: "Renamed",
    });
    const first = await stored();
    const { copyId, file } = await start();
    expect(await finish({ copyId, target: { taskId } })).toBe(taskId);

    const { copies, tasks, versions, audit } = await stored();
    expect(versions).toEqual([
      ...first.versions,
      expect.objectContaining({
        _id: tasks[0]?.currentVersion,
        number: 2,
        title: "Renamed",
        file: { key: file.to, ...found.file },
      }),
    ]);
    expect(tasks).toMatchObject([{ _id: taskId, title: "Renamed" }]);
    expect(copies).toEqual([
      ...first.copies,
      expect.objectContaining({ versionId: tasks[0]?.currentVersion }),
    ]);
    expect(audit.slice(first.audit.length)).toMatchObject([
      { action: "onboarding.task.versioned", recordId: taskId },
    ]);
  });

  test("a second time is refused, and there is one version", async () => {
    const { copyId } = await start();
    const taskId = await finish({ copyId });
    const before = await stored();
    for (const target of [{ title: "Again" }, { taskId }]) {
      await expect(finish({ copyId, target })).rejects.toThrow(UNUSABLE);
    }
    expect(await stored()).toEqual(before);
    expect(before.versions).toHaveLength(1);
  });

  test.each(["onboarding.manage", "resources.manage"] as const)(
    "without %s nothing is said about a copy, used or somebody else's",
    async (permission) => {
      const used = await start();
      await finish({ copyId: used.copyId });
      const { token } = await person(t, "owner");
      const theirs = await start(resourceId, token);
      await deny(permission);
      for (const { copyId } of [used, theirs]) {
        await expect(finish({ copyId })).rejects.toThrow(NO_ACCESS);
      }
    },
  );

  test("a video replaced or deleted halfway: the version is the one that was copied", async () => {
    const { copyId, ...files } = await start();
    await t.run((ctx) =>
      ctx.db.patch(resourceId, {
        file: "new-video",
        captions: undefined,
        cover: "new-cover",
        seconds: 5,
      }),
    );
    const other = await start();
    await t.run((ctx) => ctx.db.delete(resourceId));
    await finish({ copyId });
    const { copies, versions } = await stored();
    expect(copies[0]).toMatchObject(files);
    expect(copies[1]).toMatchObject({ file: { from: "new-video" } });
    expect(other).not.toHaveProperty("captions");
    expect(versions).toMatchObject([
      {
        file: { key: files.file.to },
        captions: { key: files.captions?.to },
        cover: { key: files.cover?.to },
        seconds: 90,
      },
    ]);
  });

  const NEWER = "Somebody else has just updated this video. Start again.";
  /** Refused as too old, with nothing written. */
  const refusedAsOlder = async (args: Parameters<typeof finish>[0]) => {
    const before = await stored();
    await expect(finish(args)).rejects.toThrow(NEWER);
    expect(await stored()).toEqual(before);
    const copy = before.copies.find((row) => row._id === args.copyId);
    expect(copy).not.toHaveProperty("versionId");
  };

  test("an older copy never replaces a newer video somebody else put in", async () => {
    const target = { taskId: await made() };
    const older = await start();
    await t.run((ctx) => ctx.db.patch(resourceId, { file: "new-video" }));
    const { token } = await person(t, "owner");
    const newer = await start(resourceId, token);
    vi.setSystemTime(Date.now() + 60_000);
    await finish({ copyId: newer.copyId, target, token });

    await refusedAsOlder({ copyId: older.copyId, target });
    const { tasks, versions } = await stored();
    expect(versions).toHaveLength(2);
    expect(versions[1]).toMatchObject({
      _id: tasks[0]?.currentVersion,
      file: { key: newer.file.to },
    });
    // It can still be a task of its own.
    await finish({ copyId: older.copyId });
  });

  test("of two copies started one after the other, the first to finish wins", async () => {
    const target = { taskId: await made() };
    const first = await start();
    const second = await start();
    await finish({ copyId: first.copyId, target });
    await refusedAsOlder({ copyId: second.copyId, target });
  });

  test("a version made in the same millisecond as the start counts as newer", async () => {
    const { copyId } = await start();
    const target = { taskId: await made() };
    const [version] = (await stored()).versions;
    // `made` started a copy of its own, so put the clocks level.
    await t.run((ctx) => ctx.db.patch(copyId, { askedAt: version?.createdAt }));
    await refusedAsOlder({ copyId, target });
    // One millisecond later is enough.
    await finish({ copyId: (await start()).copyId, target });
  });

  test("a video replaced halfway, with no newer version, can still be finished", async () => {
    const target = { taskId: await made() };
    const { copyId, file } = await start();
    await t.run((ctx) => ctx.db.patch(resourceId, { file: "new-video" }));
    await finish({ copyId, target });
    const { tasks, versions } = await stored();
    expect(versions[1]).toMatchObject({
      _id: tasks[0]?.currentVersion,
      file: { key: file.to },
    });
  });

  /** Each changes one thing about a call that would work. */
  type Change = () => Promise<Partial<Finish>> | Partial<Finish>;
  const without = async (permission: Permission) => {
    await deny(permission);
    return {};
  };
  const nextOf = async (from: Id<"resources">) => {
    const { copyId } = await start(from);
    const taskId = await finish({ copyId, resourceId: from });
    return { target: { taskId } };
  };
  test.each<[string, string, Change]>([
    ["no onboarding.manage", NO_ACCESS, () => without("onboarding.manage")],
    ["no resources.manage", NO_ACCESS, () => without("resources.manage")],
    [
      "somebody else's copy",
      UNUSABLE,
      async () => ({ token: (await person(t, "owner")).token }),
    ],
    [
      "another resource",
      UNUSABLE,
      async () => ({ resourceId: await resource() }),
    ],
    ["no captions", "Report the files", () => ({ captions: undefined })],
    ["no cover", "Report the files", () => ({ cover: undefined })],
    [
      "captions nobody asked for",
      "Report the files",
      async () => {
        const id = await resource({ captions: undefined });
        return { copyId: (await start(id)).copyId, resourceId: id };
      },
    ],
    [
      "a cover nobody asked for",
      "Report the files",
      async () => {
        const id = await resource({ cover: undefined });
        return { copyId: (await start(id)).copyId, resourceId: id };
      },
    ],
    ["a bad fingerprint", "SHA-256", () => ({ file: report("A") })],
    ["a bad one for the cover", "SHA-256", () => ({ cover: report("") })],
    ["an empty file", "SHA-256", () => ({ file: report("a", 0) })],
    ["half a byte", "SHA-256", () => ({ captions: report("b", 1.5) })],
    [
      "a video over its limit",
      "Too big",
      () => ({ file: report("a", 100 * MB + 1) }),
    ],
    [
      "captions over their limit",
      "Too big",
      () => ({ captions: report("b", MB + 1) }),
    ],
    [
      "a cover over its limit",
      "Too big",
      () => ({ cover: report("c", 2 * MB + 1) }),
    ],
    ["no title", "Enter a title.", () => ({ target: { title: " " } })],
    [
      "a retired task",
      "That task is retired",
      async () => {
        const taskId = await made();
        await t.mutation(api.onboarding.retireTask, {
          token: hr.token,
          taskId,
        });
        return { copyId: (await start()).copyId, target: { taskId } };
      },
    ],
    [
      "a document",
      "not made from this video",
      async () => ({
        target: {
          taskId: await t.run(async (ctx) =>
            makeTask(ctx, await requireSession(ctx, hr.token), {
              kind: "sign",
              title: "Contract",
              audience: "both",
              files: {
                bucket: "signing",
                file: { key: "document", ...report("d") },
              },
            }),
          ),
        },
      }),
    ],
    [
      "a task from another resource",
      "not made from this video",
      async () => nextOf(await resource()),
    ],
  ])("%s is refused and writes nothing", async (_, message, change) => {
    const { copyId } = await start();
    const args = { copyId, ...(await change()) };
    const before = await stored();
    await expect(finish(args)).rejects.toThrow(message);
    expect(await stored()).toEqual(before);
    const copy = before.copies.find((row) => row._id === args.copyId);
    expect(copy).not.toHaveProperty("versionId");
  });
});

test("no audit row, error or list says where a copy is kept", async () => {
  const { copyId, file, captions, cover } = await start();
  const taskId = await finish({ copyId });
  const next = await start();
  const errors = [];
  for (const args of [
    { copyId },
    { copyId: next.copyId, cover: undefined },
    { copyId: next.copyId, file: report("a", 0) },
    { copyId: next.copyId, file: report("a", 101 * MB) },
  ]) {
    errors.push(String(await finish(args).catch((error) => error)));
  }
  await finish({ copyId: next.copyId, target: { taskId } });
  const { token } = hr;
  const said = JSON.stringify([
    errors,
    (await stored()).audit,
    await t.query(api.onboarding.tasks, { token }),
    await t.query(api.resources.list, { token }),
    await t.query(api.resources.get, { token, id: resourceId }),
  ]);
  expect(errors.join()).toMatch(/can't be used.*Report.*SHA-256.*Too big/);
  // The resource's own keys are in its own audit rows, but in no error.
  expect(errors.join()).not.toMatch(/old-(video|captions|cover)/);
  const keys = [file, captions, cover, next.file, next.captions, next.cover];
  for (const key of keys) expect(said).not.toContain(key?.to);
});

describe("what the public functions take and return", () => {
  type Registered = {
    isPublic?: boolean;
    exportArgs: () => string;
    exportReturns: () => string;
  };
  const modules = import.meta.glob<Record<string, Registered>>(
    [
      "./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
      "!./**/*.*.ts",
      "!./_generated/**",
    ],
    { eager: true },
  );
  const matching = (test: (fn: Registered, file: string) => boolean) =>
    Object.entries(modules).flatMap(([file, exported]) =>
      Object.entries(exported)
        .filter(([, fn]) => fn?.isPublic && test(fn, file))
        .map(([name]) => `${file} ${name}`),
    );
  const ofOnboarding = (file: string) => file.startsWith("./onboarding");

  test("only finishing a copy takes a file's size or fingerprint", () => {
    expect(
      matching((fn) =>
        /"(sha256|hash|fingerprint|bytes)"/.test(fn.exportArgs()),
      ),
    ).toEqual(["./onboardingCopies.ts finish"]);
    // Nothing takes a key. An upload of a resource does announce its size.
    expect(
      matching(
        (fn, file) =>
          ofOnboarding(file) &&
          /"(any|key|from|to|size|bucket)"/.test(fn.exportArgs()),
      ),
    ).toEqual([]);
  });

  test("only starting a copy returns a key", () => {
    // "null" is a function that doesn't say what it returns.
    expect(
      matching(
        (fn, file) =>
          ofOnboarding(file) &&
          /^null$|"(any|key|from|to|file|captions|cover|bucket)"/.test(
            fn.exportReturns(),
          ),
      ),
    ).toEqual(["./onboardingCopies.ts start"]);
  });

  test("no other file reads the copies", () => {
    const code = import.meta.glob<string>(
      [
        "./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
        "!./**/*.test.ts",
        "!./_generated/**",
      ],
      { query: "?raw", import: "default", eager: true },
    );
    const naming = Object.keys(code).filter((file) =>
      /\bonboardingCopies\b(?!\.ts)/.test(code[file] ?? ""),
    );
    expect(naming).toEqual(["./onboardingCopies.ts", "./schema.ts"]);
  });
});

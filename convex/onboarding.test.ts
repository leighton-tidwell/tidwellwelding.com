import { makeFunctionReference } from "convex/server";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { parseAst } from "vitest/node";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import {
  type Audience,
  documentFits,
  type TaskKind,
  type WorkType,
} from "./lib/onboarding";
import {
  addVersion,
  makeTask,
  markReplaced,
  saveResourceTask,
  type TaskFiles,
} from "./lib/onboardingCatalog";
import type { Permission } from "./lib/permissions";
import * as onboarding from "./onboarding";
import {
  argsOf,
  person,
  saveDocument,
  saveDocumentVersion,
  setup,
  type T,
} from "./testing.setup";

const NO_ACCESS = "You do not have access to that.";
const NO_DOCUMENT = "A document can't be made or changed here.";
const KINDS = ["video", "acknowledge", "sign"] as const;
const DOCUMENTS = ["acknowledge", "sign"] as const;
const AUDIENCES: Audience[] = ["employee", "contractor", "both"];

const pin = (key: string, digit = "a") => ({
  key,
  sha256: digit.repeat(64),
  bytes: 1000,
});
const document = (key = "secret/doc"): TaskFiles => ({
  bucket: "signing",
  file: pin(key),
});
const video = (key = "secret/video"): TaskFiles => ({
  bucket: "resources",
  file: pin(key),
  captions: pin(`${key}-captions`, "b"),
  cover: pin(`${key}-cover`, "c"),
  seconds: 90,
});
const filesFor = (kind: TaskKind, key?: string) =>
  kind === "video" ? video(key) : document(key);

let t: T;
let hr: { id: Id<"adminUsers">; token: string };
beforeEach(async () => {
  t = setup();
  hr = await person(t, "hr");
});
afterEach(() => vi.unstubAllEnvs());

/** The backend's own function, for every kind. It refuses a document. */
const tryMakeFor = (
  audience: Audience | undefined,
  kind: TaskKind,
  title = "Welcome",
  files = filesFor(kind),
  { token } = hr,
) =>
  t.run(async (ctx) =>
    makeTask(ctx, await requireSession(ctx, token), {
      kind,
      title,
      audience,
      files,
    }),
  );
const tryMake = (kind: TaskKind, title?: string, files?: TaskFiles) =>
  tryMakeFor(kind === "video" ? undefined : "both", kind, title, files);
/** A document is saved by hand. */
const makeFor = (
  audience: Audience | undefined,
  kind: (typeof KINDS)[number],
  title = "Welcome",
  files = filesFor(kind),
) =>
  kind === "video"
    ? tryMakeFor(audience, kind, title, files)
    : t.run((ctx) =>
        saveDocument(ctx, hr.id, { kind, title, audience, files }),
      );
const make = (
  kind: (typeof KINDS)[number],
  title?: string,
  files?: TaskFiles,
) => makeFor(kind === "video" ? undefined : "both", kind, title, files);
const tryPublish = (
  taskId: Id<"onboardingTasks">,
  title: string,
  files: TaskFiles,
  { token } = hr,
) =>
  t.run(async (ctx) =>
    addVersion(ctx, await requireSession(ctx, token), taskId, { title, files }),
  );
const publish = async (
  taskId: Id<"onboardingTasks">,
  title: string,
  files: TaskFiles,
) => {
  const task = await t.run((ctx) => ctx.db.get(taskId));
  return task?.kind === "video"
    ? tryPublish(taskId, title, files)
    : t.run((ctx) => saveDocumentVersion(ctx, hr.id, taskId, { title, files }));
};
const rename = (taskId: Id<"onboardingTasks">, title: string) =>
  t.mutation(api.onboarding.renameTask, { token: hr.token, taskId, title });
const retire = (taskId: Id<"onboardingTasks">) =>
  t.mutation(api.onboarding.retireTask, { token: hr.token, taskId });
const unretire = (taskId: Id<"onboardingTasks">, { token } = hr) =>
  t.mutation(api.onboarding.unretireTask, { token, taskId });
/** Who can bring this kind back: HR, and for one to sign the owner that runs
 * signing. */
async function whoBringsBack(kind: TaskKind) {
  if (kind !== "sign") return hr;
  const owner = await person(t, "owner");
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  return owner;
}

const replace = (
  oldId: Id<"onboardingTasks">,
  newId: Id<"onboardingTasks">,
  token = hr.token,
) =>
  t.run(async (ctx) =>
    markReplaced(ctx, await requireSession(ctx, token), oldId, newId),
  );
/** A retired document and the one that took its place. */
async function replaced(from = "Old", to = "New") {
  const oldId = await makeFor("contractor", "sign", from);
  await retire(oldId);
  const newId = await makeFor("employee", "sign", to);
  await replace(oldId, newId);
  return { oldId, newId };
}

const override = (
  userId: Id<"adminUsers">,
  permission: Permission,
  effect: "grant" | "deny",
) =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      userId,
      permission,
      effect,
      reason: "test",
      grantedBy: hr.id,
      createdAt: 1,
    }),
  );

const deny = (permission: Permission) => override(hr.id, permission, "deny");

/** The backend's own code, by file: every kind of file Convex deploys. The
 * file's own name says whether it is a test, not its folder's. */
const sources = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>(
      ["./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "!./_generated/**"],
      // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
      {
        query: "?raw",
        import: "default",
        eager: true,
        exhaustive: true,
      } as { query: "?raw"; import: "default"; eager: true },
    ),
  ).filter(([file]) => !/\.test\.ts$/.test(file)),
);

/** What the parser has to read a file as. */
function langOf(file: string) {
  if (/\.[cm]?js$/.test(file)) return "js";
  if (file.endsWith(".jsx")) return "jsx";
  return file.endsWith(".tsx") ? "tsx" : "ts";
}

type Node = Record<string, unknown> & { start: number; end: number };

/** Shows `visit` each part of the code, from the outside in. */
function eachNode(source: string, file: string, visit: (node: Node) => void) {
  const walk = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    visit(value as Node);
    Object.values(value).forEach(walk);
  };
  walk(parseAst(source, { lang: langOf(file) }));
}

/** Each call of a member `insert` that isn't written as `insert("table"`, the
 * one form a search for a table's name finds. Not found, so for the reviewer to
 * see: an `insert` in a wrapper of its own, and one taken off the database first
 * and called by itself. */
function unnamedInserts(source: string, file = "code.ts"): string[] {
  const found: Node[] = [];
  eachNode(source, file, (node) => {
    if (node.type !== "CallExpression") return;
    const property = (node.callee as Node).property as Node | undefined;
    if ((property?.name ?? property?.value) !== "insert") return;
    const [table = node] = node.arguments as Node[];
    const call = source.slice(property?.start, table.end);
    if (!/^insert\(\s*"\w+"$/.test(call)) found.push(node);
  });
  return found.map(({ start, end }) => source.slice(start, end));
}

/** Each place in the code that puts one of `names` in an object, or sets it on
 * one, by that name: the usual ways to write one. Not found, so for
 * the reviewer to see: a name worked out while running, another task's row
 * spread into a patch, an argument saved as it came, and an assignment through a
 * cast or a pattern. */
function written(
  source: string,
  file = "code.ts",
  names = ["audience", "replacedBy"],
): string[] {
  const isNamed = (key: unknown) => {
    const { name, value, quasis } = key as Node;
    const [text] = (quasis as { value: { cooked: string } }[]) ?? [];
    return names.includes(String(name ?? value ?? text?.value.cooked));
  };
  const found: Node[] = [];
  eachNode(source, file, (node) => {
    if (node.type === "ObjectExpression") {
      const properties = node.properties as Node[];
      found.push(...properties.filter((p) => p.key && isNamed(p.key)));
    }
    if (node.type === "AssignmentExpression") {
      const { property } = node.left as Node;
      if (property && isNamed(property)) found.push(node);
    }
  });
  return found.map(({ start, end }) => source.slice(start, end));
}

/** Everything the list of tasks is made of. */
const stored = () =>
  t.run(async (ctx) => ({
    tasks: await ctx.db.query("onboardingTasks").collect(),
    versions: await ctx.db.query("onboardingVersions").collect(),
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    audit: (await ctx.db.query("auditLog").collect()).filter((row) =>
      row.action.startsWith("onboarding."),
    ),
  }));

/** One open and one finished assignment of the task's current version. */
async function assignTwice(taskId: Id<"onboardingTasks">) {
  await t.run(async (ctx) => {
    const task = (await ctx.db.get(taskId)) as Doc<"onboardingTasks">;
    for (const state of ["open", "done"] as const) {
      await ctx.db.insert("onboardingAssignments", {
        userId: hr.id,
        taskId,
        versionId: task.currentVersion as Id<"onboardingVersions">,
        kind: task.kind,
        order: 1,
        assignedBy: hr.id,
        assignedAt: 1,
        state,
        ...(state === "done" ? { finishedAt: 2 } : {}),
      });
    }
  });
}

describe("making a task", () => {
  test.each(["video"] as const)(
    "%s: the task, its version 1 and one audit row",
    async (kind) => {
      const taskId = await make(kind, "  Welcome  ");
      const { tasks, versions, audit } = await stored();
      expect(tasks).toMatchObject([
        {
          _id: taskId,
          kind,
          title: "Welcome",
          active: true,
          currentVersion: versions[0]?._id,
          createdBy: hr.id,
        },
      ]);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({
        ...filesFor(kind),
        taskId,
        number: 1,
        title: "Welcome",
        createdBy: hr.id,
      });
      expect(audit).toMatchObject([
        {
          actorId: hr.id,
          action: "onboarding.task.created",
          recordId: taskId,
          after: {
            kind,
            title: "Welcome",
            versionId: versions[0]?._id,
            number: 1,
          },
        },
      ]);
    },
  );

  test("a video needs no captions, cover or length, and may name its resource", async () => {
    await make("video", "Bare", { bucket: "resources", file: pin("copy") });
    expect(JSON.stringify(await stored())).not.toContain("audience");
    const resourceId = await resource();
    await make("video", "From a resource", { ...video(), resourceId });
    const { versions } = await stored();
    expect(versions[0]).not.toHaveProperty("captions");
    expect(versions[1]).toMatchObject({ resourceId });
  });
});

test.each(DOCUMENTS)(
  "a document to %s is refused, a new one and a next version, and writes nothing",
  async (kind) => {
    const taskId = await make(kind);
    const before = await stored();
    for (const who of [hr, await person(t, "owner")]) {
      for (const audience of AUDIENCES) {
        const files = document("new");
        await expect(
          tryMakeFor(audience, kind, "New", files, who),
        ).rejects.toMatchObject({ data: NO_DOCUMENT });
      }
      await expect(
        tryPublish(taskId, "New", document("new"), who),
      ).rejects.toMatchObject({ data: NO_DOCUMENT });
    }
    expect(await stored()).toEqual(before);
  },
);

describe("who a document is for", () => {
  test.each(
    DOCUMENTS.flatMap((kind) => AUDIENCES.map((who) => [kind, who] as const)),
  )(
    "a document to %s for %s still says so after a refused new name, and once retired and brought back",
    async (kind, audience) => {
      const taskId = await makeFor(audience, kind);
      await expect(rename(taskId, "Other")).rejects.toThrow("new version");
      await retire(taskId);
      await unretire(taskId, await whoBringsBack(kind));
      expect((await stored()).tasks).toMatchObject([
        { title: "Welcome", active: true, audience },
      ]);
    },
  );

  test.each(DOCUMENTS)(
    "a document to %s that doesn't say is refused and writes nothing",
    async (kind) => {
      const before = await stored();
      await expect(tryMakeFor(undefined, kind)).rejects.toThrow(
        "Choose who the document is for.",
      );
      expect(await stored()).toEqual(before);
    },
  );

  test.each(AUDIENCES)(
    "a video for %s is refused and writes nothing",
    async (audience) => {
      const before = await stored();
      await expect(tryMakeFor(audience, "video")).rejects.toThrow(
        "A video is for everybody",
      );
      expect(await stored()).toEqual(before);
    },
  );

  const wrong = { fits: false, cause: "wrongWorkType" };
  const notSet = { fits: false, cause: "workTypeNotSet" };
  const notMarked = { fits: false, cause: "notMarked" };
  const yes = { fits: true };
  test.each<[Audience | "nobody said" | "a video", object, object, object]>([
    // For an employee, a contractor and somebody whose work type isn't set.
    ["employee", yes, wrong, notSet],
    ["contractor", wrong, yes, notSet],
    ["both", yes, yes, yes],
    ["nobody said", notMarked, notMarked, notMarked],
    ["a video", yes, yes, yes],
  ])("who it fits: %s", async (who, employee, contractor, unknown) => {
    const fits = (versionId: Id<"onboardingVersions">, workType?: WorkType) =>
      t.run((ctx) => documentFits(ctx, versionId, workType));
    const isVideo = who === "a video";
    for (const kind of isVideo ? (["video"] as const) : DOCUMENTS) {
      // One of the other sort, so that the check has to find the right task.
      await makeFor(who === "employee" ? "contractor" : "employee", "sign");
      const taskId = isVideo
        ? await make(kind)
        : await makeFor(who === "nobody said" ? "both" : who, kind);
      if (who === "nobody said") {
        await t.run((ctx) => ctx.db.patch(taskId, { audience: undefined }));
      }
      await publish(taskId, "Second", filesFor(kind, "two"));
      const versions = (await stored()).versions.filter(
        (version) => version.taskId === taskId,
      );
      expect(versions).toHaveLength(2);
      for (const { _id } of versions) {
        expect(await fits(_id, "employee"), kind).toEqual(employee);
        expect(await fits(_id, "contractor"), kind).toEqual(contractor);
        expect(await fits(_id), kind).toEqual(unknown);
      }
    }
  });
});

describe("a document that took another's place", () => {
  test.each(DOCUMENTS)(
    "a retired document to %s is linked to it, and nothing else changes",
    async (kind) => {
      const oldId = await makeFor("contractor", kind, "Old");
      await assignTwice(oldId);
      await retire(oldId);
      // "Received" or "agreed" can be the mistake too, so the kinds may differ.
      const other = kind === "sign" ? "acknowledge" : "sign";
      const newId = await makeFor("employee", other, "New");
      await t.run((ctx) => ctx.db.patch(oldId, { updatedAt: 1 }));
      const before = await stored();

      await replace(oldId, newId);
      const after = await stored();
      expect(after.tasks).toEqual([
        {
          ...before.tasks[0],
          replacedBy: newId,
          updatedAt: after.tasks[0]?.updatedAt,
        },
        before.tasks[1],
      ]);
      expect(after.tasks[0]?.updatedAt).toBeGreaterThan(1);
      expect(after.versions).toEqual(before.versions);
      expect(after.assignments).toEqual(before.assignments);
      expect(after.audit.slice(0, -1)).toEqual(before.audit);
      expect(after.audit.at(-1)).toMatchObject({
        actorId: hr.id,
        action: "onboarding.task.updated",
        recordId: oldId,
        after: { replacedBy: newId },
      });
    },
  );

  type Pair = [Id<"onboardingTasks">, Id<"onboardingTasks">];
  const retired = async (kind: (typeof KINDS)[number]) => {
    const taskId = await make(kind);
    await retire(taskId);
    return taskId;
  };
  test.each<[string, string, () => Promise<Pair>]>([
    [
      "an old one still in use",
      "Retire the old document",
      async () => [await make("sign"), await make("sign")],
    ],
    [
      "one already replaced",
      "already replaced",
      async () => [(await replaced()).oldId, await make("sign")],
    ],
    [
      "a video as the old one",
      "Only a document",
      async () => [await retired("video"), await make("sign")],
    ],
    [
      "a video as the new one",
      "Only a document",
      async () => [await retired("sign"), await make("video")],
    ],
    [
      "itself",
      "can't replace itself",
      async () => {
        const taskId = await retired("sign");
        return [taskId, taskId];
      },
    ],
    [
      "a new one that is retired",
      "new document is retired",
      async () => [await retired("sign"), await retired("sign")],
    ],
    [
      "the one it replaced itself",
      "new document is retired",
      async () => {
        const { oldId, newId } = await replaced();
        await retire(newId);
        return [newId, oldId];
      },
    ],
  ])("%s is refused and writes nothing", async (_, message, tasks) => {
    const [oldId, newId] = await tasks();
    const before = await stored();
    await expect(replace(oldId, newId)).rejects.toThrow(message);
    expect(await stored()).toEqual(before);
  });

  test("the old one can't come back, for HR or an owner, and the link stays", async () => {
    const { oldId } = await replaced("Safety rules", "Shop rules");
    const owner = await person(t, "owner");
    const before = await stored();
    for (const { token } of [hr, owner]) {
      const error = await t
        .mutation(api.onboarding.unretireTask, { token, taskId: oldId })
        .catch((e) => e);
      expect(error.data).toBe("Safety rules was replaced by Shop rules.");
    }
    await retire(oldId);
    await expect(rename(oldId, "Other")).rejects.toThrow("new version");
    await expect(tryPublish(oldId, "Other", document("two"))).rejects.toThrow(
      "That task is retired",
    );
    expect(await stored()).toEqual(before);
  });

  test("the new one can still be retired and brought back", async () => {
    const { oldId, newId } = await replaced();
    await retire(newId);
    await unretire(newId, await whoBringsBack("sign"));
    expect((await stored()).tasks).toMatchObject([
      { _id: oldId, active: false, replacedBy: newId },
      { _id: newId, active: true },
    ]);
  });

  test("without onboarding.manage it is refused, also for one that isn't there", async () => {
    const oldId = await retired("sign");
    const newId = await make("sign");
    const gone = await make("sign");
    await t.run((ctx) => ctx.db.delete(gone));
    await deny("onboarding.manage");
    const before = await stored();
    await expect(replace(oldId, newId)).rejects.toThrow(NO_ACCESS);
    await expect(replace(gone, newId)).rejects.toThrow(NO_ACCESS);
    await expect(replace(oldId, gone)).rejects.toThrow(NO_ACCESS);
    expect(await stored()).toEqual(before);
  });

  test("only saving a resource, the job for older videos, the W-9's own function and publishing a paper make a task or version, and no other code links two documents yet", () => {
    const catalog = "./lib/onboardingCatalog.ts";
    // The tests save a document by hand. Convex doesn't deploy these two files.
    const lock = "./lock.setup.ts";
    const tests = "./testing.setup.ts";
    const resources = "./resources.ts";
    const resourceTasks = "./resourceTasks.ts";
    const w9Task = "./w9Task.ts";
    const publishing = "./paperPublishing.ts";
    for (const [name, files] of [
      [/\bmarkReplaced\b/g, [catalog]],
      [/\bmakeTask\b(?!`)/g, [catalog]],
      // Its import in w9Task.ts, then `make`.
      [/\bmakeW9Task\b(?!`)/g, [catalog, w9Task, w9Task]],
      // Its import in paperPublishing.ts, then `save`.
      [/\bmakePaperTask\b(?!`)/g, [catalog, publishing, publishing]],
      // Where it is made, then the three above that call it.
      [/\bsaveTask\b(?!`)/g, [catalog, catalog, catalog, catalog]],
      [/\baddVersion\b(?!`)/g, [catalog]],
      // Its import in resourceTasks.ts, then `makeMissing`. Its import in
      // resources.ts, then `create` and `update`.
      [
        /\bsaveResourceTask\b(?!`)/g,
        [
          catalog,
          resourceTasks,
          resourceTasks,
          resources,
          resources,
          resources,
        ],
      ],
      [/\binsert\(\s*"onboardingTasks"/g, [catalog, catalog, lock, tests]],
      [
        /\binsert\(\s*"onboardingVersions"/g,
        [catalog, catalog, catalog, lock, tests, tests],
      ],
    ] as const) {
      const found = Object.entries(sources).flatMap(([file, source]) =>
        Array.from(source.matchAll(name), () => file),
      );
      // One entry for each time: where it is made or used, or where a row is
      // saved (a task by saveTask and saveResourceTask, a version by addVersion
      // too).
      expect(found, String(name)).toEqual(files);
    }

    // An insert written any other way would not be found above.
    const unnamed = Object.entries(sources).flatMap(([file, source]) =>
      unnamedInserts(source, file).map((code) => `${file} ${code}`),
    );
    expect(unnamed).toEqual([]);
    for (const [code, isFound] of [
      ['ctx.db.insert("onboardingTasks", row)', false],
      ["ctx.db.insert(table, row)", true],
      ["ctx.db.insert(`onboardingTasks`, row)", true],
      ['ctx.db.insert("onboardingTasks" as Table, row)', true],
      ['ctx.db["insert"](table, row)', true],
      ["ctx.db?.insert(table, row)", true],
      ['ctx.db["insert"]("onboardingTasks", row)', true],
      ['ctx.db.insert<"onboardingTasks">("onboardingTasks", row)', true],
      ['ctx.db.insert?.("onboardingTasks", row)', true],
      ['ctx.db.insert(/* a task */ "onboardingTasks", row)', true],
      ["insert(table, row)", false],
    ] as const) {
      expect(unnamedInserts(code), code).toEqual(isFound ? [code] : []);
    }

    // Nor does any write who a document is for or what took its place without
    // them. Every kind of file Convex deploys is read, because a function in any
    // of them can be public. An answer or a table that names one of the two looks
    // the same as a row being written, so it is listed here. Reading
    // `task.audience` isn't.
    const writes = Object.entries(sources).flatMap(([file, source]) =>
      written(source, file).map((code) => `${file} ${code}`),
    );
    expect(writes).toEqual([
      // Saving a task: the row, then the audit log.
      "./lib/onboardingCatalog.ts audience",
      "./lib/onboardingCatalog.ts audience",
      // What `makeTask` and `makeW9Task` have saved.
      "./lib/onboardingCatalog.ts audience",
      './lib/onboardingCatalog.ts audience: "contractor"',
      // `makePaperTask` saves that of the loaded paper.
      "./lib/onboardingCatalog.ts audience: words.audience",
      // `markReplaced`: the row, then the audit log.
      "./lib/onboardingCatalog.ts replacedBy: newId",
      "./lib/onboardingCatalog.ts replacedBy: newId",
      // The words of a paper that is loaded, on its draft.
      "./lib/paperWords.ts audience: v.string()",
      // Whether the words sent with one can be saved.
      './lib/paperWords.ts audience: audience === "contractor"',
      './lib/signPapers.ts audience: v.literal("contractor")',
      // What the tests save by hand.
      './lock.setup.ts audience: kind === "video" ? undefined : "contractor"',
      // What `tasks` returns, and its validator.
      "./onboarding.ts audience: v.union(audienceValidator, v.null())",
      "./onboarding.ts audience: task.audience ?? null",
      // What `choices` returns, and its validator.
      "./onboardingChoices.ts audience: task.audience ?? null",
      "./onboardingChoices.ts audience: v.union(audienceValidator, v.null())",
      // What `document` returns, and its validator.
      "./paperState.ts audience: v.union(audienceValidator, v.null())",
      "./paperState.ts audience: task.audience ?? null",
      "./schema.ts audience: v.optional(audienceValidator)",
      './schema.ts replacedBy: v.optional(v.id("onboardingTasks"))',
      // What `setTask` returns, its validator, and what it is given.
      "./starterTasks.ts audience",
      "./starterTasks.ts audience: task.audience ?? null",
      "./starterTasks.ts audience: v.optional(audience)",
      // The words of the test papers. Convex doesn't deploy that file.
      './testPaper.setup.ts audience: "contractor" as const',
    ]);

    // Replacing a whole row clears what it doesn't name, so nothing does that.
    const replaces = Object.entries(sources).filter(([, source]) =>
      /\bdb\s*\??\.\s*replace\b/.test(source),
    );
    expect(replaces.map(([file]) => file)).toEqual([]);

    // The search itself: what it finds, and that reading isn't in it.
    for (const [code, found] of [
      ["db.patch(id, { replacedBy: other })", "replacedBy: other"],
      ["db.patch(id, { at: now(), replacedBy })", "replacedBy"],
      ['db.patch(id, { "audience": who })', '"audience": who'],
      ['db.patch(id, { ["audience"]: who })', '["audience"]: who'],
      ["db.patch(id, { [`audience`]: who })", "[`audience`]: who"],
      ["const row = { x: { audience } }", "audience"],
      ["row.replacedBy = other", "row.replacedBy = other"],
      ['row["replacedBy"] = other', 'row["replacedBy"] = other'],
      ["const { kind, audience } = task; fits(kind, audience)"],
      ["if (task.audience === who) go(task.replacedBy)"],
      ["type Task = { audience: string } // { audience: who }"],
    ]) {
      expect(written(code as string), code).toEqual(found ? [found] : []);
    }
    // Each kind of file is read as what it is: only some can hold types or tags.
    const write = "db.patch(id, { replacedBy: other })";
    for (const [files, code] of [
      [["a.ts", "a.mts", "a.cts", "a.tsx"], `const id: string = "x"; ${write}`],
      [["a.jsx", "a.tsx"], `const tag = <p>x</p>; ${write}`],
      [["a.js", "a.mjs", "a.cjs"], write],
    ] as const) {
      for (const file of files) {
        expect(written(code, file), file).toEqual(["replacedBy: other"]);
      }
    }
  });

  test("only giving saves an assignment, nothing refuses every video, and only saving a resource links a task to it", () => {
    const giving = "./lib/onboardingAssign.ts";
    const catalog = "./lib/onboardingCatalog.ts";
    for (const [name, files] of [
      // `saveAssignment`, then what the tests save by hand. Convex doesn't
      // deploy those three files.
      [
        /\binsert\(\s*"onboardingAssignments"/g,
        [
          giving,
          "./lock.setup.ts",
          "./testHolders.setup.ts",
          "./testing.setup.ts",
        ],
      ],
      // Only accepted, for answers from before.
      [/\bvideosOff\b/g, [giving]],
    ] as const) {
      const found = Object.entries(sources).flatMap(([file, source]) =>
        Array.from(source.matchAll(name), () => file),
      );
      expect(found.sort(), String(name)).toEqual(files);
    }

    const links = Object.entries(sources).flatMap(([file, source]) =>
      written(source, file, ["resourceId"]).map((code) => `${file} ${code}`),
    );
    expect(links).toEqual([
      // What `tryOne` takes.
      './fileJobs.ts resourceId: v.id("resources")',
      // What `assign` takes.
      `${giving} resourceId: v.id("resources")`,
      // The files of a version that are checked, on their way to its row.
      `${catalog} resourceId`,
      // `saveResourceTask`: the task, its version, then the audit log.
      `${catalog} resourceId`,
      `${catalog} resourceId`,
      `${catalog} resourceId`,
      // What `onboardingLists.saveLists` takes.
      './lib/onboardingUsualLists.ts resourceId: v.id("resources")',
      // What the tests save by hand.
      "./lock.setup.ts resourceId",
      // A task and a version.
      './schema.ts resourceId: v.optional(v.id("resources"))',
      './schema.ts resourceId: v.optional(v.id("resources"))',
      // `starterTasks:setTask` says which video is behind a task.
      './starterTasks.ts resourceId: v.id("resources")',
      "./starterTasks.ts resourceId: resource._id",
    ]);
  });
});

const resource = (kind: "video" | "pdf" = "video") =>
  t.run((ctx) =>
    ctx.db.insert("resources", {
      kind,
      name: "How to clock in",
      topic: "Time clock",
      ...(kind === "pdf"
        ? { file: "pdf-file" }
        : {
            file: "resource-file",
            captions: "resource-captions",
            cover: "resource-cover",
          }),
      roles: [],
      people: [],
      createdBy: hr.id,
      updatedAt: 1,
    }),
  );

describe("the next version", () => {
  test.each(["video"] as const)(
    "%s: two in a row leave the earlier ones and every assignment as they were",
    async (kind) => {
      const taskId = await make(kind, "First");
      await assignTwice(taskId);
      const first = await stored();

      const second = await publish(taskId, " Second ", filesFor(kind, "two"));
      const between = await stored();
      const third = await publish(taskId, "Third", filesFor(kind, "three"));
      const after = await stored();

      expect(after.versions.map((v) => v.number)).toEqual([1, 2, 3]);
      expect(JSON.stringify(after.versions[0])).toBe(
        JSON.stringify(first.versions[0]),
      );
      expect(after.versions[1]).toEqual(between.versions[1]);
      expect(after.versions[1]).toMatchObject({
        ...filesFor(kind, "two"),
        _id: second,
        taskId,
        title: "Second",
      });
      expect(after.assignments).toEqual(first.assignments);
      expect(after.tasks).toEqual([
        {
          ...first.tasks[0],
          title: "Third",
          currentVersion: third,
          updatedAt: after.versions[2]?.createdAt,
        },
      ]);
      expect(after.audit.slice(1)).toMatchObject([
        {
          actorId: hr.id,
          action: "onboarding.task.versioned",
          recordId: taskId,
          before: {
            title: "First",
            versionId: first.versions[0]?._id,
            number: 1,
          },
          after: { title: "Second", versionId: second, number: 2 },
        },
        {
          action: "onboarding.task.versioned",
          before: { title: "Second", versionId: second, number: 2 },
          after: { title: "Third", versionId: third, number: 3 },
        },
      ]);
    },
  );

  test("each task counts its own versions", async () => {
    const one = await make("video", "One");
    await publish(one, "One", video("one-2"));
    const two = await make("video", "Two");
    // One more than the first task has, so that its count shows in the next.
    await publish(two, "Two", video("two-2"));
    await publish(two, "Two", video("two-3"));
    await publish(one, "One", video("one-3"));
    const { versions } = await stored();
    for (const taskId of [one, two]) {
      expect(
        versions.filter((v) => v.taskId === taskId).map((v) => v.number),
      ).toEqual([1, 2, 3]);
    }
  });

  test("a retired task takes none", async () => {
    const taskId = await make("sign");
    await retire(taskId);
    const before = await stored();
    await expect(tryPublish(taskId, "New", document("new"))).rejects.toThrow(
      "That task is retired",
    );
    expect(await stored()).toEqual(before);
  });
});

describe("files that can't belong to the kind", () => {
  const wrong: [string, (typeof KINDS)[number], () => TaskFiles][] = [
    ["a video in signing", "video", () => ({ ...video(), bucket: "signing" })],
    ...(["acknowledge", "sign"] as const).flatMap(
      (kind): [string, typeof kind, () => TaskFiles][] => [
        [
          `${kind} in resources`,
          kind,
          () => ({ ...document(), bucket: "resources" }),
        ],
        [
          `${kind} with captions`,
          kind,
          () => ({ ...document(), captions: pin("x") }),
        ],
        [
          `${kind} with a cover`,
          kind,
          () => ({ ...document(), cover: pin("x") }),
        ],
        [`${kind} with a length`, kind, () => ({ ...document(), seconds: 0 })],
      ],
    ),
    ["no key", "sign", () => document("")],
    [
      "a hash that is not SHA-256",
      "sign",
      () => ({ ...document(), file: { ...pin("x"), sha256: "abc" } }),
    ],
    [
      "a hash in capitals",
      "sign",
      () => ({ ...document(), file: { ...pin("x"), sha256: "A".repeat(64) } }),
    ],
    [
      "a size below zero",
      "sign",
      () => ({ ...document(), file: { ...pin("x"), bytes: -1 } }),
    ],
    [
      "captions with no size",
      "video",
      () => ({ ...video(), captions: { ...pin("x"), bytes: 0 } }),
    ],
    [
      "a hash with more after it",
      "sign",
      () => ({ ...document(), file: { ...pin("x"), sha256: "a".repeat(65) } }),
    ],
    [
      "a size that is no whole number",
      "sign",
      () => ({ ...document(), file: { ...pin("x"), bytes: 1.5 } }),
    ],
    [
      "a length without end",
      "video",
      () => ({ ...video(), seconds: Number.POSITIVE_INFINITY }),
    ],
    ["a negative length", "video", () => ({ ...video(), seconds: -1 })],
    [
      "a length that is no number",
      "video",
      () => ({ ...video(), seconds: NaN }),
    ],
  ];

  test.each(wrong)(
    "%s is refused and writes nothing",
    async (_, kind, files) => {
      const taskId = await make(kind);
      const before = await stored();
      // For its files, not for being a document.
      const cause = /^(?!.*made or changed here)/;
      await expect(tryMake(kind, "New", files())).rejects.toThrow(cause);
      await expect(tryPublish(taskId, "New", files())).rejects.toThrow(cause);
      expect(await stored()).toEqual(before);
    },
  );

  test("a document that names a resource is refused", async () => {
    const files = { ...document(), resourceId: await resource() };
    await expect(tryMake("sign", "New", files)).rejects.toThrow("one file");
  });

  test.each(["file", "captions", "cover"] as const)(
    "a resource's own %s is refused, whether or not the resource is named",
    async (part) => {
      const resourceId = await resource();
      await resource("pdf");
      const files = { ...video(), [part]: pin(`resource-${part}`) };
      const pdf = { ...video(), [part]: pin("pdf-file") };
      for (const from of [files, { ...files, resourceId }, pdf]) {
        await expect(make("video", "New", from)).rejects.toThrow("own copy");
      }
      expect((await stored()).versions).toEqual([]);
    },
  );
});

test.each(["link", "pdf"] as const)(
  "a video task can't come from a %s, but may from a video that is gone",
  async (kind) => {
    const resourceId = await resource();
    await t.run((ctx) => ctx.db.patch(resourceId, { kind }));
    const files = { ...video(), resourceId };
    await expect(make("video", "New", files)).rejects.toThrow("Only a video");
    expect((await stored()).versions).toEqual([]);
    await make("video", "Other", { ...video(), resourceId: await resource() });
    await t.run((ctx) => ctx.db.delete(resourceId));
    await make("video", "New", files);
  },
);

test.each([
  ["overdue", () => 1],
  ["due tomorrow", () => Date.now() + 86_400_000],
])("a file waiting to be deleted is refused: %s", async (_, deleteAt) => {
  await t.run((ctx) =>
    ctx.db.insert("looseFiles", {
      key: "secret/video-cover",
      deleteAt: deleteAt(),
    }),
  );
  await expect(make("video")).rejects.toThrow("own copy");
  expect((await stored()).versions).toEqual([]);
});

describe("renaming", () => {
  test("changes the task's title, no version and no assignment", async () => {
    const taskId = await make("video", "Old");
    await assignTwice(taskId);
    const before = await stored();
    expect(await rename(taskId, "  New ")).toBeNull();
    const after = await stored();
    expect(after.tasks).toEqual([
      {
        ...before.tasks[0],
        title: "New",
        updatedAt: after.tasks[0]?.updatedAt,
      },
    ]);
    expect(after.versions).toEqual(before.versions);
    expect(after.assignments).toEqual(before.assignments);
    expect(after.audit.slice(1)).toMatchObject([
      {
        actorId: hr.id,
        action: "onboarding.task.updated",
        recordId: taskId,
        before: { title: "Old" },
        after: { title: "New" },
      },
    ]);

    await rename(taskId, "New");
    expect(await stored()).toEqual(after);
  });

  test.each(["acknowledge", "sign"] as const)(
    "a document to %s keeps its title",
    async (kind) => {
      const taskId = await make(kind);
      const before = await stored();
      await expect(rename(taskId, "New")).rejects.toThrow(
        "A document's title changes only when a new version is published.",
      );
      expect(await stored()).toEqual(before);
    },
  );

  test.each([
    ["blank", "  ", "Enter a title."],
    ["only marks", "...", "Enter a title."],
    ["too long", "x".repeat(121), "120 characters"],
    ["one that turns the line around", "Safety\u202efdp", "hidden character"],
    ["one with a line break", "Safety\nfirst", "hidden character"],
    ["one with an emoji", "Heat \u26a0\ufe0f", "leave out emoji"],
  ])("a %s title is refused everywhere", async (_, title, message) => {
    const taskId = await make("video");
    const before = await stored();
    await expect(rename(taskId, title)).rejects.toThrow(message);
    await expect(tryMake("sign", title)).rejects.toThrow(message);
    await expect(publish(taskId, title, video("new"))).rejects.toThrow(message);
    expect(await stored()).toEqual(before);
  });
});

test("a title may have 120 characters, not counting spaces around it, also once retired", async () => {
  const taskId = await make("video");
  await retire(taskId);
  const title = "x".repeat(120);
  await rename(taskId, `  ${title}  `);
  expect((await stored()).tasks).toMatchObject([{ title, active: false }]);
});

test.each(KINDS)(
  "retiring a task (%s) keeps its versions and open assignments",
  async (kind) => {
    const taskId = await make(kind);
    await assignTwice(taskId);
    const before = await stored();
    expect(await retire(taskId)).toBeNull();
    const after = await stored();
    expect(after.tasks).toEqual([
      {
        ...before.tasks[0],
        active: false,
        updatedAt: after.tasks[0]?.updatedAt,
      },
    ]);
    expect(after.versions).toEqual(before.versions);
    expect(after.assignments).toEqual(before.assignments);
    expect(after.audit.slice(1)).toMatchObject([
      {
        actorId: hr.id,
        action: "onboarding.task.updated",
        recordId: taskId,
        before: { active: true },
        after: { active: false },
      },
    ]);

    await retire(taskId);
    expect(await stored()).toEqual(after);
  },
);

/** Retires a new task and brings it back, twice: only the first one counts. */
async function broughtBack(kind: (typeof KINDS)[number]) {
  const by = await whoBringsBack(kind);
  const taskId = await make(kind);
  await assignTwice(taskId);
  await retire(taskId);
  const before = await stored();
  expect(await unretire(taskId, by)).toBeNull();
  const after = await stored();
  expect(after.tasks).toEqual([
    {
      ...before.tasks[0],
      active: true,
      updatedAt: after.tasks[0]?.updatedAt,
    },
  ]);
  expect(after.versions).toEqual(before.versions);
  expect(after.assignments).toEqual(before.assignments);
  expect(after.audit.slice(2)).toMatchObject([
    {
      actorId: by.id,
      action: "onboarding.task.updated",
      recordId: taskId,
      before: { active: false },
      after: { active: true },
    },
  ]);

  await unretire(taskId, by);
  expect(await stored()).toEqual(after);
  return taskId;
}

test.each(["video"] as const)(
  "a retired task (%s) comes back as it was and takes its next version",
  async (kind) => {
    const taskId = await broughtBack(kind);
    await tryPublish(taskId, "Next", filesFor(kind, "next"));
    expect((await stored()).versions).toMatchObject([
      { taskId, number: 1 },
      { taskId, number: 2 },
    ]);
  },
);

test.each(DOCUMENTS)(
  "a retired document to %s comes back as it was and still refuses a next version",
  async (kind) => {
    const taskId = await broughtBack(kind);
    const before = await stored();
    await expect(
      tryPublish(taskId, "Next", document("next")),
    ).rejects.toMatchObject({ data: NO_DOCUMENT });
    expect(await stored()).toEqual(before);
  },
);

test("a refusal still counts once its document was retired, brought back and given a new version", async () => {
  const taskId = await make("sign");
  await assignTwice(taskId);
  const witness = await person(t, "owner");
  const refused = await t.run(async (ctx) => {
    const rows = await ctx.db.query("onboardingAssignments").collect();
    const open = rows.find((row) => row.state === "open") as (typeof rows)[0];
    await ctx.db.patch(open._id, {
      refusal: {
        by: hr.id,
        at: 2,
        givenOn: 2,
        how: "paper",
        witness: { userId: witness.id },
      },
    });
    return await ctx.db.get(open._id);
  });

  await retire(taskId);
  await expect(tryPublish(taskId, "New", document("new"))).rejects.toThrow(
    "That task is retired",
  );
  vi.stubEnv("ADMIN_OWNER_ID", witness.id);
  await unretire(taskId, witness);
  const versionId = await publish(taskId, "New", document("new"));

  const { tasks, versions } = await stored();
  expect(tasks).toMatchObject([{ _id: taskId, currentVersion: versionId }]);
  expect(versions[1]).toMatchObject({ _id: versionId, taskId });
  const found = await t.run((ctx) =>
    ctx.db
      .query("onboardingAssignments")
      .withIndex("by_user_task", (q) =>
        q.eq("userId", hr.id).eq("taskId", taskId),
      )
      .collect(),
  );
  expect(found.filter((row) => row.refusal)).toEqual([refused]);
});

describe("who may", () => {
  test("without onboarding.manage, nothing works and nothing is written", async () => {
    const tasks = [];
    for (const kind of KINDS) tasks.push({ kind, id: await make(kind) });
    await deny("onboarding.manage");
    const before = await stored();
    for (const { kind, id } of tasks) {
      await expect(tryMake(kind), kind).rejects.toThrow(NO_ACCESS);
      await expect(tryPublish(id, "New", filesFor(kind)), kind).rejects.toThrow(
        NO_ACCESS,
      );
      await expect(rename(id, "New"), kind).rejects.toThrow(NO_ACCESS);
      await expect(retire(id), kind).rejects.toThrow(NO_ACCESS);
      await expect(unretire(id), kind).rejects.toThrow(NO_ACCESS);
    }
    expect(await stored()).toEqual(before);
  });

  test("without onboarding.manage, a task that isn't there gets the same answer", async () => {
    const gone = await make("sign");
    await t.run((ctx) => ctx.db.delete(gone));
    await expect(tryPublish(gone, "New", document())).rejects.toThrow(
      "That task doesn't exist.",
    );
    await deny("onboarding.manage");
    await expect(tryPublish(gone, "New", document())).rejects.toThrow(
      NO_ACCESS,
    );
    await expect(rename(gone, "New")).rejects.toThrow(NO_ACCESS);
    await expect(retire(gone)).rejects.toThrow(NO_ACCESS);
    await expect(unretire(gone)).rejects.toThrow(NO_ACCESS);
  });

  test("without resources.manage, new videos don't work and documents stay refused", async () => {
    const film = await make("video");
    await deny("resources.manage");
    const before = await stored();
    await expect(make("video")).rejects.toThrow(NO_ACCESS);
    await expect(publish(film, "New", video("new"))).rejects.toThrow(NO_ACCESS);
    expect(await stored()).toEqual(before);

    const paper = await make("sign");
    await publish(paper, "Second", document("two"));
    await expect(tryMake("sign")).rejects.toThrow(NO_DOCUMENT);
    await expect(tryPublish(paper, "Third", document())).rejects.toThrow(
      NO_DOCUMENT,
    );
    await rename(film, "Renamed");
    await retire(film);
    expect((await stored()).tasks).toMatchObject([
      { title: "Renamed", active: false },
      { title: "Second" },
    ]);
  });

  test("a video is brought back by who manages resources or is an owner, and a document by who could before", async () => {
    const owner = await person(t, "owner");
    const developer = await person(t, "developer");
    vi.stubEnv("ADMIN_OWNER_ID", owner.id);
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer.id);
    const film = await make("video");
    const page = await make("acknowledge");
    const paper = await make("sign");
    const comesBack = async (taskId: Id<"onboardingTasks">, by = hr) => {
      await retire(taskId);
      await unretire(taskId, by);
      const task = await t.run((ctx) => ctx.db.get(taskId));
      expect(task).toMatchObject({ active: true });
    };
    const staysStopped = async (
      taskId: Id<"onboardingTasks">,
      by: typeof hr,
      data: string,
    ) => {
      await retire(taskId);
      const before = await stored();
      await expect(unretire(taskId, by)).rejects.toMatchObject({ data });
      expect(await stored()).toEqual(before);
    };
    const VIDEO =
      "Only somebody who manages Resources can bring this video back.";
    const PAPER =
      "Only an account that runs signing can bring this document back.";

    for (const by of [hr, developer, owner]) await comesBack(film, by);
    await staysStopped(paper, hr, PAPER);

    for (const { id } of [hr, developer, owner]) {
      await override(id, "resources.manage", "deny");
    }
    await staysStopped(film, hr, VIDEO);
    await staysStopped(film, developer, VIDEO);
    // An owner does it also without the permission.
    await comesBack(film, owner);
    await comesBack(page, hr);
    await staysStopped(paper, hr, PAPER);
    await comesBack(paper, developer);
  });

  test("someone signed out, or a worker, can't rename, retire or bring back", async () => {
    const taskId = await make("video");
    const worker = await person(t, "employee");
    const before = await stored();
    for (const [token, message] of [
      ["nobody", "Not signed in."],
      [worker.token, NO_ACCESS],
    ] as const) {
      await expect(
        t.mutation(api.onboarding.renameTask, { token, taskId, title: "New" }),
      ).rejects.toThrow(message);
      await expect(
        t.mutation(api.onboarding.retireTask, { token, taskId }),
      ).rejects.toThrow(message);
      await expect(
        t.mutation(api.onboarding.unretireTask, { token, taskId }),
      ).rejects.toThrow(message);
    }
    expect(await stored()).toEqual(before);
  });
});

describe("reading the tasks", () => {
  const list = (token = hr.token) => t.query(api.onboarding.tasks, { token });
  const byTitle = async (title: string) =>
    (await list()).find((task) => task.title === title);

  test("exactly nine fields, one more for a video, and nothing is written", async () => {
    const resourceId = await resource();
    const videoId = await make("video", "A video", { ...video(), resourceId });
    const signId = await makeFor("contractor", "sign", "Contract");
    const readId = await makeFor("both", "acknowledge", "Booklet");
    for (const id of [videoId, signId, readId]) await assignTwice(id);
    // Now the resource is hidden from them, and so is every way to its file.
    await deny("resources.manage");
    expect(
      await t.query(api.resources.get, { token: hr.token, id: resourceId }),
    ).toBeNull();
    const before = await stored();

    const same = {
      active: true,
      edition: null,
      replacement: null,
      notice: null,
    };
    expect(await list()).toStrictEqual([
      {
        ...same,
        taskId: videoId,
        kind: "video",
        title: "A video",
        audience: null,
        seconds: 90,
        video: { state: "notChecked", lengthMs: null },
      },
      {
        ...same,
        taskId: readId,
        kind: "acknowledge",
        title: "Booklet",
        audience: "both",
        seconds: null,
      },
      {
        ...same,
        taskId: signId,
        kind: "sign",
        title: "Contract",
        audience: "contractor",
        seconds: null,
      },
    ]);
    expect(await stored()).toEqual(before);
  });

  test("the same for everybody who may manage onboarding", async () => {
    await replaced();
    await make("video", "A video");
    const expected = await list();
    expect(expected).toHaveLength(3);
    const manager = await person(t, "manager");
    await override(manager.id, "onboarding.manage", "grant");
    const owner = await person(t, "owner");
    const developer = await person(t, "developer");
    for (const { token } of [owner, developer, manager]) {
      expect(await list(token)).toEqual(expected);
    }
  });

  test("refused without a session or the permission", async () => {
    await make("video");
    await expect(list("nobody")).rejects.toThrow("Not signed in.");
    for (const role of ["manager", "employee"] as const) {
      const { token } = await person(t, role);
      await expect(list(token), role).rejects.toThrow(NO_ACCESS);
    }
    await deny("onboarding.manage");
    await expect(list()).rejects.toThrow(NO_ACCESS);
  });

  test("no tasks is an empty list", async () => {
    expect(await list()).toEqual([]);
  });

  test("sorted by title, retired ones among them", async () => {
    for (const title of ["cherry", "Banana", "apple"]) {
      await make("video", title);
    }
    const banana = (await byTitle("Banana"))?.taskId;
    await retire(banana as Id<"onboardingTasks">);
    expect(await list()).toMatchObject([
      { title: "apple", active: true },
      { title: "Banana", active: false, replacement: null },
      { title: "cherry", active: true },
    ]);
  });

  test("a video has the title and length of now", async () => {
    const taskId = await make("video", "First");
    await publish(taskId, "Second", { ...video("two"), seconds: 120 });
    expect(await list()).toMatchObject([{ title: "Second", seconds: 120 }]);
    // A rename changes no version, so the two titles differ.
    await rename(taskId, "Renamed");
    expect((await stored()).versions[1]?.title).toBe("Second");
    expect(await list()).toMatchObject([{ title: "Renamed", seconds: 120 }]);
    await publish(taskId, "Third", { ...video("three"), seconds: undefined });
    expect(await list()).toMatchObject([{ title: "Third", seconds: null }]);
  });

  test("a video stays when its resource is deleted", async () => {
    const id = await resource();
    await make("video", "A video", { ...video(), resourceId: id });
    await t.mutation(api.resources.remove, {
      token: hr.token,
      id,
      typedName: "How to clock in",
    });
    expect(await t.run((ctx) => ctx.db.get(id))).toBeNull();
    expect(await list()).toMatchObject([{ title: "A video", seconds: 90 }]);
  });

  test("only a video deleted in Resources says so, also when it was stopped", async () => {
    const fromResources = async (title: string) => {
      const resourceId = await resource();
      const taskId = await make("video", title, { ...video(), resourceId });
      await t.run((ctx) => ctx.db.patch(taskId, { resourceId }));
      return { resourceId, taskId };
    };
    await fromResources("A");
    await retire((await fromResources("B")).taskId);
    const gone = await fromResources("C");
    const said = async () =>
      (await list()).map((task) => [task.active, task.video?.deleted]);
    const kept = [
      [true, undefined],
      [false, undefined],
    ];
    expect(await said()).toEqual([...kept, [true, undefined]]);
    await t.run((ctx) => ctx.db.delete(gone.resourceId));
    expect(await said()).toEqual([...kept, [false, true]]);
    await t.run((ctx) => ctx.db.patch(gone.taskId, { active: false }));
    expect(await said()).toEqual([...kept, [false, true]]);
  });

  test("a document that doesn't say who it is for isn't shown as for both", async () => {
    const taskId = await make("sign");
    await t.run((ctx) => ctx.db.patch(taskId, { audience: undefined }));
    expect((await list())[0]?.audience).toBeNull();
  });

  test("every replaced document names the newest one", async () => {
    const { oldId: a, newId: b } = await replaced("A", "B");
    await retire(b);
    const c = await makeFor("both", "acknowledge", "C");
    await replace(b, c);
    const shows = async (title: string, active: boolean) => {
      const newest = { taskId: c, title, active };
      expect(await list()).toMatchObject([
        { taskId: a, active: false, replacement: newest },
        { taskId: b, active: false, replacement: newest },
        { taskId: c, active, replacement: null },
      ]);
    };
    await shows("C", true);
    await publish(c, "C, 2027", document("next"));
    await shows("C, 2027", true);
    await retire(c);
    await shows("C, 2027", false);
  });

  test("links that go round in a circle name nothing", async () => {
    const { oldId: a, newId: b } = await replaced("A", "B");
    const { oldId: c } = await replaced("C", "D");
    // Nothing in the code can do this.
    await t.run(async (ctx) => {
      await ctx.db.patch(b, { replacedBy: a });
      await ctx.db.patch(c, { replacedBy: a });
    });
    expect(await list()).toMatchObject([
      { title: "A", replacement: null },
      { title: "B", replacement: null },
      { title: "C", replacement: null },
      { title: "D", replacement: null },
    ]);
  });
});

test("no audit row says where a file is kept, or its hash", async () => {
  for (const kind of KINDS) {
    const taskId = await make(kind);
    await publish(taskId, "Second", filesFor(kind, "secret/two"));
    if (kind === "video") await rename(taskId, "Third");
    await retire(taskId);
    await unretire(taskId, await whoBringsBack(kind));
  }
  const { audit } = await stored();
  expect(audit).toHaveLength(13);
  expect(JSON.stringify(audit)).not.toMatch(/secret|a{64}|b{64}|c{64}/);
});

test.each([
  ["renaming", true, (id: Id<"onboardingTasks">) => rename(id, "New")],
  ["retiring", true, retire],
  ["bringing back", false, (id: Id<"onboardingTasks">) => unretire(id)],
] as const)("%s notes when the task changed", async (_, active, change) => {
  const taskId = await make("video", "Old");
  await t.run((ctx) => ctx.db.patch(taskId, { active, updatedAt: 1 }));
  await change(taskId);
  expect((await stored()).tasks[0]?.updatedAt).toBeGreaterThan(1);
});

test("no public function takes or returns a file's key, size or hash", () => {
  type Registered = {
    isPublic?: boolean;
    exportArgs: () => string;
    exportReturns: () => string;
  };
  const functions = Object.entries(
    onboarding as unknown as Record<string, Registered>,
  ).filter(([, fn]) => fn.isPublic);
  expect(functions.length).toBeGreaterThan(0);
  for (const [name, fn] of functions) {
    // Giving a video says which one it is in Resources, once. Nothing else does.
    const named = argsOf(fn).match(/"resourceId"/g) ?? [];
    expect(named, name).toHaveLength(name === "assign" ? 1 : 0);
    const args = argsOf(fn).replace(/"resourceId"/g, "");
    // "null" is what a function with no `returns` gives: it could return a key.
    expect(fn.exportReturns(), "says what it returns").not.toBe("null");
    expect(args + fn.exportReturns()).not.toMatch(
      /"(any|key|sha256|hash|fingerprint|bytes|size|bucket|file|files|captions|cover|resourceId|createdBy|replacedBy)"/,
    );
    // They can show who a document is for, never set it.
    expect(argsOf(fn)).not.toMatch(/"audience"/);
  }
  // The helpers that do take them can't be called from outside.
  for (const helper of [makeTask, addVersion, markReplaced, saveResourceTask]) {
    expect(helper).not.toHaveProperty("isPublic");
  }
});

describe("every public function Convex deploys", () => {
  type Registered = {
    isPublic?: boolean;
    exportArgs: () => string;
    exportReturns: () => string;
  };
  const loaders = import.meta.glob<Record<string, Registered>>(
    ["./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "!./_generated/**"],
    // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
    { eager: false, exhaustive: true } as { eager: false },
  );
  let modules: Record<string, Record<string, Registered>> = {};
  // Without the `.ts` files whose own name has a second dot, such as this test:
  // those are never loaded. A dot in a folder's name doesn't count.
  beforeAll(async () => {
    const loaded = Object.entries(loaders)
      .filter(([file]) => !/\.[^/]*\.ts$/.test(file))
      .map(async ([file, load]) => [file, await load()] as const);
    modules = Object.fromEntries(await Promise.all(loaded));
  });
  const matching = (test: (fn: Registered, file: string) => boolean) =>
    Object.entries(modules).flatMap(([file, exported]) =>
      Object.entries(exported)
        .filter(([, fn]) => fn?.isPublic && test(fn, file))
        .map(([name]) => `${file} ${name}`),
    );
  const ofOnboarding = (file: string) => file.startsWith("./onboarding");

  test("only the calls for papers take a file's hash, none a stored size, and none of onboarding a key", () => {
    expect(matching((_, file) => ofOnboarding(file))).not.toEqual([]);
    // They only say which paper is meant. The server works it out again from the
    // file. `upload` takes the file itself, and no hash or size of it.
    expect(
      matching((fn) => /"(sha256|hash|fingerprint|bytes)"/.test(argsOf(fn))),
    ).toEqual([
      "./paperLook.ts check",
      "./paperPublishing.ts canPublish",
      "./paperPublishing.ts publish",
      "./paperUpload.ts upload",
      "./paperUpload.ts changeWords",
      "./paperUpload.ts throwAway",
    ]);
    // An upload of a resource does announce its size.
    expect(
      matching(
        (fn, file) =>
          ofOnboarding(file) &&
          /"(any|key|from|to|size|bucket)"/.test(argsOf(fn)),
      ),
    ).toEqual([]);
  });

  test("none of onboarding returns a key, but for openFile", () => {
    // "null" is a function that doesn't say what it returns.
    expect(
      matching(
        (fn, file) =>
          ofOnboarding(file) &&
          /^null$|"(any|key|etag|size|from|to|file|captions|cover|bucket)"/.test(
            fn.exportReturns(),
          ),
      ),
    ).toEqual(["./onboardingOpenFile.ts openFile"]);
  });
});

test.each(["hr", "owner"] as const)(
  "the old calls that copied a video are gone, for %s too",
  async (role) => {
    // Both may manage onboarding and resources, so only that they are gone
    // stops them.
    const { token } = role === "hr" ? hr : await person(t, role);
    const resourceId = await resource();
    const before = await stored();
    const file = { sha256: "a".repeat(64), bytes: 1000 };
    const target = { title: "New" };
    for (const [name, args] of [
      ["start", { token, resourceId }],
      ["finish", { token, resourceId, copyId: "1", file, target }],
    ] as const) {
      const call = makeFunctionReference<"mutation">(
        `onboardingCopies:${name}`,
      );
      await expect(t.mutation(call, args), name).rejects.toThrow(
        "Could not find module",
      );
    }
    expect(await stored()).toEqual(before);
  },
);

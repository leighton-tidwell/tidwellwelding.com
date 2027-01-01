import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import type { Audience, WorkType } from "./lib/onboarding";
import { makeTask } from "./lib/onboardingCatalog";
import type { Permission, Role } from "./lib/permissions";
import { ARGS_REFUSED } from "./lib/server";
import {
  person,
  saveDocument,
  saveGiven,
  setup,
  type T,
} from "./testing.setup";

type TaskId = Id<"onboardingTasks">;
type Entry = { taskId: TaskId } | { resourceId: Id<"resources"> };
type List = {
  role: Role;
  workType: WorkType;
  entries: Entry[];
  were: TaskId[];
};

const NO_ACCESS = "You do not have access to that.";
const NO_TASK = "That task doesn't exist.";
const NO_RESOURCE = "That resource doesn't exist.";
const CHANGED =
  "Not saved. Someone else changed the list for Employee, on payroll. Look at theirs before you save.";

let t: T;
let hr: { id: Id<"adminUsers">; token: string };
beforeEach(async () => {
  t = setup();
  hr = await person(t, "hr");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const pin = (key: string) => ({ key, sha256: "a".repeat(64), bytes: 1000 });
const paper = (
  title: string,
  audience: Audience = "both",
  kind: "acknowledge" | "sign" = "acknowledge",
) =>
  t.run((ctx) =>
    saveDocument(ctx, hr.id, {
      ...{ kind, title, audience },
      files: { bucket: "signing", file: pin(title) },
    }),
  );
const toSign = (title: string) => paper(title, "both", "sign");

const resource = (
  name: string,
  fields: Partial<Pick<Doc<"resources">, "kind" | "roles">> = {},
) =>
  t.run((ctx) =>
    ctx.db.insert("resources", {
      ...{ kind: "video", name, topic: "Time clock", file: name },
      ...{ roles: [], people: [], createdBy: hr.id, updatedAt: 1 },
      ...fields,
    }),
  );
/** A video's task, without a video in Resources. */
const looseVideo = (title: string) =>
  t.run(async (ctx) =>
    makeTask(ctx, await requireSession(ctx, hr.token), {
      ...{ kind: "video", title, audience: undefined },
      files: {
        ...{ bucket: "resources", file: pin(title), seconds: 90 },
        ...{ captions: pin(`${title}-c`), cover: pin(`${title}-p`) },
      },
    }),
  );
/** A video in Resources with its task. Only who manages resources sees it. */
async function video(title: string) {
  const taskId = await looseVideo(title);
  const resourceId = await resource(title);
  await t.run((ctx) => ctx.db.patch(taskId, { resourceId }));
  return { taskId, resourceId };
}
const retire = (taskId: TaskId) =>
  t.run((ctx) => ctx.db.patch(taskId, { active: false }));
const override = (
  userId: Id<"adminUsers">,
  permission: Permission,
  effect: "grant" | "deny",
) =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      ...{ userId, permission, effect, reason: "test" },
      ...{ grantedBy: hr.id, createdAt: 1 },
    }),
  );

const ids = (...taskIds: TaskId[]) => taskIds.map((taskId) => ({ taskId }));
/** The list for an employee on payroll, unless it says otherwise. */
const list = (
  entries: Entry[],
  were: TaskId[] = [],
  role: Role = "employee",
  workType: WorkType = "employee",
): List => ({ role, workType, entries, were });
const save = (lists: List[], token = hr.token) =>
  t.mutation(api.onboardingLists.saveLists, { token, lists });
/** What the refusal of a save says. */
async function refusal(lists: List[], token = hr.token) {
  const before = await saved();
  const error = await save(lists, token).then(
    () => "it was saved",
    (thrown: unknown) => thrown,
  );
  expect(await saved()).toEqual(before);
  if (!(error instanceof ConvexError)) throw error;
  return error.data;
}
/** All that saving may write. */
const saved = () =>
  t.run(async (ctx) => ({
    rows: await ctx.db.query("onboardingDefaults").collect(),
    audit: (await ctx.db.query("auditLog").collect()).filter(
      ({ action }) => action === "settings.onboardingDefaults",
    ),
  }));
/** What stands on a list now. */
const stored = async (
  role: Role = "employee",
  workType: WorkType = "employee",
) =>
  (await saved()).rows.find((r) => r.role === role && r.workType === workType)
    ?.taskIds;

describe("saving", () => {
  test("two lists in one save: the order sent, one row and one audit row each", async () => {
    const film = await video("Welcome");
    const a = await paper("A");
    const b = await paper("B");
    const given = await t.run((ctx) => saveGiven(ctx, hr.id, hr.id, a));
    const before = await t.run((ctx) => ctx.db.get(given));
    await save([
      list([{ taskId: b }, { resourceId: film.resourceId }, { taskId: a }]),
      list(ids(a), [], "hr", "contractor"),
    ]);
    const first = [b, film.taskId, a];
    await save([list(ids(a, b), first)]);

    const { rows, audit } = await saved();
    const on = { role: "employee", workType: "employee" };
    const other = { role: "hr", workType: "contractor" };
    expect(rows).toMatchObject([
      { ...on, taskIds: [a, b] },
      { ...other, taskIds: [a] },
    ]);
    expect(
      audit.map(({ actorId, before, after }) => ({ actorId, before, after })),
    ).toStrictEqual([
      {
        actorId: hr.id,
        before: { ...on, taskIds: [] },
        after: { ...on, taskIds: first },
      },
      {
        actorId: hr.id,
        before: { ...other, taskIds: [] },
        after: { ...other, taskIds: [a] },
      },
      {
        actorId: hr.id,
        before: { ...on, taskIds: first },
        after: { ...on, taskIds: [a, b] },
      },
    ]);
    // Who is here already keeps their tasks.
    const assignments = await t.run((ctx) =>
      ctx.db.query("onboardingAssignments").collect(),
    );
    expect(assignments).toEqual([before]);
  });

  test("the same save twice writes once, and a list can be emptied", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const film = await video("Welcome");
    const a = await paper("A");
    const entries = [{ resourceId: film.resourceId }, { taskId: a }];
    await save([list(entries)]);
    const once = await saved();
    expect(once.audit).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1000);
    // With what the page had before the first one, and with the newest.
    await save([list(entries)]);
    await save([list(entries, [film.taskId, a])]);
    expect(await saved()).toEqual(once);

    await save([list([], [film.taskId, a])]);
    expect(await stored()).toEqual([]);
  });

  test("50 tasks fit, and 51 are refused before anything about one", async () => {
    const all: TaskId[] = [];
    for (let i = 0; i < 51; i++) all.push(await paper(`Paper ${i}`));
    await retire(all[50] as TaskId);
    expect(await refusal([list(ids(...all))])).toBe(
      "Not saved. The list for Employee, on payroll can hold 50 tasks.",
    );
    await save([list(ids(...all.slice(0, 50)))]);
    expect(await stored()).toHaveLength(50);
  });
});

describe("who may save which list", () => {
  test.each<[Role, Role[]]>([
    ["hr", ["employee", "manager", "hr"]],
    ["owner", ["employee", "manager", "hr", "owner"]],
    ["developer", ["employee", "manager", "hr", "owner", "developer"]],
  ])("%s", async (role, may) => {
    const film = await video("Welcome");
    const { token } = role === "hr" ? hr : await person(t, role);
    const all: Role[] = ["employee", "manager", "hr", "owner", "developer"];
    for (const one of all) {
      const sent = [list(ids(film.taskId), [], one, "contractor")];
      if (may.includes(one)) await save(sent, token);
      else expect(await refusal(sent, token)).toBe(NO_ACCESS);
    }
    expect((await saved()).rows.map((row) => row.role)).toEqual(may);
  });

  test("needs onboarding.manage and the right to hand out the role", async () => {
    const sent = [list(ids(await paper("A")))];
    expect(await refusal(sent, "nobody")).toBe("Not signed in.");
    const manager = await person(t, "manager");
    await override(manager.id, "roles.assign", "grant");
    expect(await refusal(sent, manager.token)).toBe(NO_ACCESS);
    await override(hr.id, "roles.assign", "deny");
    expect(await refusal(sent)).toBe(NO_ACCESS);
  });

  test("one list they may not change is refused before anything else is said", async () => {
    const a = await paper("A");
    const old = await paper("Old");
    await save([list(ids(a))]);
    await retire(old);
    const changed = list(ids(old), [old]);
    const notTheirs = list(ids(old), [old], "owner");
    expect(await refusal([changed, notTheirs])).toBe(NO_ACCESS);
    expect(await refusal([notTheirs, changed])).toBe(NO_ACCESS);
  });
});

describe("somebody else saved meanwhile", () => {
  test("other tasks, another order, or the first list there", async () => {
    const a = await paper("A");
    const b = await paper("B");
    await save([list(ids(a, b))]);
    expect(await refusal([list(ids(a))])).toBe(CHANGED);
    expect(await refusal([list(ids(a), [a])])).toBe(CHANGED);
    expect(await refusal([list(ids(a), [b, a])])).toBe(CHANGED);
    await save([list(ids(a), [a, b])]);
    expect(await stored()).toEqual([a]);
  });

  test("is said before anything about a task on another list", async () => {
    const a = await paper("A");
    const old = await paper("Old");
    await save([list(ids(a))]);
    await retire(old);
    const changed = list(ids(old));
    const bad = list(ids(old), [], "manager");
    expect(await refusal([changed, bad])).toBe(CHANGED);
    expect(await refusal([bad, changed])).toBe(CHANGED);
  });
});

describe("a task that can't be on the list", () => {
  const on = { role: "employee", workType: "employee" };

  test("one no longer in use, also when nothing changed, and before who it is for", async () => {
    const a = await paper("A");
    const old = await paper("Old", "contractor");
    await save([list(ids(a))]);
    await retire(a);
    await retire(old);
    const says = (title: string) =>
      `Not saved. ${title} on the list for Employee, on payroll is no longer in use. Take it off, then save.`;
    expect(await refusal([list(ids(a), [a])])).toStrictEqual({
      ...{ message: says("A"), taskId: a },
      ...on,
    });
    expect(await refusal([list(ids(old, a), [a])])).toStrictEqual({
      ...{ message: says("Old"), taskId: old },
      ...on,
    });
  });

  test("a video no longer in use is named by the id that was sent", async () => {
    const film = await video("Welcome");
    await retire(film.taskId);
    expect(
      await refusal([list([{ resourceId: film.resourceId }])]),
    ).toStrictEqual({
      message:
        "Not saved. Welcome on the list for Employee, on payroll is no longer in use. Take it off, then save.",
      resourceId: film.resourceId,
      ...on,
    });
  });

  test.each<[Audience, WorkType, string, string]>([
    ["contractor", "employee", "Employee, on payroll", "contractors"],
    ["employee", "contractor", "Employee, contractor", "employees"],
  ])(
    "one for %s only, and then the good list isn't saved either",
    async (audience, workType, name, who) => {
      const a = await paper("A");
      const taskId = await paper("Rules", audience);
      const lists = [
        list(ids(a), [], "manager"),
        list(ids(a, taskId), [], "employee", workType),
      ];
      expect(await refusal(lists)).toStrictEqual({
        message: `Not saved. Rules on the list for ${name} is for ${who} only. Take it off, then save.`,
        ...{ taskId, role: "employee", workType },
      });
    },
  );

  test.each(["owner", "developer"] as const)(
    "a paper on a list for %s, whoever it is for",
    async (role) => {
      const { token } = await person(t, "developer");
      const taskId = await paper("Rules", "employee");
      const name = role === "owner" ? "Owner" : "Developer";
      expect(
        await refusal([list(ids(taskId), [], role, "contractor")], token),
      ).toStrictEqual({
        message: `Not saved. Rules is a paper. The list for ${name}, contractor can hold only videos. Take it off, then save.`,
        ...{ taskId, role, workType: "contractor" },
      });
    },
  );

  test("the same one twice, also as a task and as a video", async () => {
    const film = await video("Welcome");
    const twice =
      "Not saved. Welcome is on the list for Employee, on payroll twice. Take one off, then save.";
    const { taskId, resourceId } = film;
    expect(await refusal([list(ids(taskId, taskId))])).toBe(twice);
    expect(await refusal([list([{ taskId }, { resourceId }])])).toBe(twice);
  });
});

describe("a video they can't see", () => {
  const on = { role: "employee", workType: "employee" };
  /** HR, who then doesn't see a video that isn't shared with them. */
  const hide = () => override(hr.id, "resources.manage", "deny");

  test("gets the answer of one that isn't there", async () => {
    const hidden = await video("Hidden");
    const retired = await video("Retired");
    await retire(retired.taskId);
    const gone = await video("Gone");
    await t.run(async (ctx) => {
      await ctx.db.delete(gone.taskId);
      await ctx.db.delete(gone.resourceId);
    });
    const loose = await looseVideo("Loose");
    const link = await resource("Link", { kind: "link", roles: ["hr"] });
    const noTask = await resource("No task", { roles: ["hr"] });
    await hide();
    for (const taskId of [hidden.taskId, retired.taskId, gone.taskId, loose]) {
      expect(await refusal([list(ids(taskId))])).toStrictEqual({
        ...{ message: NO_TASK, taskId },
        ...on,
      });
    }
    for (const resourceId of [
      ...[hidden.resourceId, retired.resourceId, gone.resourceId],
      ...[link, noTask],
    ]) {
      expect(await refusal([list([{ resourceId }])])).toStrictEqual({
        ...{ message: NO_RESOURCE, resourceId },
        ...on,
      });
    }
  });

  test("may stay, move and come off where it is, and not come back", async () => {
    const { taskId, resourceId } = await video("Hidden");
    const a = await paper("A");
    await save([list(ids(taskId, a))]);
    await hide();
    await save([list(ids(a, taskId), [taskId, a])]);
    expect(await stored()).toEqual([a, taskId]);

    const none = { message: NO_TASK, taskId };
    // On another list, in the same save.
    expect(
      await refusal([
        list(ids(taskId), [a, taskId]),
        list(ids(taskId), [], "manager"),
      ]),
    ).toStrictEqual({ ...none, role: "manager", workType: "employee" });
    // Sent as the video, it counts as different from what is stored.
    expect(await refusal([list([{ taskId: a }, { resourceId }])])).toBe(
      CHANGED,
    );
    await save([list(ids(a), [a, taskId])]);
    expect(await refusal([list(ids(a, taskId), [a])])).toStrictEqual({
      ...none,
      ...on,
    });
    expect(await refusal([list(ids(a, taskId), [a, taskId])])).toBe(CHANGED);
  });
});

describe("a document to sign", () => {
  const ONLY_OWNER =
    "Not saved. Only the owner can put Contract on a list, because people sign it.";
  async function signers() {
    const owner = await person(t, "owner");
    const developer = await person(t, "developer");
    vi.stubEnv("ADMIN_OWNER_ID", owner.id);
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer.id);
    return { owner, developer };
  }

  test("is put on a list by the two accounts that run signing, and nobody else", async () => {
    const { owner, developer } = await signers();
    const taskId = await toSign("Contract");
    const sent = (role: Role) => [list(ids(taskId), [], role)];
    const says = { message: ONLY_OWNER, taskId, workType: "employee" };
    expect(await refusal(sent("hr"))).toStrictEqual({ ...says, role: "hr" });
    await save(sent("hr"), owner.token);
    await save(sent("manager"), developer.token);
    // An owner whose account doesn't run signing.
    vi.stubEnv("ADMIN_OWNER_ID", hr.id);
    expect(await refusal(sent("employee"), owner.token)).toStrictEqual({
      ...{ ...says, role: "employee" },
    });
  });

  test("HR can't by saying it was there, and hears that last", async () => {
    await signers();
    const taskId = await toSign("Contract");
    const a = await paper("A");
    expect(await refusal([list(ids(taskId), [taskId])])).toBe(CHANGED);
    await save([list(ids(a))]);
    expect(await refusal([list(ids(a, taskId), [a])])).toMatchObject({
      message: ONLY_OWNER,
    });
    await retire(taskId);
    expect(await refusal([list(ids(taskId), [a])])).toMatchObject({
      message: expect.stringContaining("is no longer in use"),
    });
  });

  test("HR can keep it, move it and take it off, and not put it back or on another list", async () => {
    const { owner } = await signers();
    const taskId = await toSign("Contract");
    const a = await paper("A");
    await save([list(ids(taskId, a))], owner.token);
    await save([list(ids(a, taskId), [taskId, a])]);
    expect(await stored()).toEqual([a, taskId]);
    expect(
      await refusal([list(ids(taskId), [], "employee", "contractor")]),
    ).toMatchObject({ message: ONLY_OWNER, workType: "contractor" });
    await save([list(ids(a), [a, taskId])]);
    expect(await refusal([list(ids(a, taskId), [a])])).toMatchObject({
      message: ONLY_OWNER,
    });
  });

  test("HR can put the W-9 on a list, and a paper to read", async () => {
    await signers();
    const w9 = await paper("W-9", "contractor");
    await t.run((ctx) => ctx.db.patch(w9, { kind: "taxform" }));
    const rules = await paper("Rules");
    await save([list(ids(w9, rules), [], "employee", "contractor")]);
    expect(await stored("employee", "contractor")).toEqual([w9, rules]);
  });
});

describe("a video they see but may not give", () => {
  const ONLY_MANAGERS =
    "Not saved. Only somebody who manages Resources can put Shared on a list.";

  test("can be kept, moved and taken off, and is put on a list only by who may give it", async () => {
    const { taskId, resourceId } = await video("Shared");
    await t.run((ctx) => ctx.db.patch(resourceId, { roles: ["hr", "owner"] }));
    const a = await paper("A");
    const owner = await person(t, "owner");
    for (const { id } of [hr, owner]) {
      await override(id, "resources.manage", "deny");
    }
    const on = { role: "employee", workType: "employee" };
    for (const sent of [{ taskId }, { resourceId }]) {
      expect(await refusal([list([sent])])).toStrictEqual({
        ...{ message: ONLY_MANAGERS, ...sent },
        ...on,
      });
    }

    await save([list(ids(taskId, a))], owner.token);
    await save([list(ids(a, taskId), [taskId, a])]);
    expect(await stored()).toEqual([a, taskId]);
    expect(
      await refusal([list(ids(taskId), [], "employee", "contractor")]),
    ).toMatchObject({ message: ONLY_MANAGERS, workType: "contractor" });
    await save([list(ids(a), [a, taskId])]);
    expect(await refusal([list(ids(a, taskId), [a])])).toMatchObject({
      message: ONLY_MANAGERS,
    });
  });
});

test("a call that doesn't fit is refused", async () => {
  const { taskId, resourceId } = await video("Welcome");
  const { were: _, ...noWere } = list(ids(taskId));
  const both = { taskId, resourceId };
  const required = { taskId, required: false };
  for (const lists of [
    [],
    [list(ids(taskId)), list([])],
    [noWere as List],
    [list([both])],
    [list([required])],
  ]) {
    expect(await refusal(lists)).toBe(ARGS_REFUSED);
  }
});

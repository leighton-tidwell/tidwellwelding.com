import { beforeEach, describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id, TableNames } from "../_generated/dataModel";
import schema from "../schema";
import { person, setup, type T } from "../testing.setup";
import { requireSession } from "./access";
import type { Audience, WorkType } from "./onboarding";
import { makeTask, markReplaced } from "./onboardingCatalog";
import type { Permission, Role } from "./permissions";

type TaskId = Id<"onboardingTasks">;

const NO_ACCESS = "You do not have access to that.";

let t: T;
let hr: { id: Id<"adminUsers">; token: string };
beforeEach(async () => {
  t = setup();
  hr = await person(t, "hr");
});

const pin = (key: string) => ({ key, sha256: "a".repeat(64), bytes: 1000 });
const document = (title: string, audience: Audience = "both") =>
  t.run(async (ctx) =>
    makeTask(ctx, await requireSession(ctx, hr.token), {
      kind: "sign",
      title,
      audience,
      files: { bucket: "signing", file: pin(title) },
    }),
  );
const video = (title: string) =>
  t.run(async (ctx) =>
    makeTask(ctx, await requireSession(ctx, hr.token), {
      kind: "video",
      title,
      audience: undefined,
      files: {
        bucket: "resources",
        file: pin(title),
        captions: pin(`${title}-captions`),
        cover: pin(`${title}-cover`),
        seconds: 90,
      },
    }),
  );
const retire = (taskId: TaskId) =>
  t.mutation(api.onboarding.retireTask, { token: hr.token, taskId });
/** Retires the old one and links it to the new one. */
async function replace(oldId: TaskId, newId: TaskId) {
  await retire(oldId);
  await t.run(async (ctx) =>
    markReplaced(ctx, await requireSession(ctx, hr.token), oldId, newId),
  );
}

const save = (role: Role, workType: WorkType, taskIds: TaskId[]) =>
  t.run((ctx) =>
    ctx.db.insert("onboardingDefaults", {
      role,
      workType,
      taskIds,
      updatedAt: 1,
    }),
  );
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

const read = (token = hr.token) =>
  t.query(api.onboarding.usualLists, { token });
/** What stands on one list. */
async function entries(role: Role, workType: WorkType) {
  const lists = await read();
  return lists.find((l) => l.role === role && l.workType === workType)?.entries;
}

const everything = () =>
  t.run(async (ctx) => {
    const names = Object.keys(schema.tables) as TableNames[];
    return Promise.all(names.map((name) => ctx.db.query(name).collect()));
  });

test("exactly these fields, in the stored order, empty lists too, and nothing is written", async () => {
  const film = await video("Welcome");
  const old = await document("Contract", "contractor");
  const next = await document("Agreement", "employee");
  await replace(old, next);
  // Neither by title nor by age.
  await save("manager", "employee", [next, film, old]);
  await save("hr", "contractor", []);
  const before = await everything();

  const empty = (role: Role, workType: WorkType) => ({
    role,
    workType,
    entries: [],
  });
  expect(await read()).toStrictEqual([
    empty("employee", "employee"),
    empty("employee", "contractor"),
    {
      role: "manager",
      workType: "employee",
      entries: [
        {
          taskId: next,
          title: "Agreement",
          kind: "sign",
          active: true,
          replacement: null,
        },
        {
          taskId: film,
          title: "Welcome",
          kind: "video",
          active: true,
          replacement: null,
        },
        {
          taskId: old,
          title: "Contract",
          kind: "sign",
          active: false,
          replacement: {
            taskId: next,
            title: "Agreement",
            active: true,
            fits: true,
          },
        },
      ],
    },
    empty("manager", "contractor"),
    empty("hr", "employee"),
    empty("hr", "contractor"),
  ]);
  expect(await everything()).toEqual(before);
});

describe("the document in place of an entry", () => {
  test("is the newest one, on every entry that was replaced", async () => {
    const a = await document("A");
    const b = await document("B");
    await save("employee", "employee", [a, b]);
    await replace(a, b);
    expect(await entries("employee", "employee")).toMatchObject([
      { taskId: a, replacement: { taskId: b, title: "B", active: true } },
      { taskId: b, active: true, replacement: null },
    ]);

    const c = await document("C");
    await replace(b, c);
    const newest = { taskId: c, title: "C", active: true, fits: true };
    expect(await entries("employee", "employee")).toMatchObject([
      { taskId: a, active: false, replacement: newest },
      { taskId: b, active: false, replacement: newest },
    ]);
  });

  test("says for each list whether it fits there, and whether it is in use", async () => {
    const old = await document("Old");
    const next = await document("New", "contractor");
    for (const workType of ["employee", "contractor"] as const) {
      await save("employee", workType, [old]);
    }
    await replace(old, next);
    const shows = async (active: boolean) => {
      const newest = { taskId: next, title: "New", active };
      expect(await entries("employee", "employee")).toMatchObject([
        { taskId: old, replacement: { ...newest, fits: false } },
      ]);
      expect(await entries("employee", "contractor")).toMatchObject([
        { taskId: old, replacement: { ...newest, fits: true } },
      ]);
    };
    await shows(true);
    await retire(next);
    await shows(false);
  });

  test("is null for one that was only retired", async () => {
    const taskId = await document("Old");
    await save("employee", "employee", [taskId]);
    await retire(taskId);
    expect(await entries("employee", "employee")).toMatchObject([
      { taskId, active: false, replacement: null },
    ]);
  });

  test("is null when the links go round in a circle", async () => {
    const a = await document("A");
    const b = await document("B");
    await save("employee", "employee", [a]);
    await replace(a, b);
    // markReplaced never makes one, so it is written straight to the table.
    await t.run((ctx) => ctx.db.patch(b, { replacedBy: a }));
    expect(await entries("employee", "employee")).toMatchObject([
      { taskId: a, replacement: null },
    ]);
  });
});

test("a video that was deleted in Resources is not in use, whatever its row says", async () => {
  const film = await video("Welcome");
  await save("employee", "employee", [film]);
  const resourceId = await t.run((ctx) =>
    ctx.db.insert("resources", {
      kind: "video",
      name: "Welcome",
      topic: "Time clock",
      file: "welcome",
      roles: [],
      people: [],
      createdBy: hr.id,
      updatedAt: 1,
    }),
  );
  await t.run((ctx) => ctx.db.patch(film, { resourceId }));
  const shows = async (active: boolean) =>
    expect(await entries("employee", "employee")).toMatchObject([
      { taskId: film, active },
    ]);
  await shows(true);
  // Without retiring the task, as a delete did before `resources.remove` retired it.
  await t.run((ctx) => ctx.db.delete(resourceId));
  await shows(false);
});

describe("who sees which lists", () => {
  const BELOW_OWNER = ["employee", "manager", "hr"];
  /** Every list there is has an entry that was replaced. */
  async function fillAll() {
    const old = await document("Old");
    await replace(old, await document("New"));
    for (const role of [...BELOW_OWNER, "owner", "developer"] as Role[]) {
      await save(role, "employee", [old]);
      await save(role, "contractor", [old]);
    }
  }

  test.each<[Role, string[]]>([
    ["hr", BELOW_OWNER],
    ["owner", [...BELOW_OWNER, "owner"]],
    ["developer", [...BELOW_OWNER, "owner", "developer"]],
  ])("%s gets only the lists they may change", async (role, seen) => {
    await fillAll();
    const { token } = role === "hr" ? hr : await person(t, role);
    const lists = await read(token);
    expect(lists.map((l) => `${l.role} ${l.workType}`)).toEqual(
      seen.flatMap((r) => [`${r} employee`, `${r} contractor`]),
    );
    for (const { entries } of lists) {
      expect(entries).toMatchObject([{ replacement: { title: "New" } }]);
    }
  });

  test("with onboarding.manage but not roles.assign, none", async () => {
    await fillAll();
    const manager = await person(t, "manager");
    await override(manager.id, "onboarding.manage", "grant");
    expect(await read(manager.token)).toEqual([]);
    await override(hr.id, "roles.assign", "deny");
    expect(await read()).toEqual([]);
  });

  test("denied a permission, none for a role that holds it", async () => {
    await fillAll();
    await override(hr.id, "signedpapers.read", "deny");
    expect((await read()).map((l) => `${l.role} ${l.workType}`)).toEqual([
      "employee employee",
      "employee contractor",
      "manager employee",
      "manager contractor",
    ]);
  });

  test("without onboarding.manage or a session it is refused", async () => {
    await fillAll();
    await expect(read("nobody")).rejects.toThrow("Not signed in.");
    const manager = await person(t, "manager");
    // The right to hand out roles alone is not enough.
    await override(manager.id, "roles.assign", "grant");
    await expect(read(manager.token)).rejects.toThrow(NO_ACCESS);
    await override(hr.id, "onboarding.manage", "deny");
    await expect(read()).rejects.toThrow(NO_ACCESS);
  });
});

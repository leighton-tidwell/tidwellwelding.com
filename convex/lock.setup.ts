import type { Doc, Id, TableNames } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { sha256Hex } from "./auth";
import type { TaskKind } from "./lib/onboarding";
import type { Role } from "./lib/permissions";
import {
  STARTER_KINDS,
  STARTER_SETS,
  type StarterKey,
} from "./lib/starterTasks";
import schema from "./schema";
import { approvedConsent, person, type T } from "./testing.setup";

/** The onboarding lock in tests. Every row is made by hand: no function of the
 * site turns the lock on. */

type UserId = Id<"adminUsers">;
type Assignment = Doc<"onboardingAssignments">;

/** Saves the lock setting. `null`: there is no row for it. */
export const setLock = (t: T, onboardingLock: boolean | null) =>
  t.run(async (ctx) => {
    const row = (await ctx.db.query("shopSettings").collect()).find(
      ({ key }) => key === "onboardingLock",
    );
    if (row) await ctx.db.delete(row._id);
    if (onboardingLock === null) return;
    await ctx.db.insert("shopSettings", {
      key: "onboardingLock",
      onboardingLock,
      updatedAt: 1,
    });
  });

/** Saves the two switches for signing. `null`: there is no row for them. */
export const setSwitches = (
  t: T,
  updatedBy: UserId,
  on: { signingOn: boolean; w9On: boolean } | null,
) =>
  t.run(async (ctx) => {
    for (const row of await ctx.db.query("signSettings").collect()) {
      await ctx.db.delete(row._id);
    }
    if (on) {
      await ctx.db.insert("signSettings", { ...on, updatedBy, updatedAt: 1 });
    }
  });

async function assignmentOf(ctx: MutationCtx, id: Id<"onboardingAssignments">) {
  const row = await ctx.db.get(id);
  if (!row) throw new Error("No such task");
  return row;
}

/** Gives somebody a made-up task, open and required unless `fields` says
 * otherwise. */
export const giveTask = (
  t: T,
  { userId, by }: { userId: UserId; by: UserId },
  kind: TaskKind,
  fields: Partial<Assignment> = {},
) =>
  t.run(async (ctx) => {
    const made = { title: `A made-up ${kind}`, createdBy: by };
    const taskId =
      fields.taskId ??
      (await ctx.db.insert("onboardingTasks", {
        ...made,
        kind,
        audience: kind === "video" ? undefined : "contractor",
        active: true,
        updatedAt: 1,
      }));
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...made,
      taskId,
      number: 1,
      bucket: kind === "video" ? "resources" : "signing",
      file: { key: `made-up-${taskId}`, sha256: "0".repeat(64), bytes: 1 },
      createdAt: 1,
    });
    return await ctx.db.insert("onboardingAssignments", {
      userId,
      taskId,
      versionId,
      kind,
      order: 1,
      assignedBy: by,
      assignedAt: 1,
      state: "open",
      ...fields,
    });
  });

/** Makes the video of a task one from Resources that was read and is ready to
 * start. Gives its resource. */
export const readyVideo = (
  t: T,
  id: Id<"onboardingAssignments">,
  lengthMs = 60_000,
) =>
  t.run(async (ctx) => {
    const { taskId, versionId, assignedBy } = await assignmentOf(ctx, id);
    const file = { key: `video-${id}` };
    const captions = { key: `captions-${id}` };
    const cover = { key: `cover-${id}` };
    const resourceId = await ctx.db.insert("resources", {
      kind: "video",
      name: "A made-up video",
      topic: "Other",
      file: file.key,
      roles: ["employee", "manager", "hr"],
      people: [],
      createdBy: assignedBy,
      updatedAt: 1,
    });
    await ctx.db.patch(taskId, { resourceId, currentVersion: versionId });
    await ctx.db.patch(versionId, { file, captions, cover });
    for (const { key } of [file, captions, cover]) {
      const read = { state: "ready", etag: "0a1b", size: 5 } as const;
      await ctx.db.insert("onboardingFiles", {
        ...{ key, ...read },
        ...(key === file.key && { lengthMs }),
      });
    }
    return resourceId;
  });

/** Makes a task a document to sign that is ready to be signed. Gives what a
 * browser sends for it. */
export const readyPaper = (t: T, id: Id<"onboardingAssignments">) =>
  t.run(async (ctx) => {
    const { taskId, versionId } = await assignmentOf(ctx, id);
    const statement = "I received the example.";
    const blob = new Blob(["A made-up paper."]);
    const sha256 = await sha256Hex(await blob.arrayBuffer());
    const key = await ctx.storage.store(blob);
    await ctx.db.patch(id, { kind: "sign" });
    await ctx.db.patch(taskId, { kind: "sign", currentVersion: versionId });
    await ctx.db.patch(versionId, { file: { key, sha256, bytes: blob.size } });
    await ctx.db.insert("signVersions", {
      ...{ versionId, act: "received", statement, pages: 1 },
      ...{ editionLabel: "1.0", editionDate: 1 },
      ...(await approvedConsent()),
    });
    return {
      ...{ assignmentId: id, typedName: "Wanda Example" },
      ...{ shownSha256: sha256, act: "received" as const },
      statementSha256: await sha256Hex(statement),
    };
  });

/** Ends a task as finished. */
export const finishTask = (t: T, id: Id<"onboardingAssignments">) =>
  t.run((ctx) => ctx.db.patch(id, { state: "done", finishedAt: 1 }));

/** A new contractor who was given every starter task of their role. The ones in
 * `open` are still to do. The lock setting is as it was, so off. */
export async function newHire(
  t: T,
  {
    role = "employee",
    open = ["6A"],
    ...fields
  }: { role?: Role; open?: StarterKey[] } & Pick<
    Partial<Assignment>,
    "dueOn"
  > = {},
) {
  const { id, token } = await person(t, role);
  const by = await t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      email: "giver@example.com",
      role: "owner",
      status: "invited",
      createdAt: 1,
    }),
  );
  const tasks: Partial<Record<StarterKey, Id<"onboardingAssignments">>> = {};
  for (const key of STARTER_SETS[role] ?? []) {
    const kind = STARTER_KINDS[key][0] ?? "video";
    const given = await giveTask(t, { userId: id, by }, kind, fields);
    if (!open.includes(key)) await finishTask(t, given);
    await t.run(async (ctx) => {
      const taskId = (await ctx.db.get(given))?.taskId;
      if (!taskId) throw new Error("No task");
      await ctx.db.insert("onboardingStarterTasks", {
        key,
        taskId,
        updatedAt: 1,
      });
    });
    tasks[key] = given;
  }
  const taskOf = (key: StarterKey) => {
    const given = tasks[key];
    if (!given) throw new Error(`No task for ${key}`);
    return given;
  };
  return {
    id,
    token,
    by,
    taskOf,
    finish: (key: StarterKey) => finishTask(t, taskOf(key)),
    account: (change: Partial<Doc<"adminUsers">>) =>
      t.run((ctx) => ctx.db.patch(id, change)),
  };
}
export type NewHire = Awaited<ReturnType<typeof newHire>>;

const TABLES = Object.keys(schema.tables) as TableNames[];

/** Every row and planned job there is, to see that a call changed nothing. */
export const everyRow = (t: T) =>
  t.run(async (ctx) => ({
    planned: await ctx.db.system.query("_scheduled_functions").collect(),
    rows: await Promise.all(TABLES.map((name) => ctx.db.query(name).collect())),
  }));

import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import type { FunctionArgs } from "convex/server";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { currentWording } from "./lib/consent";
import type { TaskFiles } from "./lib/onboardingCatalog";
import type { Role } from "./lib/permissions";
import { declaredArgs } from "./lib/server";
import schema from "./schema";

/** Shared by the backend tests. Convex does not deploy a file with two dots in
 * its name, so none of this reaches the backend. */

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.setup.ts",
  "!./**/*.d.ts",
]);

const PASSWORD = "a-long-enough-password";

/** What is saved for a document that was approved with the current consent
 * wording. */
export async function approvedConsent() {
  const { version, sha256 } = await currentWording();
  return { consentVersion: version, consentSha256: sha256 };
}

export function setup() {
  const t = convexTest(schema, modules);
  // auth.login is rate limited, so every sign-in needs the component.
  rateLimiterComponent.register(t);
  return t;
}
export type T = ReturnType<typeof setup>;

/** A signed-in account of the given role, set up through the real link. */
export async function person(
  t: T,
  role: Role,
): Promise<{ id: Id<"adminUsers">; token: string }> {
  const email = `${role}@example.com`;
  const id = await t.mutation(internal.auth.createAdminUser, {
    email,
    role,
    name: role,
  });
  const token = await t.mutation(internal.auth.issueSetupToken, { userId: id });
  await t.mutation(api.auth.setPassword, { token, password: PASSWORD });
  const result = await t.mutation(api.auth.login, {
    email,
    password: PASSWORD,
  });
  if (!result.ok || !result.token) throw new Error(`no sign-in for ${email}`);
  return { id, token: result.token };
}

/** The arguments a function declares, as JSON. For one made by lib/server,
 * `exportArgs()` says "any" whatever it takes. */
export function argsOf(fn: {
  exportArgs: () => string;
  [declaredArgs]?: unknown;
}): string {
  const declared = fn[declaredArgs] as { json: unknown } | undefined;
  return declared ? JSON.stringify(declared.json) : fn.exportArgs();
}

/** Saves a document with its version 1, as `makeTask` saves a video. That one
 * refuses a document, so a test that only needs one to be there makes it here.
 * Checks nothing. */
export async function saveDocument(
  ctx: MutationCtx,
  createdBy: Id<"adminUsers">,
  document: Pick<Doc<"onboardingTasks">, "title" | "audience"> & {
    kind: "acknowledge" | "sign";
    files: TaskFiles;
  },
): Promise<Id<"onboardingTasks">> {
  const { files, ...task } = document;
  const now = Date.now();
  const taskId = await ctx.db.insert("onboardingTasks", {
    ...task,
    active: true,
    createdBy,
    updatedAt: now,
  });
  const versionId = await ctx.db.insert("onboardingVersions", {
    ...files,
    taskId,
    number: 1,
    title: task.title,
    createdBy,
    createdAt: now,
  });
  await ctx.db.patch(taskId, { currentVersion: versionId });
  await writeAudit(ctx, {
    actorId: createdBy,
    action: "onboarding.task.created",
    recordId: taskId,
    after: { ...task, versionId, number: 1 },
  });
  return taskId;
}

/** Saves a document's next version, as `addVersion` saves a video's. */
export async function saveDocumentVersion(
  ctx: MutationCtx,
  createdBy: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
  { title, files }: { title: string; files: TaskFiles },
): Promise<Id<"onboardingVersions">> {
  const versions = await ctx.db
    .query("onboardingVersions")
    .withIndex("by_task", (q) => q.eq("taskId", taskId))
    .collect();
  const latest = versions.at(-1);
  if (!latest) throw new Error(`No version for task ${taskId}`);
  const now = Date.now();
  const number = latest.number + 1;
  const versionId = await ctx.db.insert("onboardingVersions", {
    ...files,
    taskId,
    number,
    title,
    createdBy,
    createdAt: now,
  });
  await ctx.db.patch(taskId, {
    title,
    currentVersion: versionId,
    updatedAt: now,
  });
  await writeAudit(ctx, {
    actorId: createdBy,
    action: "onboarding.task.versioned",
    recordId: taskId,
    before: {
      title: latest.title,
      versionId: latest._id,
      number: latest.number,
    },
    after: { title, versionId, number },
  });
  return versionId;
}

/** Saves a document's current version as given and open, whatever its kind and
 * whoever has it, for tests about what comes after giving. */
export async function saveGiven(
  ctx: MutationCtx,
  assignedBy: Id<"adminUsers">,
  userId: Id<"adminUsers">,
  taskId: Id<"onboardingTasks">,
): Promise<Id<"onboardingAssignments">> {
  const task = await ctx.db.get(taskId);
  if (!task?.currentVersion) throw new Error(`No version for task ${taskId}`);
  const rows = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_state", (q) => q.eq("userId", userId))
    .collect();
  return await ctx.db.insert("onboardingAssignments", {
    userId,
    taskId,
    versionId: task.currentVersion,
    kind: task.kind,
    order: Math.max(0, ...rows.map(({ order }) => order)) + 1,
    assignedBy,
    assignedAt: Date.now(),
    state: "open",
  });
}

type SetAll = FunctionArgs<typeof api.archive.setAll>;

/** Reads the list of what goes with a customer or a job, then agrees to it, as
 * the confirm screen does. */
export async function archiveAll(
  t: T,
  args: Pick<SetAll, "token" | "root"> & Partial<SetAll>,
): Promise<void> {
  const { token, root, archived = true } = args;
  const shown = await t.query(api.archive.preview, { token, root });
  await t.mutation(api.archive.setAll, {
    archived,
    seen: shown && "seen" in shown.plan ? shown.plan.seen : "",
    reason: archived ? { kind: "mistake" } : "It was the wrong one",
    ...args,
  });
}

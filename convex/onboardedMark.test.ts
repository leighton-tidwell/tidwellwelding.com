import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import { finishAssignment, saveEnding } from "./lib/onboarding";
import { person, setup, type T } from "./testing.setup";

type Person = Awaited<ReturnType<typeof person>>;
type Task = Id<"onboardingAssignments">;
type Fields = Partial<Doc<"onboardingAssignments">>;
type Account = Partial<Doc<"adminUsers">>;

const NOW = Date.UTC(2026, 11, 30, 18);
const LIST = {
  at: NOW - 1000,
  role: "employee",
  workType: "contractor",
} as const;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

/** Gives somebody an open task, required unless `fields` says otherwise. */
const give = (t: T, to: Person, fields: Fields = {}): Promise<Task> =>
  t.run(async (ctx) => {
    const kind = fields.kind ?? "acknowledge";
    const taskId = await ctx.db.insert("onboardingTasks", {
      kind,
      title: "Example",
      audience: "both",
      active: true,
      createdBy: to.id,
      updatedAt: 1,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      taskId,
      number: 1,
      title: "Example",
      bucket: "signing",
      file: { key: "example", sha256: "a".repeat(64), bytes: 1 },
      createdBy: to.id,
      createdAt: 1,
    });
    return ctx.db.insert("onboardingAssignments", {
      userId: to.id,
      taskId,
      versionId,
      kind,
      order: 0,
      assignedBy: to.id,
      assignedAt: 1,
      state: "open",
      ...fields,
    });
  });

const rowOf = async (t: T, id: Task) => {
  const row = await t.run((ctx) => ctx.db.get(id));
  if (!row) throw new Error("No such assignment");
  return row;
};
const change = (t: T, { id }: Person, fields: Account) =>
  t.run((ctx) => ctx.db.patch(id, fields));
const markOf = (t: T, { id }: Person) =>
  t.run(async (ctx) => (await ctx.db.get(id))?.onboardedAt ?? null);

/** The two ways a task ends: its own person finishes it, or HR closes it. */
type End = (t: T, worker: Person, hr: Person, task: Task) => Promise<void>;
const finish: End = async (t, worker, _hr, task) => {
  const row = await rowOf(t, task);
  await t.run(async (ctx) => {
    const access = await requireSession(ctx, worker.token);
    await finishAssignment(ctx, access, row, row.kind);
  });
};
const close: End = async (t, _worker, hr, task) => {
  await t.mutation(api.onboarding.closeTask, {
    token: hr.token,
    assignmentId: task,
    reason: "Did this at the other shop",
  });
};
const WAYS: [string, End][] = [
  ["finishing", finish],
  ["HR closing", close],
];

/** Somebody at work, without a stored work type, and HR. */
async function twoPeople(fields: Account = {}) {
  const t = setup();
  const worker = await person(t, "employee");
  const hr = await person(t, "hr");
  await change(t, worker, fields);
  return { t, worker, hr };
}

test.each(WAYS)(
  "%s the last required task marks the person, once",
  async (_, end) => {
    const { t, worker, hr } = await twoPeople({ starterList: LIST });
    const first = await give(t, worker);
    const last = await give(t, worker, { required: true });
    await give(t, worker, { required: false });
    await give(t, hr);

    await end(t, worker, hr, first);
    expect(await markOf(t, worker)).toBeNull();

    const ended = NOW + 60_000;
    vi.setSystemTime(ended);
    await end(t, worker, hr, last);
    const mark = await markOf(t, worker);
    expect(mark).toBeGreaterThanOrEqual(ended);
    expect(mark).toBeLessThan(ended + 1000);
    expect(await markOf(t, hr)).toBeNull();
    const row = await t.run((ctx) => ctx.db.get(worker.id));
    expect(row?.starterList).toEqual(LIST);

    vi.setSystemTime(ended + 60_000);
    await end(t, worker, hr, await give(t, worker));
    expect(await markOf(t, worker)).toBe(mark);
  },
);

test.each(WAYS)(
  "%s the last one marks nobody whose starter tasks weren't recorded",
  async (_, end) => {
    const { t, worker, hr } = await twoPeople();
    await end(t, worker, hr, await give(t, worker));
    expect(await markOf(t, worker)).toBeNull();

    await change(t, worker, { starterList: LIST });
    expect(await markOf(t, worker)).toBeNull();
    await end(t, worker, hr, await give(t, worker));
    expect(await markOf(t, worker)).not.toBeNull();
  },
);

test.each<[string, Account]>([
  ["another role", { starterList: { ...LIST, role: "manager" } }],
  ["another work type", { starterList: { ...LIST, workType: "employee" } }],
  [
    "a contractor who is on payroll now",
    { starterList: LIST, workType: "employee" },
  ],
  [
    "payroll",
    { starterList: { ...LIST, workType: "employee" }, workType: "employee" },
  ],
])("starter tasks for %s don't mark anybody", async (_, fields) => {
  const { t, worker, hr } = await twoPeople(fields);
  for (const [, end] of WAYS) {
    await end(t, worker, hr, await give(t, worker));
    expect(await markOf(t, worker)).toBeNull();
  }

  await change(t, worker, { starterList: LIST, workType: "contractor" });
  await finish(t, worker, hr, await give(t, worker));
  expect(await markOf(t, worker)).not.toBeNull();
});

test("ending an optional task never marks, whatever the caller passes on", async () => {
  const { t, worker, hr } = await twoPeople({ starterList: LIST });
  for (const [, end] of WAYS) {
    await end(t, worker, hr, await give(t, worker, { required: false }));
    expect(await markOf(t, worker)).toBeNull();
  }
  const optional = await rowOf(t, await give(t, worker, { required: false }));
  await t.run((ctx) =>
    saveEnding(ctx, { ...optional, required: true }, { state: "done" }),
  );
  expect(await markOf(t, worker)).toBeNull();

  await finish(t, worker, hr, await give(t, worker));
  expect(await markOf(t, worker)).not.toBeNull();
});

test("a required task that waits on a switch still holds the mark back", async () => {
  const { t, worker, hr } = await twoPeople({ starterList: LIST });
  const waiting = await give(t, worker, { kind: "taxform" });
  await expect(finish(t, worker, hr, waiting)).rejects.toThrow(
    "signed right now",
  );
  await finish(t, worker, hr, await give(t, worker));
  expect(await markOf(t, worker)).toBeNull();

  await close(t, worker, hr, waiting);
  expect(await markOf(t, worker)).not.toBeNull();
});

test("closing the last task of somebody whose account is off doesn't mark them", async () => {
  const { t, worker, hr } = await twoPeople({
    starterList: LIST,
    status: "deactivated",
  });
  await close(t, worker, hr, await give(t, worker));
  expect(await markOf(t, worker)).toBeNull();

  await change(t, worker, { status: "active" });
  expect(await markOf(t, worker)).toBeNull();
  await close(t, worker, hr, await give(t, worker));
  const mark = await markOf(t, worker);
  expect(mark).not.toBeNull();

  await change(t, worker, { status: "deactivated" });
  await close(t, worker, hr, await give(t, worker));
  expect(await markOf(t, worker)).toBe(mark);
});

test("the mark stays when the role and the work type change", async () => {
  const { t, worker, hr } = await twoPeople({ starterList: LIST });
  const owner = await person(t, "owner");
  await finish(t, worker, hr, await give(t, worker));
  const mark = await markOf(t, worker);
  expect(mark).not.toBeNull();

  const about = { token: owner.token, userId: worker.id };
  await t.mutation(api.people.setRole, { ...about, role: "manager" });
  await t.mutation(api.people.setWorkType, { ...about, workType: "employee" });
  const row = await t.run((ctx) => ctx.db.get(worker.id));
  expect(row).toMatchObject({
    role: "manager",
    workType: "employee",
    onboardedAt: mark,
  });
});

test.each(["paper", "declined"] as const)(
  "a last task that ends as %s marks the person too",
  async (state) => {
    const { t, worker, hr } = await twoPeople({ starterList: LIST });
    const row = await rowOf(t, await give(t, worker, { kind: "sign" }));
    await t.run((ctx) =>
      saveEnding(ctx, row, { state, ended: { by: hr.id, at: NOW } }),
    );
    expect(await markOf(t, worker)).not.toBeNull();
  },
);

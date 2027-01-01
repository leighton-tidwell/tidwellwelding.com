import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { person, setup, type T } from "../testing.setup";
import type { TaskKind } from "./onboarding";
import { isLockedNow, isLockedNowOrLater } from "./onboardingLockNow";
import type { Role } from "./permissions";
import type { StarterKey } from "./starterTasks";

type Account = Doc<"adminUsers">;
type Assignment = Doc<"onboardingAssignments">;
type UserId = Id<"adminUsers">;

let t: T;
let worker: UserId;
beforeEach(async () => {
  t = setup();
  worker = (await person(t, "employee")).id;
});
afterEach(() => {
  vi.useRealTimers();
});

const setting = (onboardingLock = true) =>
  t.run((ctx) =>
    ctx.db.insert("shopSettings", {
      key: "onboardingLock",
      onboardingLock,
      updatedAt: 1,
    }),
  );
const switches = (w9On: boolean) =>
  t.run((ctx) =>
    ctx.db.insert("signSettings", {
      w9On,
      updatedBy: worker,
      updatedAt: 1,
    }),
  );
const change = (fields: Partial<Account>, id = worker) =>
  t.run((ctx) => ctx.db.patch(id, fields));

const task = (kind: TaskKind) =>
  t.run((ctx) =>
    ctx.db.insert("onboardingTasks", {
      kind,
      title: `A ${kind}`,
      audience: kind === "video" ? undefined : "contractor",
      active: true,
      createdBy: worker,
      updatedAt: 1,
    }),
  );
/** Gives a task of its own when `fields` names none. */
const give = async (
  kind: TaskKind,
  fields: Partial<Assignment> = {},
  userId = worker,
) => {
  const taskId = fields.taskId ?? (await task(kind));
  return await t.run(async (ctx) => {
    const versionId = await ctx.db.insert("onboardingVersions", {
      taskId,
      number: 1,
      title: "Made up",
      bucket: "resources",
      file: { key: "made-up" },
      createdBy: worker,
      createdAt: 1,
    });
    return await ctx.db.insert("onboardingAssignments", {
      userId,
      taskId,
      versionId,
      kind,
      order: 1,
      assignedBy: worker,
      assignedAt: 1,
      state: "open",
      ...fields,
    });
  });
};
const SET = {
  w9: "taxform",
  pay: "acknowledge",
  safety: "sign",
  "6A": "video",
} as const satisfies Partial<Record<StarterKey, TaskKind>>;
type Key = keyof typeof SET;
const KEYS = Object.keys(SET) as Key[];

/** Puts a task behind each key of an employee, and gives the worker all of them
 * but `without`. The ones given are done. */
const starters = async (without?: Key) => {
  for (const key of KEYS) {
    const taskId = await task(SET[key]);
    await t.run((ctx) =>
      ctx.db.insert("onboardingStarterTasks", { key, taskId, updatedAt: 1 }),
    );
    if (key !== without) {
      await give(SET[key], { taskId, state: "done", finishedAt: 1 });
    }
  }
};
const clear = (key: Key) =>
  t.run(async (ctx) => {
    for (const row of await ctx.db.query("onboardingStarterTasks").collect()) {
      if (row.key === key) await ctx.db.delete(row._id);
    }
  });

/** The answer, and each table that was read for it. */
const answer = (id: UserId, isLocked: typeof isLockedNow) =>
  t.run(async (ctx) => {
    const row = await ctx.db.get(id);
    if (!row) throw new Error("No account");
    const read: string[] = [];
    const db = new Proxy(ctx.db, {
      get(target, name) {
        const method = Reflect.get(target, name);
        if (typeof method !== "function") return method;
        return (...args: unknown[]) => {
          read.push(name === "query" ? String(args[0]) : String(name));
          return method.apply(target, args);
        };
      },
    }) as QueryCtx["db"];
    return { locked: await isLocked({ db }, row), read };
  });
const ask = (id = worker) => answer(id, isLockedNow);
const locked = async (id?: UserId) => (await ask(id)).locked;

describe("with the setting off", () => {
  test.each([
    ["no row", async () => {}],
    ["a row that says off", () => setting(false)],
    ["two rows that say on", async () => [await setting(), await setting()]],
  ])("nobody is locked and nothing else is read: %s", async (_, set) => {
    await set();
    // It would throw on these two if it read them.
    await switches(true);
    await switches(true);
    await give("video");
    expect(await ask()).toEqual({ locked: false, read: ["shopSettings"] });
  });

  test.each(["open", "never given"])(
    "a document that is %s locks nobody without a row for the lock, and does with one",
    async (what) => {
      await starters("safety");
      if (what === "open") {
        const rows = await t.run((ctx) =>
          ctx.db.query("onboardingStarterTasks").collect(),
        );
        const taskId = rows.find(({ key }) => key === "safety")?.taskId;
        await give("sign", { taskId });
      }
      expect(await ask()).toEqual({ locked: false, read: ["shopSettings"] });
      // No row for the W-9's switch either.
      await setting();
      expect(await locked()).toBe(true);
    },
  );
});

describe("with the setting on", () => {
  beforeEach(async () => {
    await setting();
  });

  describe("who", () => {
    test.each<[string, Role, Partial<Account>]>([
      ["an owner", "owner", { workType: "contractor" }],
      ["a developer", "developer", { workType: "contractor" }],
      ["somebody on payroll", "manager", { workType: "employee" }],
      ["an account that is off", "hr", { status: "deactivated" }],
    ])("never %s, and their tasks aren't read", async (_, role, fields) => {
      const { id } = await person(t, role);
      await change(fields, id);
      await give("video", {}, id);
      expect(await ask(id)).toEqual({ locked: false, read: ["shopSettings"] });
    });

    test("somebody else's open task doesn't count", async () => {
      await starters();
      await give("video", {}, (await person(t, "manager")).id);
      expect(await locked()).toBe(false);
    });
  });

  describe("a new hire", () => {
    test("isn't locked once every starter task is done", async () => {
      await switches(true);
      await starters();
      expect(await locked()).toBe(false);
    });

    test("is locked with one open required task", async () => {
      await starters();
      await give("video");
      expect(await locked()).toBe(true);
    });

    test("isn't locked with an optional one", async () => {
      await starters();
      await give("video", { required: false });
      expect(await locked()).toBe(false);
    });

    test("is locked by an open task behind many ended ones", async () => {
      await starters();
      const taskId = await task("video");
      for (let i = 0; i < 300; i += 1) {
        await give("video", { taskId, state: "done", finishedAt: 1 });
      }
      expect(await locked()).toBe(false);
      await give("video", { taskId });
      expect(await locked()).toBe(true);
    });

    test.each(KEYS)("is locked when %s was never given", async (key) => {
      await switches(true);
      await starters(key);
      expect(await locked()).toBe(true);
    });

    test("a starter video they have only as optional locks until they finish it", async () => {
      await starters("6A");
      const taskId = await t.run(async (ctx) => {
        const all = await ctx.db.query("onboardingStarterTasks").collect();
        return all.find(({ key }) => key === "6A")?.taskId;
      });
      for (const state of ["open", "waived"] as const) {
        await give("video", { taskId, required: false, state });
        expect(await locked()).toBe(true);
      }
      await give("video", { taskId, required: false, state: "done" });
      expect(await locked()).toBe(false);
    });

    test.each(KEYS)("is locked when no task is behind %s", async (key) => {
      await switches(true);
      await starters();
      await clear(key);
      expect(await locked()).toBe(true);
    });

    test("is locked when the task behind a key is no longer in use", async () => {
      await starters();
      await t.run(async (ctx) => {
        const rows = await ctx.db.query("onboardingStarterTasks").collect();
        const row = rows.find(({ key }) => key === "6A");
        if (!row) throw new Error("No row");
        await ctx.db.patch(row.taskId, { active: false });
      });
      expect(await locked()).toBe(true);
    });
  });

  describe("the switches", () => {
    test.each([
      { w9On: false, waiting: ["w9"] },
      { w9On: true, waiting: [] },
    ])("W-9s $w9On", async ({ w9On, waiting }) => {
      await switches(w9On);
      await starters();
      for (const key of KEYS) {
        const counts = !waiting.includes(key);
        const open = await give(SET[key]);
        expect(await locked(), `open: ${key}`).toBe(counts);
        await t.run((ctx) => ctx.db.delete(open));
      }
      for (const key of KEYS) {
        const counts = !waiting.includes(key);
        const rows = await t.run((ctx) =>
          ctx.db.query("onboardingStarterTasks").collect(),
        );
        const row = rows.find((one) => one.key === key);
        if (!row) throw new Error("No row");
        await clear(key);
        expect(await locked(), `never given: ${key}`).toBe(counts);
        const { taskId } = row;
        await t.run((ctx) =>
          ctx.db.insert("onboardingStarterTasks", {
            key,
            taskId,
            updatedAt: 1,
          }),
        );
      }
    });

    test("two rows for them are an error, not an answer", async () => {
      await starters();
      await switches(true);
      await switches(true);
      await expect(locked()).rejects.toThrow("unique");
    });
  });

  // Midnight in Granbury is 6:00 in winter and 5:00 in summer, in UTC.
  test.each([
    ["winter", "2027-01-15", Date.UTC(2027, 0, 16, 6)],
    ["summer", "2027-07-15", Date.UTC(2027, 6, 16, 5)],
  ])(
    "a due date ends at midnight on the server's clock: %s",
    async (_, dueOn, midnight) => {
      await starters();
      await change({ onboardedAt: 1 });
      await give("video", { dueOn });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(midnight - 60_000);
      expect(await locked()).toBe(false);
      vi.setSystemTime(midnight - 1);
      expect(await locked()).toBe(false);
      vi.setSystemTime(midnight);
      expect(await locked()).toBe(true);
      vi.setSystemTime(midnight + 60_000);
      expect(await locked()).toBe(true);
    },
  );
});

describe("now or later, whatever the switches say", () => {
  const askLater = (id = worker) => answer(id, isLockedNowOrLater);

  test("with the setting off the answer is no, and nothing else is read", async () => {
    await give("video");
    expect(await askLater()).toEqual({ locked: false, read: ["shopSettings"] });
  });

  test.each<[string, Role, Partial<Account>]>([
    ["an owner", "owner", { workType: "contractor" }],
    ["a developer", "developer", { workType: "contractor" }],
    ["somebody on payroll", "manager", { workType: "employee" }],
  ])("never %s, and their tasks aren't read", async (_, role, fields) => {
    await setting();
    const { id } = await person(t, role);
    await change(fields, id);
    await give("video", {}, id);
    expect(await askLater(id)).toEqual({
      locked: false,
      read: ["shopSettings"],
    });
  });

  test.each(["active", "invited", "deactivated"] as const)(
    "an account that is %s",
    async (status) => {
      await setting();
      await change({ status, onboardedAt: 1 });
      await starters();
      expect((await askLater()).locked).toBe(false);
      await give("taxform", { dueOn: "2099-12-31" });
      expect((await askLater()).locked).toBe(true);
    },
  );

  test("the switches aren't read", async () => {
    await setting();
    await starters("w9");
    // Reading these two would throw.
    await switches(false);
    await switches(false);
    const later = await askLater();
    expect(later.locked).toBe(true);
    expect(later.read).not.toContain("signSettings");
  });
});

test("no code sets the setting", () => {
  const sources = import.meta.glob<string>(
    [
      "../**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
      "../../{src,scripts,.github}/**/*.{ts,tsx,js,mjs,sh,yml,yaml}",
      "../../{Makefile,package.json}",
      "!../_generated/**",
      // For tests only. Convex deploys neither.
      "!../**/*.{test,setup}.ts",
    ],
    // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
    {
      query: "?raw",
      import: "default",
      eager: true,
      exhaustive: true,
    } as { query: "?raw"; import: "default"; eager: true },
  );
  const files = Object.entries(sources);
  expect(Object.keys(sources)).toContain(
    "../../.github/workflows/deploy-production.yml",
  );
  // Only its own reader and the table's layout name it. The rest is an import.
  const naming = files.filter(([, text]) => /onboardingLock\b(?!")/.test(text));
  expect(naming.map(([file]) => file).sort()).toEqual([
    "../schema.ts",
    "./onboardingLock.ts",
  ]);
  expect(sources["./onboardingLock.ts"]).not.toMatch(
    /\.(insert|patch|replace)\(/,
  );
  // Every row that is made there has the key of another setting.
  const made = files.flatMap(([file, text]) =>
    [...text.matchAll(/insert\(\s*"shopSettings",\s*\{\s*key: (\w+)/g)].map(
      ([, key]) => `${file} ${key}`,
    ),
  );
  expect([...new Set(made)].sort()).toEqual([
    "../settings.ts LABOR_RATE_KEY",
    "../settings.ts PROPOSAL_DEFAULTS_KEY",
  ]);
  const inserts = files.flatMap(
    ([, text]) => text.match(/insert\(\s*"shopSettings"/g) ?? [],
  );
  expect(inserts).toHaveLength(made.length);
});

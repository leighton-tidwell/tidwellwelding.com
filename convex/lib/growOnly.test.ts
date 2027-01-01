import { type GenericValidator, type Validator, v } from "convex/values";
import { describe, expect, test } from "vitest";
import type { Id, TableNames } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import schema from "../schema";
import { setup, type T } from "../testing.setup";
import { GROW_ONLY } from "./growOnly";
import { internalMutation } from "./server";

const GROWS_ONLY = "Rows in this table are only ever added";
const TABLES = Object.keys(schema.tables) as TableNames[];
/** Written out, so that a table can't leave the list unnoticed. */
const GROWING: readonly string[] = [
  "auditLog",
  "onboardingVersions",
  "payRates",
  "signChecks",
  "signConsents",
  "signCorrections",
  "signFiles",
  "signOpens",
  "signRecords",
  "signVersions",
  "signWithdrawals",
  "taxForms",
  "timeEdits",
  "timesheetApprovals",
];
const OTHERS = TABLES.filter((table) => !GROWING.includes(table));

type Writer = Record<string, (...given: unknown[]) => Promise<unknown>>;
type Loose = Writer & { table: (name: string) => Writer };
/** Convex's own types stop most of this, so it is written without them. */
const loose = (ctx: MutationCtx) => ctx.db as unknown as Loose;

/** Each way Convex has to change or remove a row. */
const WAYS: Record<
  string,
  (db: Loose, table: string, id: string, row: object) => Promise<unknown>
> = {
  "patch(id)": async (db, _, id, row) => db.patch?.(id, row),
  "patch(table, id)": async (db, table, id, row) => db.patch?.(table, id, row),
  "table().patch(id)": async (db, table, id, row) =>
    db.table(table).patch?.(id, row),
  "replace(id)": async (db, _, id, row) => db.replace?.(id, row),
  "replace(table, id)": async (db, table, id, row) =>
    db.replace?.(table, id, row),
  "table().replace(id)": async (db, table, id, row) =>
    db.table(table).replace?.(id, row),
  "delete(id)": async (db, _, id) => db.delete?.(id),
  "delete(table, id)": async (db, table, id) => db.delete?.(table, id),
  "table().delete(id)": async (db, table, id) => db.table(table).delete?.(id),
};

/** Hands `ctx` on to `way`, as a function does to a helper in this folder. */
const change = internalMutation({
  args: { way: v.string(), table: v.string(), id: v.string() },
  handler: async (ctx, { way, table, id }) => {
    const { _id, _creationTime, ...row } =
      (await ctx.db.get(id as Id<TableNames>)) ?? {};
    await WAYS[way]?.(loose(ctx), table, id, row);
    return null;
  },
});
const add = internalMutation({
  args: { table: v.string(), row: v.any() },
  handler: async (ctx, { table, row }) => await loose(ctx).insert?.(table, row),
});

/** Runs a function made here, which `t.mutation` can't find by name. */
async function run(t: T, fn: unknown, args: object): Promise<string> {
  const { invokeMutation } = fn as {
    invokeMutation: (args: string) => Promise<string>;
  };
  // Caught in here, so that anything it wrote before it threw would stay.
  const { answer, refused } = await t.run(async () => {
    try {
      return { answer: await invokeMutation(JSON.stringify([args])) };
    } catch (error) {
      return { refused: String(error) };
    }
  });
  if (answer === undefined) throw new Error(refused);
  return JSON.parse(answer);
}

/** The least that `validator` takes. A row it needs in another table is added
 * first. */
async function least(t: T, validator: GenericValidator): Promise<unknown> {
  const it = validator as Validator<unknown, "required", string>;
  switch (it.kind) {
    case "id":
      return it.tableName === "_storage"
        ? await t.run((ctx) => ctx.storage.store(new Blob(["made up"])))
        : await addTo(t, it.tableName as TableNames);
    case "any":
    case "string":
      return "made up";
    case "float64":
      return 1;
    case "boolean":
      return true;
    case "bytes":
      // How Convex writes bytes in JSON, which `run` sends.
      return { $bytes: "AA==" };
    case "null":
      return null;
    case "array":
      return [];
    case "literal":
      return it.value;
    case "union":
      return it.members[0] && (await least(t, it.members[0]));
    case "object": {
      const row: Record<string, unknown> = {};
      for (const [name, field] of Object.entries(it.fields)) {
        if (field.isOptional === "required") row[name] = await least(t, field);
      }
      return row;
    }
    default:
      throw new Error(`No made-up value for ${it.kind}`);
  }
}
async function addTo(t: T, table: TableNames): Promise<string> {
  const row = await least(t, schema.tables[table].validator);
  return await run(t, add, { table, row });
}
const rows = (t: T, table: TableNames) =>
  t.run((ctx) => ctx.db.query(table).collect());

test("the tables that only grow are these", () => {
  expect([...GROW_ONLY].sort()).toEqual(GROWING);
});

describe.each(GROWING as TableNames[])("%s", (table) => {
  test("takes a row, and then nothing changes or removes it", async () => {
    const t = setup();
    const id = await addTo(t, table);
    const before = await rows(t, table);
    expect(before.map((row) => row._id)).toContain(id);
    for (const way of Object.keys(WAYS)) {
      const tried = run(t, change, { way, table, id });
      await expect(tried, way).rejects.toThrow(GROWS_ONLY);
      // The ID counts, whatever table is named with it.
      const other = run(t, change, { way, table: "customers", id });
      await expect(other, way).rejects.toThrow(GROWS_ONLY);
    }
    expect(await rows(t, table)).toEqual(before);
  });
});

test("a long text that the database takes for a row's ID is refused too", async () => {
  const t = setup();
  const id = await addTo(t, "auditLog");
  const remove = internalMutation({
    args: { text: v.string() },
    handler: async (ctx, { text }) => await loose(ctx).delete?.(text),
  }) as unknown as { _handler: (ctx: object, args: object) => unknown };
  /** With a lookup of our own, which convex-test can't do. */
  const removed = t.run(async (ctx) => {
    const db = { ...ctx.db, normalizeId: () => id };
    return await remove._handler({ db }, { text: id.padEnd(100) });
  });
  await expect(removed).rejects.toThrow(GROWS_ONLY);
});

test("a row in every other table can still change and go", async () => {
  expect(OTHERS).toHaveLength(TABLES.length - GROWING.length);
  const t = setup();
  for (const table of OTHERS) {
    for (const way of Object.keys(WAYS)) {
      const id = await addTo(t, table);
      await run(t, change, { way, table, id });
      const left = (await rows(t, table)).some((row) => row._id === id);
      expect(left, `${table}: ${way}`).toBe(!way.includes("delete"));
    }
  }
});

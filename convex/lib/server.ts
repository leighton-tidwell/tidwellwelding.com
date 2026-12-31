import type { GenericDatabaseReader } from "convex/server";
import {
  asObjectValidator,
  ConvexError,
  type GenericValidator,
  type PropertyValidators,
} from "convex/values";
import { validate } from "convex-helpers/validators";
import type { DataModel } from "../_generated/dataModel";
import * as server from "../_generated/server";
import { GROW_ONLY } from "./growOnly";

export type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";

/** The one answer to arguments that don't fit what a function declares. */
export const ARGS_REFUSED =
  "That request isn't one we understand. Reload the page and try again.";

/** What code gets that tries to change or remove a row that has to stay. */
export const GROWS_ONLY = "Rows in this table are only ever added";

/** Where a function made here keeps the arguments it declares. Convex itself
 * is told of none, so `exportArgs()` only says "any". */
export const declaredArgs = Symbol.for("declaredArgs");

type Ctx = { db?: Db };
type Definition = {
  args?: PropertyValidators | GenericValidator;
  handler: (ctx: Ctx, args: unknown) => unknown;
};

/** `validate` lets an object with a prototype of its own through. A `__proto__`
 * field that holds a text or a number never gets here: Convex drops it. */
function isPlainObject(value: unknown): value is object {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function isPlain(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  if (value instanceof ArrayBuffer) return true;
  if (!Array.isArray(value) && !isPlainObject(value)) return false;
  return Object.values(value).every(isPlain);
}

/** Convex's IDs are at most 37 characters long. */
export const LONGEST_ID = 64;

type Lookup = { normalizeId: (table: never, id: string) => unknown };
type Write = (...given: unknown[]) => Promise<unknown>;
type Writer = { [name in "patch" | "replace" | "delete"]?: Write } & {
  table?: (name: string) => Writer;
};
/** A query's database has none of the writer's. */
type Db = GenericDatabaseReader<DataModel> & Writer;

/** The same reader with its lookup of IDs changed, also for the system tables.
 * A reader is a plain object, so everything else in the copy is the original. */
function withLookup(
  db: Db,
  change: (lookup: Lookup["normalizeId"]) => Lookup["normalizeId"],
): Db {
  const changed = <Reader extends Lookup>(reader: Reader): Reader => ({
    ...reader,
    normalizeId: change(reader.normalizeId),
  });
  return { ...changed(db), system: changed(db.system) };
}

/** The database that a function gets: a text too long to be an ID isn't looked
 * up. The answer is null, as for an ID that was never there. */
const shortOnly = (db: Db) =>
  withLookup(
    db,
    (lookup) => (table, id) =>
      id.length <= LONGEST_ID ? lookup(table, id) : null,
  );

/** For arguments: an ID counts only if the lookup gives back the exact text
 * that was sent. */
const exactOnly = (db: Db) =>
  withLookup(
    db,
    (lookup) => (table, id) => (lookup(table, id) === id ? id : null),
  );

function fits(args: GenericValidator, given: unknown[], { db }: Ctx): boolean {
  try {
    // An action has no database, so there an ID is only checked to be text.
    return (
      given.length === 1 &&
      isPlainObject(given[0]) &&
      isPlain(given[0]) &&
      validate(args, given[0], db ? { db: exactOnly(db) } : {})
    );
  } catch {
    return false;
  }
}

/** Makes the writer refuse to change or remove a row of a table that only
 * grows. Every text it is given counts, a table's name and an ID alike, so it
 * doesn't matter in which of Convex's forms it is called. */
function onlyAdds<W extends Writer>(writer: W, db: Db): W {
  const refused = (given: unknown) =>
    typeof given === "string" &&
    GROW_ONLY.some((table) => given === table || db.normalizeId(table, given));
  for (const name of ["patch", "replace", "delete"] as const) {
    const write = writer[name]?.bind(writer);
    if (!write) continue;
    writer[name] = async (...given) => {
      if (given.some(refused)) throw new Error(GROWS_ONLY);
      return await write(...given);
    };
  }
  return writer;
}

/** The same database, but it only adds to the tables in ./growOnly.ts. */
function guarded(db: Db): Db {
  const writer = onlyAdds({ ...db }, db);
  // Convex's types don't have `db.table(name)` yet, but it is there.
  const { table } = db;
  if (table) writer.table = (name) => onlyAdds(table(name), db);
  return writer;
}

/** The same builder, with one strict check of the arguments in front. The
 * database that the function gets has the limit on IDs, and only adds to the
 * tables that keep a record. */
function checked<Builder>(build: Builder): Builder {
  const register = build as (definition: Definition) => object;
  const make = ({ args: declared, handler, ...rest }: Definition) => {
    if (!declared) throw new Error("A function has to declare its args");
    const args = asObjectValidator(declared) as GenericValidator;
    // It takes all that was sent: a request can hold more than one argument.
    const check = (sent: Ctx, ...given: unknown[]) => {
      // `guarded` goes first: it has to know a row by any text that Convex takes
      // for its ID, however long.
      const db = sent.db && shortOnly(guarded(sent.db));
      const ctx = db ? { ...sent, db } : sent;
      if (!fits(args, given, ctx)) throw new ConvexError(ARGS_REFUSED);
      return handler(ctx, given[0]);
    };
    return Object.assign(register({ ...rest, handler: check }), {
      [declaredArgs]: args,
    });
  };
  return make as Builder;
}

/** Use these instead of the ones in `_generated/server`. */
export const query = checked(server.query);
export const mutation = checked(server.mutation);
export const action = checked(server.action);
export const internalQuery = checked(server.internalQuery);
export const internalMutation = checked(server.internalMutation);
export const internalAction = checked(server.internalAction);

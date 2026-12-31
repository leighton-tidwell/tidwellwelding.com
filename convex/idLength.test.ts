import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as adminQuotes from "./adminQuotes";
import * as archive from "./archive";
import * as customers from "./customers";
import * as invoices from "./invoices";
import * as jobs from "./jobs";
import * as onboardingOpenFile from "./onboardingOpenFile";
import * as packingSlips from "./packingSlips";
import * as resources from "./resources";
import * as shopQuotes from "./shopQuotes";
import { person, setup, type T } from "./testing.setup";

const file = (id: string) => ({ id, part: "file" });
const root = (kind: string) => (id: string) => ({ root: { kind, id } });
const only = (id: string) => ({ id });
/** The functions that take an ID as text, because it comes from an address, with
 * what each is sent. */
const TAKE_TEXT: [string, unknown, (id: string) => object][] = [
  ["adminQuotes.get", adminQuotes.get, only],
  ["archive.preview, a customer", archive.preview, root("customer")],
  ["archive.preview, a job", archive.preview, root("job")],
  ["customers.get", customers.get, only],
  ["invoices.get", invoices.get, only],
  ["jobs.get", jobs.get, only],
  ["onboardingOpenFile.openFile", onboardingOpenFile.openFile, file],
  ["packingSlips.get", packingSlips.get, only],
  ["resources.fileFor", resources.fileFor, file],
  ["resources.get", resources.get, only],
  ["resources.openFile", resources.openFile, file],
  ["resources.openUpload", resources.openUpload, only],
  ["resources.uploadFor", resources.uploadFor, only],
  ["shopQuotes.get", shopQuotes.get, only],
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** Runs a function on the real database, and counts the IDs it looks up. */
async function ask(t: T, fn: unknown, args: object) {
  const { _handler } = fn as {
    _handler: (ctx: object, args: object) => Promise<unknown>;
  };
  const lookup = vi.fn();
  const answer = await t.run(async (ctx) => {
    const normalizeId = (table: never, id: string) => {
      lookup(id);
      return ctx.db.normalizeId(table, id);
    };
    return await _handler({ ...ctx, db: { ...ctx.db, normalizeId } }, args);
  });
  return { answer, lookups: lookup.mock.calls.length };
}

test.each(TAKE_TEXT)(
  "%s has no row for a text too long to be an ID",
  async (_, fn, args) => {
    const t = setup();
    const { token } = await person(t, "owner");
    const none = { answer: null, lookups: 1 };
    expect(await ask(t, fn, { token, ...args("a".repeat(64)) })).toEqual(none);
    const long = await ask(t, fn, { token, ...args("a".repeat(65)) });
    expect(long).toEqual({ answer: null, lookups: 0 });
  },
);

test("resources.fileFor answers null for an unknown token and for an ID with no row", async () => {
  const t = setup();
  const { token } = await person(t, "owner");
  const id = await t.run((ctx) =>
    ctx.db.insert("looseFiles", { key: "a", deleteAt: 1 }),
  );
  const asked = (as: string) =>
    ask(t, resources.fileFor, { token: as, ...file(id) });
  expect(await asked("nobody")).toEqual({ answer: null, lookups: 0 });
  expect(await asked(token)).toEqual({ answer: null, lookups: 1 });
});

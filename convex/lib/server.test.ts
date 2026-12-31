import { convexToJson, type Value, v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { TableNames } from "../_generated/dataModel";
import * as auth from "../auth";
import schema from "../schema";
import { confirmPassword } from "../signing";
import { person, setup, type T } from "../testing.setup";
import {
  ARGS_REFUSED,
  action,
  GROWS_ONLY,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./server";

const PASSWORD = "a-long-enough-password";
const MADE_UP = "MADE-UP-VALUE";
const EMAIL = "nobody@example.com";

beforeEach(() => {
  // The rate limiter's window starts at a random moment, which could end it
  // during a test.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type Invoke = (...args: string[]) => Promise<string>;
/** Runs a function on the text of a request. `t.query` and `t.mutation` always
 * send one object, so they can't send most of what is tried here. */
async function send(t: T, fn: unknown, args: string): Promise<unknown> {
  const { invokeQuery, invokeMutation, invokeAction } = fn as Record<
    string,
    Invoke
  >;
  const invoke = invokeQuery ?? invokeMutation ?? invokeAction;
  if (!invoke) throw new Error("not a function of Convex");
  let answer: Promise<string> | undefined;
  // Settled in here, so that anything it wrote before it threw would stay.
  await t.run(async () => {
    // An action is also given the ID of the request.
    answer = invoke === invokeAction ? invoke("1", args) : invoke(args);
    await Promise.allSettled([answer]);
  });
  return JSON.parse((await answer) ?? "");
}
const encode = (args: Record<string, Value>) =>
  JSON.stringify([convexToJson(args)]);

async function expectRefused(t: T, fn: unknown, args: string) {
  const error = await send(t, fn, args).then(
    () => ({ message: "it was accepted" }),
    (thrown) => thrown,
  );
  // Convex hands on what a ConvexError holds as JSON.
  expect(error.data, args).toBe(JSON.stringify(ARGS_REFUSED));
  expect(error.cause, args).toBeUndefined();
  const all = [error.message, error.stack, String(error), error.data];
  expect(all.join(), args).not.toContain(MADE_UP);
}

/** Every table, to see that nothing was written. */
const stored = (t: T) =>
  t.run((ctx) =>
    Promise.all(
      (Object.keys(schema.tables) as TableNames[]).map((table) =>
        ctx.db.query(table).collect(),
      ),
    ),
  );

/** What doesn't fit, made from arguments that do. `name` is one of them. */
function misfits(good: Record<string, string>, name: string): string[] {
  const { [name]: value, ...others } = { ...good, [name]: MADE_UP };
  const whole = { ...others, [name]: value };
  const lists: unknown[][] = [
    [{ ...whole, extra: 1 }],
    [{ ...whole, _extra: 1 }],
    [{ ...whole, extra: { [name]: MADE_UP } }],
    [{ ...whole, [MADE_UP]: 1 }],
    [{ ...others, [`${name}s`]: MADE_UP }],
    [{ ...others, [name]: [MADE_UP] }],
    [{ ...others, [name]: { [name]: MADE_UP } }],
    [others],
    ...Object.keys(others).map((other) => [{ ...whole, [other]: undefined }]),
    [MADE_UP],
    [[MADE_UP]],
    [[whole]],
    [7],
    [null],
    [],
    [whole, MADE_UP],
    [whole, whole],
    [null, whole],
  ];
  const own = JSON.stringify(whole).slice(0, -1);
  return [
    ...lists.map((list) => JSON.stringify(list)),
    // The whole request is a text.
    JSON.stringify(MADE_UP),
    `[${own},"__proto__":{"extra":"${MADE_UP}"}}]`,
    `[${own},"__proto__":null}]`,
  ];
}

describe("arguments that don't fit", () => {
  const { checkSetupToken, setPassword, login, logout } = auth;
  test.each([
    ["checkSetupToken", checkSetupToken, ["token"]],
    ["setPassword", setPassword, ["token", "password"]],
    ["login", login, ["email", "password"]],
    ["logout", logout, ["token"]],
    ["confirmPassword", confirmPassword, ["token", "password"]],
  ])(
    "%s refuses them all in the same words, and does nothing",
    async (_, fn, names) => {
      const t = setup();
      const { token } = await person(t, "employee");
      const values = { token, password: PASSWORD, email: EMAIL };
      const good = Object.fromEntries(
        names.map((name) => [name, values[name as keyof typeof values]]),
      );
      const before = await stored(t);
      for (const name of names) {
        for (const args of misfits(good, name))
          await expectRefused(t, fn, args);
      }
      expect(await stored(t)).toEqual(before);

      // Not one try was used up: all 5 and all 10 are left.
      const confirm = { token, password: "not-the-right-password" };
      for (let left = 5; left >= 0; left--) {
        const { error } = await t.mutation(
          api.signing.confirmPassword,
          confirm,
        );
        expect(error).toMatch(left ? /incorrect/ : /Too many/);
      }
      const signIn = { email: EMAIL, password: PASSWORD };
      for (let left = 10; left >= 0; left--) {
        const { error } = await t.mutation(api.auth.login, signIn);
        expect(error).toMatch(left ? /incorrect/ : /Too many/);
      }
    },
  );

  test("the functions without a screen refuse them too", async () => {
    const t = setup();
    const { token } = await person(t, "employee");
    const [session] = await t.run((ctx) =>
      ctx.db.query("adminSessions").collect(),
    );
    const before = await stored(t);
    for (const fn of [auth.issueSetupToken, auth.issuePasswordReset]) {
      // A token, and the ID of a row in another table.
      for (const userId of [MADE_UP, token, session?._id ?? ""]) {
        await expectRefused(t, fn, encode({ userId }));
      }
    }
    for (const fn of [auth.createAdminUser, auth.sessionsWithoutHash]) {
      await expectRefused(t, fn, encode({ token: MADE_UP }));
    }
    expect(await stored(t)).toEqual(before);
  });
});

test("arguments that fit work as before, sent the same way", async () => {
  const t = setup();
  const { id, token } = await person(t, "employee");
  const right = { token, password: PASSWORD };
  expect(await send(t, confirmPassword, encode(right))).toEqual({ ok: true });
  const rows = await t.run((ctx) => ctx.db.query("signChecks").collect());
  expect(rows).toHaveLength(1);

  const link = await send(t, auth.issuePasswordReset, encode({ userId: id }));
  const reset = { token: String(link), password: "another-long-password" };
  const state = () =>
    send(t, auth.checkSetupToken, encode({ token: reset.token }));
  expect(await state()).toEqual({ state: "valid" });
  expect(await send(t, auth.setPassword, encode(reset))).toBeNull();
  expect(await state()).toEqual({ state: "spent" });
});

test("each answer of login is one it declares", async () => {
  const t = setup();
  await person(t, "employee");
  // convex-test checks an answer only against what the function declares.
  const { exportReturns } = auth.login as unknown as {
    exportReturns: () => string;
  };
  expect(JSON.parse(exportReturns())).toMatchObject({ type: "object" });
  const login = (password: string) =>
    t.mutation(api.auth.login, { email: "employee@example.com", password });
  expect(await login(PASSWORD)).toMatchObject({ ok: true });
  expect(await login("not-the-right-password")).toMatchObject({ ok: false });
  for (let tries = 0; tries < 10; tries++) await login("wrong");
  expect((await login(PASSWORD)).error).toMatch(/Too many/);
});

describe("every kind of argument", () => {
  const args = {
    id: v.optional(v.id("adminUsers")),
    either: v.optional(v.union(v.literal("a"), v.object({ n: v.number() }))),
    record: v.optional(v.record(v.string(), v.number())),
    list: v.optional(v.array(v.object({ n: v.number() }))),
    nothing: v.optional(v.null()),
    big: v.optional(v.int64()),
    bytes: v.optional(v.bytes()),
    number: v.optional(v.number()),
    any: v.optional(v.any()),
  };
  const echo = query({ args, handler: (_, given) => given });

  test("reaches the function as it was sent", async () => {
    const t = setup();
    const { id } = await person(t, "employee");
    const fitting: Record<string, Value>[] = [
      {},
      { id },
      { either: "a" },
      { either: { n: 1 } },
      { record: {} },
      { record: { "a b": 1, c: 2 } },
      { list: [] },
      { list: [{ n: 1 }, { n: 2 }] },
      { nothing: null },
      { big: BigInt(2) ** BigInt(62) },
      { bytes: new Uint8Array([1, 2, 3]).buffer },
      { number: Number.NaN },
      { number: Number.NEGATIVE_INFINITY },
      { number: -0 },
      { any: { deep: [{ er: null }, "text", BigInt(1)] } },
    ];
    for (const sent of fitting) {
      expect(await send(t, echo, encode(sent))).toEqual(convexToJson(sent));
    }
  });

  test("is refused when it doesn't fit, at any depth", async () => {
    const t = setup();
    await person(t, "employee");
    const [session] = await t.run((ctx) =>
      ctx.db.query("adminSessions").collect(),
    );
    const odd = `{"n":1,"__proto__":{"extra":"${MADE_UP}"}}`;
    for (const sent of [
      `{"id":"${session?._id}"}`,
      `{"id":"${MADE_UP}"}`,
      `{"either":"${MADE_UP}"}`,
      `{"either":{"n":1,"extra":"${MADE_UP}"}}`,
      `{"record":{"a":"${MADE_UP}"}}`,
      `{"list":[{"n":1},{"n":"${MADE_UP}"}]}`,
      `{"nothing":"${MADE_UP}"}`,
      `{"big":1}`,
      `{"bytes":"${MADE_UP}"}`,
      `{"number":null}`,
      `{"either":${odd}}`,
      `{"record":${odd}}`,
      `{"list":[${odd}]}`,
      `{"any":{"deep":[${odd}]}}`,
    ]) {
      await expectRefused(t, echo, `[${sent}]`);
    }
  });

  test("a field that Convex drops is not seen, and is no reason to refuse", async () => {
    const sent = `[{"number":1,"__proto__":"${MADE_UP}"}]`;
    expect(await send(setup(), echo, sent)).toEqual({ number: 1 });
  });

  test("is checked for an action too, where an ID is any text", async () => {
    const t = setup();
    const handler = (_: unknown, given: unknown) => given;
    for (const build of [action, internalAction]) {
      const fn = build({ args, handler });
      for (const sent of [{ id: "any text" }, { list: [{ n: 1 }] }]) {
        expect(await send(t, fn, encode(sent as never))).toEqual(sent);
      }
      for (const sent of [
        `[{"id":7}]`,
        `[{"extra":"${MADE_UP}"}]`,
        `[{"number":"${MADE_UP}"}]`,
        `[{},"${MADE_UP}"]`,
      ]) {
        await expectRefused(t, fn, sent);
      }
    }
  });
});

describe("an ID", () => {
  const args = { id: v.union(v.id("adminUsers"), v.id("_storage")) };
  type Lookup = (table: string, id: string) => unknown;
  /** Runs a function with a lookup of our own, which convex-test can't do. */
  const run = (build: typeof query, normalizeId: Lookup, id: string) => {
    const { _handler } = build({ args, handler: () => "ran" }) as unknown as {
      _handler: (ctx: object, args: object) => unknown;
    };
    return _handler({ db: { normalizeId, system: { normalizeId } } }, { id });
  };

  test.each([
    ["query", query],
    ["mutation", mutation as unknown as typeof query],
  ])("is looked up by a %s only when it could be one", (_, build) => {
    const unknown = vi.fn(() => null);
    expect(() => run(build, unknown, "a".repeat(64))).toThrow(ARGS_REFUSED);
    expect(unknown.mock.calls).toEqual([
      ["adminUsers", "a".repeat(64)],
      ["_storage", "a".repeat(64)],
    ]);
    const known = vi.fn((_table: string, id: string) => id);
    expect(run(build, known, "a".repeat(64))).toBe("ran");
    known.mockClear();
    expect(() => run(build, known, "a".repeat(65))).toThrow(ARGS_REFUSED);
    expect(known).not.toHaveBeenCalled();
  });

  test("is refused when the lookup gives back another text", () => {
    for (const build of [query, mutation as unknown as typeof query]) {
      for (const table of ["adminUsers", "_storage"]) {
        const lookup = vi.fn((asked: string) => (asked === table ? "b" : null));
        expect(() => run(build, lookup, "a")).toThrow(ARGS_REFUSED);
        expect(lookup).toHaveBeenCalledWith(table, "a");
      }
    }
  });

  test("is refused in the same words when the lookup fails", () => {
    const failing = () => {
      throw new Error(MADE_UP);
    };
    let thrown: unknown;
    try {
      run(query, failing, "a");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ data: ARGS_REFUSED });
    expect(thrown).not.toHaveProperty("cause");
    const { message, stack } = thrown as Error;
    expect([message, stack, String(thrown)].join()).not.toContain(MADE_UP);
  });
});

describe("the database a function gets", () => {
  type Db = Record<string, unknown> & { system: Record<string, unknown> };
  /** Runs a function on a database of our own, and gives back what it got. */
  const got = (build: typeof query, db: object) => {
    const { _handler } = build({
      args: {},
      handler: (ctx) => ctx,
    }) as unknown as { _handler: (ctx: object, args: object) => { db: Db } };
    return _handler({ db, auth: "auth", storage: "storage" }, {});
  };

  test.each([
    ["query", query],
    ["mutation", mutation],
    ["internalQuery", internalQuery],
    ["internalMutation", internalMutation],
  ])("limits an ID's length in a %s and guards writes", async (_, build) => {
    // Another spelling of an ID is still the function's to accept.
    const normalizeId = vi.fn(() => "found");
    const reads = { get: vi.fn(), query: vi.fn(), table: vi.fn(() => ({})) };
    const writes = { patch: vi.fn(), replace: vi.fn(), delete: vi.fn() };
    const others = { ...reads, insert: vi.fn(), ...writes, vars: {} };
    const system = { ...reads, normalizeId };
    const { db, ...ctx } = got(build as unknown as typeof query, {
      ...others,
      normalizeId,
      system,
    });
    for (const reader of [db, db.system]) {
      const lookup = reader.normalizeId as (table: string, id: string) => null;
      normalizeId.mockClear();
      expect(lookup("jobs", "a".repeat(65))).toBeNull();
      expect(normalizeId).not.toHaveBeenCalled();
      expect(lookup("jobs", "a".repeat(64))).toBe("found");
      expect(normalizeId).toHaveBeenCalledWith("jobs", "a".repeat(64));
    }
    expect(ctx).toEqual({ auth: "auth", storage: "storage" });
    const own = expect.any(Function);
    const guarded = { patch: own, replace: own, delete: own, table: own };
    expect(db).toEqual({
      ...others,
      ...guarded,
      normalizeId: own,
      system: { ...reads, normalizeId: own },
    });
    for (const [name, original] of Object.entries(others))
      if (!(name in guarded)) expect(db[name], name).toBe(original);
    const given = [1, { a: 1 }];
    for (const [name, original] of Object.entries(writes)) {
      original.mockResolvedValue(name);
      const write = db[name] as (...given: unknown[]) => Promise<unknown>;
      expect(await write(...given)).toBe(name);
      // The lookup above finds every text in every table.
      await expect(write("a")).rejects.toThrow(GROWS_ONLY);
      expect(original.mock.calls).toEqual([given]);
    }
    (db.table as (name: string) => object)("jobs");
    expect(reads.table.mock.calls).toEqual([["jobs"]]);
  });
});

test("a function has to say what it takes", () => {
  const handler = () => null;
  expect(() => internalQuery({ handler })).toThrow("declare its args");
  expect(() => query(handler)).toThrow("declare its args");
});

test("an internal function is still internal, and is checked", async () => {
  const t = setup();
  const sent = { email: EMAIL, name: "A", extra: 1 };
  await expect(
    t.mutation(internal.auth.createAdminUser, sent as never),
  ).rejects.toThrow(ARGS_REFUSED);
});

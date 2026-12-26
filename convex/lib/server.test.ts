import { convexToJson, type Value, v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { TableNames } from "../_generated/dataModel";
import * as auth from "../auth";
import schema from "../schema";
import { confirmPassword } from "../signing";
import { person, setup, type T } from "../testing.setup";
import { ARGS_REFUSED, internalQuery, query } from "./server";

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

type Invoke = (args: string) => Promise<string>;
/** Runs a function on the text of a request. `t.query` and `t.mutation` always
 * send one object, so they can't send most of what is tried here. */
async function send(t: T, fn: unknown, args: string): Promise<unknown> {
  const { invokeQuery, invokeMutation } = fn as Record<string, Invoke>;
  const invoke = invokeQuery ?? invokeMutation;
  if (!invoke) throw new Error("not a query or a mutation");
  let answer: Promise<string> | undefined;
  // Settled in here, so that anything it wrote before it threw would stay.
  await t.run(async () => {
    answer = invoke(args);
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

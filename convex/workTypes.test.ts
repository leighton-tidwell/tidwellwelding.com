import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import { ROLES, type Role } from "./lib/permissions";
import schema from "./schema";
import * as workTypes from "./workTypes";

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
]);

function setup() {
  const t = convexTest(schema, modules);
  rateLimiterComponent.register(t);
  return t;
}
type T = ReturnType<typeof setup>;
type Account = Partial<Doc<"adminUsers">>;

const count = (t: T) => t.query(internal.workTypes.count, {});
const fill = (t: T, expected: number) =>
  t.mutation(internal.workTypes.fill, { expected });

let made = 0;
const add = (t: T, fields: Account) =>
  t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      email: `person-${made++}@example.com`,
      createdAt: 1,
      ...fields,
    }),
  );
const typeOf = async (t: T, id: Id<"adminUsers">) =>
  (await t.run((ctx) => ctx.db.get(id)))?.workType;

/** Every stored row, so a write anywhere shows. */
const everything = (t: T) =>
  t.run(async (ctx) => {
    const names = Object.keys(schema.tables) as TableNames[];
    const rows = names.map((name) => ctx.db.query(name).collect());
    return (await Promise.all(rows)).flat();
  });

/** Three to fill, two with a type, two left alone. */
async function shop(t: T) {
  await add(t, { role: "employee", status: "active" });
  await add(t, { role: "manager", status: "invited" });
  await add(t, { status: "deactivated" });
  await add(t, { role: "employee", status: "active", workType: "employee" });
  await add(t, { role: "hr", status: "active", workType: "contractor" });
  await add(t, { role: "owner", status: "active" });
  await add(t, { role: "developer", status: "active" });
}

describe("the one-time update of missing work types", () => {
  const STATUSES = ["active", "invited", "deactivated", undefined] as const;
  const SKIPPED: (Role | undefined)[] = ["owner", "developer"];

  test.each([...ROLES, undefined])("role %s, in every status", async (role) => {
    const t = setup();
    const skipped = SKIPPED.includes(role);
    const ids = [];
    for (const status of STATUSES) ids.push(await add(t, { role, status }));
    const employee = await add(t, { role, workType: "employee" });
    const contractor = await add(t, { role, workType: "contractor" });

    const toFill = skipped ? 0 : 4;
    expect(await count(t)).toEqual({
      toFill,
      ownersAndDevelopersLeftAlone: skipped ? 4 : 0,
    });
    expect(await fill(t, toFill)).toEqual({ filled: toFill });
    for (const id of ids) {
      expect(await typeOf(t, id)).toBe(skipped ? undefined : "contractor");
    }
    expect(await typeOf(t, employee)).toBe("employee");
    expect(await typeOf(t, contractor)).toBe("contractor");
  });

  test("the counts before and after, and a second run that writes nothing", async () => {
    const t = setup();
    await shop(t);
    expect(await count(t)).toEqual({
      toFill: 3,
      ownersAndDevelopersLeftAlone: 2,
    });
    expect(await fill(t, 3)).toEqual({ filled: 3 });
    const done = { toFill: 0, ownersAndDevelopersLeftAlone: 2 };
    expect(await count(t)).toEqual(done);

    const before = await everything(t);
    expect(await fill(t, 0)).toEqual({ filled: 0 });
    expect(await everything(t)).toEqual(before);
    expect(await count(t)).toEqual(done);
  });

  test("count answers with these two numbers and nothing else", async () => {
    const t = setup();
    await shop(t);
    expect(Object.keys(await count(t)).sort()).toEqual([
      "ownersAndDevelopersLeftAlone",
      "toFill",
    ]);
  });

  test.each([0, 2, 4, -3, 3.5, Number.NaN])(
    "expecting %d when there are 3 is refused and writes nothing",
    async (expected) => {
      const t = setup();
      await shop(t);
      const before = await everything(t);
      const error = await fill(t, expected).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConvexError);
      expect((error as ConvexError<string>).data).toBe(
        `Nothing was changed: the number to fill is 3, not ${expected}. Run count again.`,
      );
      expect(await everything(t)).toEqual(before);
    },
  );

  test("only the type changes, with one audit row each; sessions and an open invite still work", async () => {
    const t = setup();
    const signUp = async (email: string) => {
      const id = await t.mutation(internal.auth.createAdminUser, {
        email,
        role: "employee",
      });
      return {
        id,
        link: await t.mutation(internal.auth.issueSetupToken, { userId: id }),
      };
    };
    const password = "correct horse battery staple";
    const worker = await signUp("worker@example.com");
    await t.mutation(api.auth.setPassword, { token: worker.link, password });
    const login = (email: string) =>
      t.mutation(api.auth.login, { email, password });
    const { token } = await login("worker@example.com");
    const invited = await signUp("invited@example.com");
    const filled = [worker.id, invited.id];
    await t.run((ctx) =>
      ctx.db.insert("payRates", {
        userId: worker.id,
        centsPerHour: 1,
        effectiveFrom: 0,
        setBy: worker.id,
        setAt: 0,
      }),
    );

    const before = await everything(t);
    await fill(t, 2);
    const after = await everything(t);

    const added = after.filter((r) => !before.some((b) => b._id === r._id));
    expect(added).toEqual(
      filled.map((targetId) => ({
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        action: "user.workType",
        targetId,
        before: null,
        after: "contractor",
        reason:
          "One-time update: this account had no work type, so it was set to contractor.",
        at: expect.any(Number),
      })),
    );
    expect(after.filter((r) => !added.includes(r))).toEqual(
      before.map((r) =>
        filled.some((id) => id === r._id)
          ? { ...r, workType: "contractor" }
          : r,
      ),
    );

    const me = await t.query(api.people.me, { token: token as string });
    expect(me?.id).toBe(worker.id);
    await t.mutation(api.auth.setPassword, { token: invited.link, password });
    expect((await login("invited@example.com")).ok).toBe(true);
  });

  test("neither function can be called from the site", () => {
    for (const fn of [workTypes.count, workTypes.fill]) {
      expect(fn).toHaveProperty("isInternal", true);
      expect(fn).not.toHaveProperty("isPublic");
    }
  });
});

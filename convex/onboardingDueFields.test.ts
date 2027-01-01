import { makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import { finishAssignment } from "./lib/onboarding";
import { assignVersion } from "./lib/onboardingAssign";
import { argsOf, person, setup } from "./testing.setup";

type Registered = {
  isPublic?: boolean;
  isQuery?: boolean;
  exportArgs: () => string;
  exportReturns: () => string;
};

const loaders = import.meta.glob<Record<string, Registered>>(
  ["./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "!./_generated/**"],
  // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
  { eager: false, exhaustive: true } as { eager: false },
);
/** Every public function, as `people:list`. Without the files whose own name
 * has a second dot, such as this test: those are never loaded. */
const functions: [name: string, fn: Registered][] = (
  await Promise.all(
    Object.entries(loaders)
      .filter(([file]) => !/\.[^/]*\.ts$/.test(file))
      .map(async ([file, load]) =>
        Object.entries(await load()).map(([name, fn]): [string, Registered] => [
          `${file.slice(2).replace(/\.\w+$/, "")}:${name}`,
          fn,
        ]),
      ),
  )
)
  .flat()
  .filter(([, fn]) => fn?.isPublic);

/** The arguments a call can't do without. */
function needed(fn: Registered): string[] {
  const { value } = JSON.parse(argsOf(fn)) as {
    value?: Record<string, { optional: boolean }>;
  };
  return Object.entries(value ?? {})
    .filter(([, { optional }]) => !optional)
    .map(([name]) => name);
}

const DUE = "2031-02-03";
const ONBOARDED = 1_234_567_890_123;
const LISTED = 1_234_567_890_456;
const DATE = new RegExp(`dueOn|${DUE}`);
const SHOWN = new RegExp(`onboardedAt|starterList|${ONBOARDED}|${LISTED}`);
/** The only ones that take or return a due date. */
const WITH_DATE = [
  "onboarding:forPerson",
  "onboarding:mine",
  "onboardingGroups:giveToPeople",
  "onboardingGroups:setDueDate",
  "onboardingProgress:list",
];

/** Two people who each have three open tasks. Only the rows of `dated` have the
 * new fields. */
async function twoPeople() {
  const t = setup();
  const owner = await person(t, "owner");
  const dated = await person(t, "employee");
  const plain = await person(t, "manager");
  const [datedTasks, plainTasks] = await t.run(async (ctx) => {
    const access = await requireSession(ctx, owner.token);
    const given: Id<"onboardingAssignments">[][] = [[], []];
    for (const title of ["Example A", "Example B", "Example C"]) {
      const taskId = await ctx.db.insert("onboardingTasks", {
        kind: "acknowledge",
        title,
        audience: "both",
        active: true,
        createdBy: owner.id,
        updatedAt: 1,
      });
      const currentVersion = await ctx.db.insert("onboardingVersions", {
        taskId,
        number: 1,
        title,
        bucket: "signing",
        file: { key: title, sha256: "a".repeat(64), bytes: 1 },
        createdBy: owner.id,
        createdAt: 1,
      });
      await ctx.db.patch(taskId, { currentVersion });
      for (const [i, { id }] of [dated, plain].entries()) {
        given[i]?.push((await assignVersion(ctx, access, id, taskId))._id);
      }
    }
    for (const id of given[0] ?? []) await ctx.db.patch(id, { dueOn: DUE });
    await ctx.db.patch(dated.id, {
      starterList: { at: LISTED, role: "employee", workType: "contractor" },
      onboardedAt: ONBOARDED,
    });
    return given;
  });
  if (!datedTasks || !plainTasks) throw new Error("Nothing given");
  return { t, owner, dated, plain, datedTasks, plainTasks };
}

test("only five public functions take or return a due date, and none the starter list or the mark", async () => {
  expect(functions.length).toBeGreaterThan(50);
  const declared = functions.map(([name, fn]) => ({
    name,
    text: argsOf(fn) + fn.exportReturns(),
  }));
  for (const { name, text } of declared) expect(text, name).not.toMatch(SHOWN);
  const dates = declared.filter(({ text }) => DATE.test(text));
  expect(dates.map(({ name }) => name).sort()).toEqual(WITH_DATE);

  // Many don't say what they return, so read the answers too.
  const { t, owner, dated, plain, datedTasks } = await twoPeople();
  const row = await t.run((ctx) => ctx.db.get(dated.id));
  expect(JSON.stringify(row), "a whole row would be seen").toMatch(SHOWN);
  const answered = new Set<string>();
  for (const { token } of [owner, dated, plain]) {
    const known: Record<string, unknown> = {
      token,
      userId: dated.id,
      assignmentId: datedTasks[0],
      weekStart: Date.now(),
    };
    for (const [name, fn] of functions) {
      const args = needed(fn);
      if (!fn.isQuery || args.some((arg) => !(arg in known))) continue;
      const call = Object.fromEntries(args.map((arg) => [arg, known[arg]]));
      try {
        const answer = await t.query(
          makeFunctionReference<"query">(name),
          call,
        );
        expect(JSON.stringify(answer), name).not.toMatch(SHOWN);
        if (!WITH_DATE.includes(name)) {
          expect(JSON.stringify(answer), name).not.toMatch(DATE);
        }
        answered.add(name);
      } catch (error) {
        // Not everybody may ask everything.
        if (!(error instanceof ConvexError)) throw error;
      }
    }
  }
  expect([...answered]).toEqual(
    expect.arrayContaining([
      "onboarding:forPerson",
      "onboarding:mine",
      "people:list",
      "people:me",
      "people:myProfile",
    ]),
  );
});

test("a due date and the mark stay as they are, and rows without them work", async () => {
  const { t, dated, plain, owner, datedTasks, plainTasks } = await twoPeople();
  const end = async (
    token: string,
    [, finish, close]: Id<"onboardingAssignments">[],
  ) => {
    await t.run(async (ctx) => {
      const row = finish && (await ctx.db.get(finish));
      if (!row) throw new Error("No such assignment");
      await finishAssignment(
        ctx,
        await requireSession(ctx, token),
        row,
        "acknowledge",
      );
    });
    if (!close) throw new Error("No such assignment");
    await t.mutation(api.onboarding.closeTask, {
      token: owner.token,
      assignmentId: close,
      reason: "Did this at the other shop",
    });
  };
  await end(dated.token, datedTasks);
  await end(plain.token, plainTasks);

  const saved = (ids: typeof datedTasks) =>
    t.run(async (ctx) => {
      const rows = await Promise.all(ids.map((id) => ctx.db.get(id)));
      return rows.map((row) => `${row?.state} ${row?.dueOn}`);
    });
  const states = ["open", "done", "waived"];
  expect(await saved(datedTasks)).toEqual(states.map((s) => `${s} ${DUE}`));
  expect(await saved(plainTasks)).toEqual(states.map((s) => `${s} undefined`));
  const mark = (id: typeof owner.id) =>
    t.run(async (ctx) => (await ctx.db.get(id))?.onboardedAt ?? null);
  expect(await mark(dated.id)).toBe(ONBOARDED);
  expect(await mark(plain.id)).toBeNull();
});

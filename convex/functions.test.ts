import { v } from "convex/values";
import { expect, test } from "vitest";
import * as generated from "./_generated/server";
import { GROW_ONLY } from "./lib/growOnly";
import { declaredArgs, query } from "./lib/server";
import schema from "./schema";

/**
 * Every function is made by `lib/server`, which checks its arguments.
 *
 * These files still have to change over. Only ever take a file off, and lower
 * the number with it. A new file imports from `./lib/server`. HTTP actions are
 * not looked at: they take a whole request, and declare no arguments.
 */
const STILL_TO_CHANGE = [
  "chat",
  "estimate",
  "market",
  "onboarding",
  "onboardingVideos",
  "people",
  "quotes",
  "sessions",
  "timeClock",
];
const HOW_MANY = 9;
const onTheList = STILL_TO_CHANGE.map((name) => `./${name}.ts`);

type Modules = Record<string, Record<string, unknown>>;
type Registered = Partial<
  Record<"isQuery" | "isMutation" | "isAction" | typeof declaredArgs, unknown>
>;

const loaders = import.meta.glob<Record<string, unknown>>(
  ["./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "!./_generated/**"],
  // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
  { eager: false, exhaustive: true } as { eager: false },
);
/** Without the `.ts` files whose own name has a second dot, such as this test:
 * those are never loaded. A dot in a folder's name doesn't count. */
const modules: Modules = Object.fromEntries(
  await Promise.all(
    Object.entries(loaders)
      .filter(([file]) => !/\.[^/]*\.ts$/.test(file))
      .map(async ([file, load]) => [file, await load()] as const),
  ),
);

/** The files with a function that `lib/server` didn't make. */
function unchecked(from: Modules): string[] {
  const functions = Object.entries(from).flatMap(([file, exported]) =>
    Object.values(exported)
      .map((value) => value as Registered | null | undefined)
      .filter((fn) => fn?.isQuery || fn?.isMutation || fn?.isAction)
      .map((fn) => ({ file, checked: Boolean(fn?.[declaredArgs]) })),
  );
  if (functions.length === 0) throw new Error("No functions found");
  const files = functions.filter(({ checked }) => !checked);
  return [...new Set(files.map(({ file }) => file))].sort();
}

test("every function is made by lib/server, but for the files still to change", () => {
  expect(unchecked(modules)).toEqual(onTheList);
  expect(onTheList).toHaveLength(HOW_MANY);
});

test("a file with a function lib/server didn't make looks up no ID itself", () => {
  // Only the database that lib/server gives limits an ID's length. A helper in
  // another file isn't followed: don't hand it an ID as text from such a file.
  const sources = import.meta.glob<string>("./**/*.{ts,tsx}", {
    eager: true,
    import: "default",
    query: "?raw",
  });
  const looksUp = (file: string) => {
    const source = sources[file];
    if (source === undefined) throw new Error(`No source for ${file}`);
    return source.includes("normalizeId");
  };
  expect(looksUp("./jobs.ts")).toBe(true);
  expect(unchecked(modules).filter(looksUp)).toEqual([]);
});

test("a function made any other way is found, public or internal", () => {
  const definition = { args: { a: v.string() }, handler: () => null };
  const made = query(definition);
  for (const build of [
    generated.query,
    generated.mutation,
    generated.internalAction,
  ]) {
    const other = build(definition as never);
    const found = unchecked({
      "./auth.ts": { ...modules["./auth.ts"], other },
      "./fine.ts": { made, text: "a", nothing: null },
    });
    expect(found).toEqual(["./auth.ts"]);
  }
});

test("finding no functions at all is a failure", () => {
  expect(() => unchecked({})).toThrow("No functions found");
  expect(() => unchecked({ "./a.ts": { text: "a" } })).toThrow();
});

/** Every place where a file on the list above changes or removes a row, or code
 * it can hand its `ctx` to: how often, and in which table. These files get the
 * database as Convex gives it, so nothing refuses at run time there. */
const CHANGES: Record<string, Record<string, [number, string]>> = {
  "./accountEmails.ts": { "patch(tokenId": [1, "setupTokens"] },
  "./auth.ts": {
    "delete(l._id": [1, "signInLinks"],
    "delete(link._id": [1, "signInLinks"],
    "delete(s._id": [1, "adminSessions"],
    "delete(session._id": [1, "adminSessions"],
    "patch(row._id": [1, "setupTokens"],
    "patch(user._id": [3, "adminUsers"],
  },
  "./chat.ts": { "patch(threadId": [1, "chatThreads"] },
  "./estimate.ts": { "delete(row._id": [1, "estimateDrafts"] },
  "./lib/customers.ts": { "patch(customer._id": [1, "customers"] },
  "./lib/fileAttempts.ts": {
    "delete(_id": [1, "fileReadTickets"],
    "patch(_id": [2, "onboardingFiles"],
    "patch(file._id": [2, "onboardingFiles"],
    "patch(going.file._id": [1, "onboardingFiles"],
    "patch(row._id": [1, "onboardingFiles"],
  },
  "./lib/jobs.ts": { "patch(jobId": [1, "jobs"] },
  "./lib/onboarding.ts": {
    "patch(assignment._id": [1, "onboardingAssignments"],
    "patch(personId": [1, "adminUsers"],
  },
  "./lib/onboardingAssign.ts": {
    "patch(assignmentId": [2, "onboardingAssignments"],
  },
  "./lib/onboardingCatalog.ts": {
    "patch(oldId": [1, "onboardingTasks"],
    "patch(taskId": [4, "onboardingTasks"],
  },
  "./lib/onboardingMessages.ts": {
    "patch(messageId": [2, "onboardingMessages"],
  },
  "./lib/onboardingUsualLists.ts": {
    "patch(row._id": [1, "onboardingDefaults"],
  },
  "./market.ts": {
    "delete(row._id": [1, "marketSnapshots"],
    "patch(latest._id": [1, "marketSnapshots"],
  },
  "./onboarding.ts": { "patch(taskId": [1, "onboardingTasks"] },
  "./onboardingVideos.ts": {
    "patch(last._id": [1, "onboardingWatches"],
    "patch(watch._id": [2, "onboardingWatches"],
  },
  "./people.ts": {
    "delete(o._id": [1, "permissionOverrides"],
    "delete(overrideId": [1, "permissionOverrides"],
    "delete(row._id": [1, "permissionOverrides"],
    "patch(user._id": [3, "adminUsers"],
    "patch(userId": [6, "adminUsers"],
  },
  "./quotes.ts": { "delete(row._id": [1, "failedQuotes"] },
  "./resources.ts": {
    "delete(id": [3, "looseFiles, looseFiles, resources"],
    "delete(loose._id": [1, "looseFiles"],
    "patch(id": [3, "looseFiles, looseFiles, resources"],
  },
  "./sessions.ts": { "delete(row._id": [1, "verifiedSessions"] },
  "./timeClock.ts": {
    "delete(entry._id": [1, "timeEntries"],
    "delete(shiftId": [1, "shifts"],
    "patch(entry._id": [2, "timeEntries"],
    "patch(now._id": [1, "shifts"],
    "patch(open._id": [3, "timeEntries"],
    "patch(shift._id": [1, "shifts"],
    "patch(shiftId": [2, "shifts"],
  },
};

test("no file still to change alters a row of a table that only grows", () => {
  const texts = import.meta.glob<string>(
    ["./*.ts", "./lib/**/*.ts", "!./**/*.*.ts"],
    { query: "?raw", import: "default", eager: true },
  );
  const imported = onTheList.flatMap((file) =>
    [...(texts[file] ?? "").matchAll(/ from "(\.\/\w+)"/g)].map(
      ([, from]) => `${from}.ts`,
    ),
  );
  const code = Object.entries(texts)
    .filter(([file]) =>
      [...onTheList, ...imported, "./lib/"].some((at) => file.startsWith(at)),
    )
    .map(([file, text]) => {
      const bare = text.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, "");
      return [file, bare] as const;
    });
  const found = code.flatMap(([file, text]) => {
    const forms = text.matchAll(
      /\bdb\s*\.\s*((?:patch|replace|delete)\(\s*[^\s,)]+)/g,
    );
    const times: Record<string, number> = {};
    for (const [, form = ""] of forms) {
      const oneLine = form.replace(/\s+/g, "");
      times[oneLine] = (times[oneLine] ?? 0) + 1;
    }
    return Object.keys(times).length ? [[file, times]] : [];
  });
  const expected = Object.entries(CHANGES).map(([file, forms]) => [
    file,
    Object.fromEntries(
      Object.entries(forms).map(([form, [times]]) => [form, times]),
    ),
  ]);
  expect(Object.fromEntries(found)).toEqual(Object.fromEntries(expected));

  const tables = Object.values(CHANGES).flatMap((forms) =>
    Object.values(forms).flatMap(([, table]) => table.split(", ")),
  );
  expect(tables.filter((table) => !(table in schema.tables))).toEqual([]);
  const growing: readonly string[] = GROW_ONLY;
  expect(tables.filter((table) => growing.includes(table))).toEqual([]);

  // Any other way to the database could hide a change from the search above.
  // lib/archiveAll.ts only reads, and lib/server.ts is the wrapper.
  const other =
    /(?<!")\bdb\b(?!\s*\.\s*(get|query|insert|patch|replace|delete|system|normalizeId)\b)/;
  expect(code.filter(([, text]) => other.test(text)).map(([f]) => f)).toEqual([
    "./lib/archiveAll.ts",
    "./lib/server.ts",
  ]);
});

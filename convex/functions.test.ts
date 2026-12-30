import { v } from "convex/values";
import { expect, test } from "vitest";
import * as generated from "./_generated/server";
import { declaredArgs, query } from "./lib/server";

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
  "uploads",
];
const HOW_MANY = 10;

type Modules = Record<string, Record<string, unknown>>;
type Registered = Partial<
  Record<"isQuery" | "isMutation" | "isAction" | typeof declaredArgs, unknown>
>;

const loaders = import.meta.glob<Record<string, unknown>>(
  ["./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "!./_generated/**"],
  // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
  { eager: false, exhaustive: true } as { eager: false },
);
/** Without the files whose own name has a second dot, such as this test: those
 * are never loaded. A dot in a folder's name doesn't count. */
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
  const files = STILL_TO_CHANGE.map((name) => `./${name}.ts`);
  expect(unchecked(modules)).toEqual(files);
  expect(files).toHaveLength(HOW_MANY);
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

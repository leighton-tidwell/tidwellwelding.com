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
  "adminQuotes",
  "archive",
  "chat",
  "customers",
  "estimate",
  "history",
  "invoicePdfAction",
  "invoicePdfData",
  "invoices",
  "jobs",
  "market",
  "onboarding",
  "onboardingCopies",
  "onboardingVideos",
  "overview",
  "packingSlipPdfAction",
  "packingSlips",
  "people",
  "quotes",
  "resources",
  "sessions",
  "settings",
  "shopQuotes",
  "timeClock",
  "uploads",
];
const HOW_MANY = 25;

type Modules = Record<string, Record<string, unknown>>;
type Registered = Partial<
  Record<"isQuery" | "isMutation" | "isAction" | typeof declaredArgs, unknown>
>;

const modules = import.meta.glob<Record<string, unknown>>(
  [
    "./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
    "!./**/*.*.ts",
    "!./_generated/**",
  ],
  // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
  { eager: true, exhaustive: true } as { eager: true },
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

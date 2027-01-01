// @vitest-environment node
// The TypeScript compiler runs as a program of its own, which needs Node.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Node, SyntaxKind } from "typescript/ast";
import {
  isArrowFunction,
  isBinaryExpression,
  isCallExpression,
  isElementAccessExpression,
  isFunctionDeclaration,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isParameterDeclaration,
  isPropertyAccessExpression,
  isPropertyAssignment,
} from "typescript/ast/is";
import { createFileSystemLayer } from "typescript/fs";
import { API, SymbolFlags, type Type, TypeFlags } from "typescript/sync";
import { expect, test } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Every kind of file Convex deploys, in hidden folders too, without the tests
 * and the generated code. */
const files = readdirSync(here, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
  .filter((file) => !/\.test\.tsx?$|^_generated\//.test(file))
  .sort();

/** These may read the stored work type: `people.ts` shows and sets it,
 * `onboardingChoices.ts` and `onboardingProgress.ts` show it,
 * `lib/emailIfAlike.ts` compares what those pages show, to tell people who look
 * the same apart, and `workTypes.ts`, once there is one, fills it in. Of
 * `lib/onboarding.ts`, only `workTypeOf` and `isSavedContractor` may. */
const ALLOWED = [
  "lib/emailIfAlike.ts",
  "onboardingChoices.ts",
  "onboardingProgress.ts",
  "people.ts",
  "workTypes.ts",
];
const HELPERS = {
  file: "lib/onboarding.ts",
  within: ["workTypeOf", "isSavedContractor"],
};

const BEFORE = `import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { mutation } from "./_generated/server";
import { workTypeValidator } from "./lib/onboarding";
import { v } from "convex/values";
declare const ctx: QueryCtx;
declare const person: Doc<"adminUsers">;
declare const nobody: Doc<"adminUsers"> | null;
declare const row: Doc<"onboardingDefaults">;
declare const rows: Doc<"onboardingDefaults">[];
declare const untyped: any;
let workType: unknown;
`;
const FOUND = [
  "person.workType",
  'person["workType"]',
  "person[`workType`]",
  "nobody?.workType",
  "const { workType } = person",
  "const { role, workType: type } = person",
  'const { "workType": type } = person',
  "({ workType } = person)",
  "function f({ workType }: typeof person) {}",
  'function f(some: Pick<typeof person, "role" | "workType">) { some.workType }',
  "const copy = { ...person }; copy.workType",
  'ctx.db.query("adminUsers").collect().then((all) => all.map((one) => one.workType))',
  "for (const { workType } of [person]) {}",
  "function f({ user: { workType } }: { user: typeof person }) {}",
  'ctx.db.query("adminUsers").filter((q) => q.eq(q.field("workType"), "contractor"))',
  "({ handler: async (_: unknown, args: any) => args.workType })",
  "untyped.workType",
  "[person].map((one) => ({ ...one, role: one.role ?? null })).map((one) => one.workType)",
  "function f<T extends typeof person>(some: T) { return some.workType }",
  "function f(some: Required<typeof person>) { return some.workType }",
  "function f(some: typeof person | typeof row) { return some.workType }",
  "const { _id, ...rest } = person; rest.workType",
];
const LET_THROUGH = [
  "row.workType",
  "const { workType } = row",
  "rows.map(({ role, workType }) => [role, workType])",
  'ctx.db.query("onboardingDefaults").withIndex("by_role_type", (q) => q.eq("role", "hr").eq("workType", "employee"))',
  'ctx.db.query("onboardingDefaults").filter((q) => q.eq(q.field("workType"), "employee"))',
  "mutation({ args: { workType: workTypeValidator }, handler: async (_, { workType }) => workType })",
  "mutation({ args: { workType: workTypeValidator }, handler: async (_, args) => args.workType })",
  "mutation({ args: { workType: v.optional(workTypeValidator) }, handler: async (_, { workType }) => workType })",
  "mutation({ args: { workType: v.optional(workTypeValidator) }, handler: async (_, args) => args.workType })",
  "mutation({ args: { workType: v.optional(workTypeValidator) }, handler: async (_, args) => { const { workType } = args; return workType } })",
  "function f(workType: string) { return { workType } }",
  "ctx.db.get(person._id); person.role; const { role } = person",
  '// person.workType\n"person.workType"',
];

/** Whether this is the second parameter of a `handler`. */
const isArgs = (node: Node) =>
  isParameterDeclaration(node) &&
  isArrowFunction(node.parent) &&
  node.parent.parameters[1] === node &&
  isPropertyAssignment(node.parent.parent) &&
  node.parent.parent.name.getText() === "handler";

type Read = { file: string; within?: string; code: string };

/** Whether something is taken by the name `workType`: `.workType`,
 * `["workType"]`, `{ workType }` or `{ workType: other }`. */
const isIt = (name?: Node) =>
  name !== undefined && "text" in name && name.text === "workType";

/** What a node takes `workType` from, or nothing when it doesn't. */
function readFrom(node: Node): Node | undefined {
  if (isPropertyAccessExpression(node) && isIt(node.name)) {
    return node.expression;
  }
  if (isElementAccessExpression(node) && isIt(node.argumentExpression)) {
    return node.expression;
  }
  if (isObjectBindingPattern(node)) {
    // The pattern itself has the type of what is taken apart.
    return node.elements.some((one) => isIt(one.propertyName ?? one.name))
      ? node
      : undefined;
  }
  if (
    isBinaryExpression(node) &&
    node.operatorToken.kind === SyntaxKind.EqualsToken &&
    isObjectLiteralExpression(node.left)
  ) {
    return node.left.properties.some((one) => "name" in one && isIt(one.name))
      ? node.right
      : undefined;
  }
}

/**
 * Each place that reads `workType` from what may be a person, in the backend's
 * own code and in each sample (`sample-0.ts` and on). It goes by type and not by
 * name: whatever a person's row could be passed as counts, and whatever has a
 * person's `_id`, so a part or a copy of one and an `any` too. A row of another
 * table doesn't, nor does what a function takes: only the direct arguments of a
 * `handler` that is an arrow function. Not found, so for the reviewer to see: a
 * name worked out while running or kept in a constant, an `in` check, a pattern
 * inside another one that is assigned, one assigned in a `for` loop,
 * `{ ["workType"]: x }`, a `q.field` kept in a variable, a cast to another
 * shape, a copy without `_id` that has more than a person has, and a whole
 * person passed on.
 */
function reads(samples: string[]): Read[] {
  const inHere = (file: string) => path.join(here, file);
  const written = samples.map((code, i): [string, string] => [
    `sample-${i}.ts`,
    `${BEFORE}{\n${code}\n}`,
  ]);
  const api = new API({ cwd: here });
  try {
    const names = [...files, ...written.map(([file]) => file)];
    const snapshot = api.createSnapshot({
      createPrograms: [
        {
          rootFiles: names.map(inHere),
          compilerOptions: api.parseConfigFile(inHere("tsconfig.json")).options,
        },
      ],
      fileSystem: createFileSystemLayer(
        written.map(([file, text]) => [inHere(file), text]),
      ),
    });
    const [program] = snapshot.operation.createdPrograms;
    const { checker } = program.getProject();
    const sourceOf = (file: string) => {
      const source = program.getSourceFile(inHere(file));
      if (!source) throw new Error(`${file} wasn't read`);
      return source;
    };
    const symbol = checker.resolveName(
      "person",
      SymbolFlags.Value,
      sourceOf("sample-0.ts"),
    );
    if (!symbol) throw new Error("No person in the samples");
    const person = checker.getTypeOfSymbol(symbol);
    const personId = checker.getPropertyOfType(person, "_id");
    if (!personId) throw new Error("No id of a person");
    const idOf = checker.getTypeOfSymbol(personId);

    /** What the functions of the backend take: never a person. */
    const args = new Set<number>();
    const isPersons = (type: Type): boolean => {
      // Before the next line, because every `any` is one and the same type.
      if (type.flags & TypeFlags.Any) return true;
      if (args.has(type.id)) return false;
      if (checker.isTypeAssignableTo(person, type)) return true;
      const shape = checker.getNonNullableType(checker.getApparentType(type));
      const id = checker.getTypeOfPropertyOfType(shape, "_id");
      return id !== undefined && checker.isTypeAssignableTo(idOf, id);
    };

    /** The row that a filter's `q.field("workType")` looks at. */
    const filtered = (node: Node): Type | undefined => {
      if (!isCallExpression(node) || !isIt(node.arguments[0])) return;
      const { expression } = node;
      if (!isPropertyAccessExpression(expression)) return;
      if (expression.name.text !== "field") return;
      const type = checker.getTypeAtLocation(expression.expression);
      if (!type.isTypeReference()) return type;
      const [table] = checker.getTypeArguments(type);
      return table && checker.getTypeOfPropertyOfType(table, "document");
    };

    const found: Read[] = [];
    for (const file of names) {
      const source = sourceOf(file);
      const walk = (node: Node, within?: string) => {
        if (isArgs(node)) args.add(checker.getTypeAtLocation(node).id);
        const from = readFrom(node);
        const type = from ? checker.getTypeAtLocation(from) : filtered(node);
        if (type && isPersons(type)) {
          found.push({ file, within, code: node.getText(source) });
        }
        const inside = isFunctionDeclaration(node) ? node.name?.text : within;
        node.forEachChild((child) => walk(child, inside));
      };
      walk(source);
    }
    return found;
  } finally {
    api.close();
  }
}

test("no other server code reads a person's stored work type", () => {
  const found = reads([...FOUND, ...LET_THROUGH]);
  const others = found.filter(
    ({ file, within }) =>
      !file.startsWith("sample-") &&
      !ALLOWED.includes(file) &&
      !(file === HELPERS.file && HELPERS.within.includes(within ?? "")),
  );
  expect(others).toEqual([]);

  // The search itself: what it finds, and what it lets through.
  const inSample = (i: number) =>
    found.filter(({ file }) => file === `sample-${i}.ts`).length;
  FOUND.forEach((code, i) => {
    expect(inSample(i), code).toBe(1);
  });
  LET_THROUGH.forEach((code, i) => {
    expect(inSample(FOUND.length + i), code).toBe(0);
  });
  // And the backend's files are really looked at.
  expect(found.some(({ file }) => file === "people.ts")).toBe(true);
});

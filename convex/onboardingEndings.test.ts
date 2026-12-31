// @vitest-environment node
// The TypeScript compiler runs as a program of its own, which needs Node.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Node, SyntaxKind } from "typescript/ast";
import {
  isAsExpression,
  isBinaryExpression,
  isBindingElement,
  isCallExpression,
  isConditionalExpression,
  isElementAccessExpression,
  isFunctionDeclaration,
  isIdentifier,
  isImportSpecifier,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
  isSpreadElement,
  isStringLiteral,
  isVariableDeclaration,
} from "typescript/ast/is";
import { createFileSystemLayer } from "typescript/fs";
import { API, type Checker, type Type, TypeFlags } from "typescript/sync";
import { expect, test } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const RULES = "lib/onboarding.ts";
const CLOSING = "lib/onboardingClose.ts";

/** Every kind of file Convex deploys, without the tests and the generated code. */
const files = readdirSync(here, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
  .filter((file) => !/\.(test|setup)\.tsx?$|^_generated\//.test(file))
  .sort();

/** What a node is called, for `name`, `"name"` and `["name"]`. */
const nameOf = (node?: Node): string | undefined => {
  if (!node) return;
  if ("text" in node && typeof node.text === "string") return node.text;
  return "expression" in node ? nameOf(node.expression as Node) : undefined;
};

const COMPARES = [
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
];
/** Whether this can be "paper" or "declined". Comparing with one isn't. */
function saysSo(node: Node): boolean {
  if (isBinaryExpression(node) && COMPARES.includes(node.operatorToken.kind)) {
    return false;
  }
  const text = "text" in node ? node.text : undefined;
  if (text === "paper" || text === "declined") return true;
  return node.forEachChild((child) => saysSo(child) || undefined) ?? false;
}

/** Whether every value this can have is written right there. */
function isWrittenOut(node?: Node): boolean {
  if (!node) return false;
  if (isAsExpression(node)) return isWrittenOut(node.expression);
  if (isConditionalExpression(node)) {
    return isWrittenOut(node.whenTrue) && isWrittenOut(node.whenFalse);
  }
  return isStringLiteral(node);
}

const WRITES = ["patch", "replace", "insert"];
const isWrite = (node: Node) =>
  isCallExpression(node) && WRITES.includes(fieldOf(node.expression) ?? "");

/** The names of what is handed to a write, or spread into it. */
function savedIn(source: Node): Set<string> {
  const names = new Set<string>();
  const walk = (node: Node, inWrite: boolean) => {
    const { parent } = node;
    const whole =
      parent &&
      (isWrite(parent) ||
        isSpreadAssignment(parent) ||
        isSpreadElement(parent));
    if (inWrite && whole && isIdentifier(node)) names.add(node.text);
    node.forEachChild((child) => walk(child, inWrite || isWrite(node)));
  };
  walk(source, false);
  return names;
}

/** The `state` in what is handed to `endAssignment`, or "?" when it can't be
 * read off the call. */
function stateIn(ending?: Node): string {
  if (!ending || !isObjectLiteralExpression(ending)) return "?";
  let state = "?";
  for (const one of ending.properties) {
    // Whatever is spread in could change the state.
    if (isSpreadAssignment(one)) return "?";
    if (isPropertyAssignment(one) && nameOf(one.name) === "state") {
      state = nameOf(one.initializer) ?? "?";
    }
  }
  return state;
}

type Found = {
  /** Each use of `endAssignment`, with the ending it is given. */
  endings: string[];
  /** A `state` that is or can be "paper" or "declined", and one that is saved
   * without its value written there. */
  states: string[];
  /** Whatever saves a `refusal` or puts one on a row, and each use of the check
   * that makes one ready to save. */
  records: string[];
  /** Whatever looks at one. */
  reads: string[];
  /** The function around each write that can end a task, by `endsOne`. */
  saves: string[];
};

/** Looks through every file, with samples as files of their own, and with
 * `inRules` as if it were written at the end of the rules. */
function lookThrough(samples: string[], inRules = ""): Map<string, Found> {
  const inHere = (file: string) => path.join(here, file);
  const written = samples.map((code, i) => [`sample-${i}.ts`, code] as const);
  const rules = `${readFileSync(inHere(RULES), "utf8")}\n${inRules}`;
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
        [...written, [RULES, rules]].map(([file, text]) => [
          inHere(file),
          text,
        ]),
      ),
    });
    const [program] = snapshot.operation.createdPrograms;
    const { checker } = program.getProject();
    return new Map(
      names.map((file) => {
        const source = program.getSourceFile(inHere(file));
        if (!source) throw new Error(`${file} wasn't read`);
        return [file, search(file, source, checker)];
      }),
    );
  } finally {
    api.close();
  }
}

/** What a node gives a value to: a field of something (`{ state: 1 }`,
 * `{ state }`, `row.state = 1`), or a variable (`const state = 1`). */
function setBy(
  node: Node,
): { name?: string; field: boolean; value?: Node } | undefined {
  if (isPropertyAssignment(node)) {
    return { name: nameOf(node.name), field: true, value: node.initializer };
  }
  if (isShorthandPropertyAssignment(node)) {
    return { name: nameOf(node.name), field: true };
  }
  if (isVariableDeclaration(node)) {
    return { name: nameOf(node.name), field: false, value: node.initializer };
  }
  if (
    isBinaryExpression(node) &&
    node.operatorToken.kind === SyntaxKind.EqualsToken
  ) {
    const { left, right } = node;
    const field = !isIdentifier(left);
    return { name: field ? fieldOf(left) : left.text, field, value: right };
  }
}

/** The field that is looked at: `row.refusal`, `row["refusal"]`, or
 * `const { refusal } = row`. */
function fieldOf(node: Node): string | undefined {
  if (isPropertyAccessExpression(node)) return nameOf(node.name);
  if (isElementAccessExpression(node)) return nameOf(node.argumentExpression);
  if (isBindingElement(node)) return nameOf(node.propertyName ?? node.name);
}

const TABLE = "onboardingAssignments";

/** Whether a type leaves room for this text. */
function canBe(checker: Checker, type: Type | undefined, text: string) {
  const fits = (one?: Type): boolean => {
    if (!one) return false;
    if (one.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.String)) {
      return true;
    }
    if (one.isUnionType()) return one.getTypes().some(fits);
    if (one.isStringLiteralType()) return one.value === text;
    return (
      one.isTypeParameter() && fits(checker.getBaseConstraintOfType(one) ?? one)
    );
  };
  return fits(type);
}

/**
 * Whether a call is a write that can end somebody's task: a `patch` with a
 * field that only an ended one has or changes, a `replace`, or an `insert` of
 * one that isn't open. It goes by type and not by name, so an id or a value the
 * types say nothing about counts too. So does an `insert` that doesn't name its
 * table. Not found, so for the reviewer to see: a field that a type or a cast
 * leaves out, `patch` itself kept in a variable or in parentheses, a `patch` or
 * `replace` whose arguments are given as a list (`...args`), and a `delete`.
 */
function endsOne(checker: Checker, node: Node): boolean {
  if (!isCallExpression(node) || !isWrite(node)) return false;
  const typeOf = (one: Node) => checker.getTypeAtLocation(one);
  const how = fieldOf(node.expression);
  const { arguments: given } = node;
  const [first, second] = given;
  const last = given.at(-1);
  // `table(name).insert(value)`
  if (how === "insert" && given.length === 1) return true;
  if (!first || !last || first === last) return false;
  const all = (type: Type): readonly Type[] =>
    type.isUnionType() ? type.getTypes().flatMap(all) : [type];
  const values = all(typeOf(last));
  const has = (type: Type, name: string) =>
    Boolean(type.flags & TypeFlags.Any) ||
    checker.getPropertyOfType(type, name) !== undefined;

  if (how === "insert") {
    return (
      canBe(checker, typeOf(first), TABLE) &&
      values.some((type) => {
        const state = checker.getTypeOfPropertyOfType(type, "state");
        const open = state?.isStringLiteralType() && state.value === "open";
        return !open || has(type, "finishedAt") || has(type, "ended");
      })
    );
  }
  // `patch(table, id, value)` is a way to write it too.
  const id = typeOf(given.length > 2 && second ? second : first);
  const ofTask = all(id).some(
    (type) =>
      Boolean(type.flags & TypeFlags.Any) ||
      canBe(
        checker,
        checker.getTypeOfPropertyOfType(type, "__tableName"),
        TABLE,
      ),
  );
  if (!ofTask || how === "replace") return ofTask;
  return values.some((type) =>
    ["state", "finishedAt", "ended"].some((name) => has(type, name)),
  );
}

function search(file: string, source: Node, checker: Checker): Found {
  const found: Found = {
    endings: [],
    states: [],
    records: [],
    reads: [],
    saves: [],
  };
  const saved = savedIn(source);
  const walk = (node: Node, within?: string, inWrite = false) => {
    const { parent } = node;
    // A name where it is made or brought in is no use of it.
    const used =
      isIdentifier(node) &&
      !(isImportSpecifier(parent) && !parent.propertyName) &&
      !isFunctionDeclaration(parent);
    if (used && node.text === "endAssignment") {
      const called = isCallExpression(parent) && parent.expression === node;
      found.endings.push(called ? stateIn(parent.arguments[1]) : "?");
    }
    const inEnd = file === RULES && within === "endAssignment";
    if (used && node.text === "requireRefusal" && !inEnd) {
      found.records.push(parent.getText());
    }
    const set = setBy(node);
    const saves = set?.field && (inWrite || isBinaryExpression(node));
    if (
      set?.name === "state" &&
      ((set.value && saysSo(set.value)) ||
        (saves && !isWrittenOut(set.value))) &&
      !inEnd
    ) {
      found.states.push(node.getText());
    }
    if (set?.name === "refusal" && saves) {
      found.records.push(node.getText());
    }
    if (fieldOf(node) === "refusal") found.reads.push(node.getText());
    if (endsOne(checker, node)) found.saves.push(within ?? "?");

    const inside = isFunctionDeclaration(node) ? node.name?.text : within;
    const writes =
      inWrite ||
      isWrite(node) ||
      (isVariableDeclaration(node) && saved.has(nameOf(node.name) ?? ""));
    node.forEachChild((child) => walk(child, inside, writes));
  };
  walk(source);
  return found;
}

const each = (found: Map<string, Found>, what: keyof Found) =>
  [...found]
    .filter(([file]) => !file.startsWith("sample-"))
    .flatMap(([file, one]) => one[what].map((code) => `${file}: ${code}`));

test("no code ends a task as signed on paper or as declined", () => {
  const caught = [
    'endAssignment(row, { state: "paper", by, signedOn, version }, now)',
    'endAssignment(row, { state: "declined", by, reason, version }, now)',
    "endAssignment(row, ending, now)",
    "endAssignment(row, { state, by, reason }, now)",
    'endAssignment(row, { ...ending, state: "waived" }, now)',
    "const finish = endAssignment; finish(row, ending, now)",
    'import { endAssignment as finish } from "./lib/onboarding"',
    'ctx.db.patch(id, { state: "paper", ended })',
    'ctx.db.patch(id, { state: onPaper ? "paper" : "waived" })',
    'ctx.db.patch(id, { "state": "declined" as const })',
    'const state = "declined"; ctx.db.patch(id, { state })',
    'row.state = "paper"',
    'const next = "paper"; ctx.db.patch(id, { state: next })',
    'const next = open ? "paper" : "open"; ctx.db.patch(id, { state: next })',
    "ctx.db.replace(id, { ...row, state: pick() })",
    'ctx.db.insert("onboardingAssignments", { ...row, state: HOW.a })',
    "const { state } = ending; db.patch(id, { state, ended })",
    "const fields = { state: next }; ctx.db.patch(id, fields)",
    "const fields = { state: next }; ctx.db.patch(id, { ...fields, ended })",
    "row.state = next",
  ];
  const passed = [
    'endAssignment(row, { state: "waived", by, reason }, now)',
    'ctx.db.patch(id, { refusal: { by, at, givenOn, how: "paper", witness } })',
    'const how = "paper"; const refusal = { how }',
    'const shown = { state: row.state === "paper" ? 1 : 2 }',
    'if (quote.status === "declined") {}',
    'ctx.db.patch(id, { state: "open" as const })',
    'ctx.db.patch(id, { state: over ? "done" : "open" })',
    "const shown = { state: row.state }",
    "const { state } = row; const shown = { state }",
    'import { endAssignment } from "./lib/onboarding"',
  ];
  const found = lookThrough([...caught, ...passed]);
  // Only these two end a task at all.
  expect(each(found, "endings")).toEqual([
    `${RULES}: done`,
    `${CLOSING}: waived`,
  ]);
  expect(
    each(found, "states"),
    "Is it a state of another table? Then write its value out, or let this test pass over it.",
  ).toEqual([]);

  const wrong = [...caught, ...passed].filter((_, i) => {
    const one = found.get(`sample-${i}.ts`);
    return one?.states.length || one?.endings.some((s) => s !== "waived");
  });
  expect(wrong).toEqual(caught);
});

test("only saveEnding saves an ending", () => {
  const before = `import type { Doc, Id, TableNames } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { endAssignment } from "./lib/onboarding";
declare const ctx: MutationCtx;
declare const row: Doc<"onboardingAssignments">;
declare const resource: Doc<"resources">;
declare const either: Id<"onboardingAssignments"> | Id<"resources">;
declare const untyped: any;
declare const some: Partial<Doc<"onboardingAssignments">>;
const { state: _state, ...rest } = row;
`;
  const caught = [
    'ctx.db.patch(row._id, { state: "done" })',
    "ctx.db.patch(row._id, { finishedAt: 1 })",
    "ctx.db.patch(row._id, { ended: undefined })",
    'ctx.db["patch"](row._id, { state: "done" })',
    'ctx.db.patch("onboardingAssignments", row._id, { state: "done" })',
    'ctx.db.patch(row._id, endAssignment(row, { state: "done" }, 1))',
    'const fields = { state: "done" as const }; ctx.db.patch(row._id, fields)',
    "ctx.db.patch(row._id, some)",
    "ctx.db.patch(row._id, untyped)",
    'ctx.db.patch(untyped, { state: "done" })',
    "ctx.db.patch(either, untyped)",
    "ctx.db.patch(row._id, row.order ? { finishedAt: 1 } : { order: 1 })",
    "ctx.db.replace(row._id, row)",
    "function f<T extends TableNames>(id: Id<T>) { ctx.db.patch(id, untyped) }",
    'ctx.db.insert("onboardingAssignments", { ...rest, state: "done" })',
    'ctx.db.insert("onboardingAssignments", { ...rest, state: row.state })',
    'ctx.db.insert("onboardingAssignments", { ...rest, state: "open" })',
    'ctx.db.insert("onboardingAssignments", untyped)',
    'ctx.db.table("onboardingAssignments").insert({ ...rest, state: "done" })',
  ];
  const fields =
    'userId: row.userId, taskId: row.taskId, versionId: row.versionId, kind: row.kind, order: 1, assignedBy: row.userId, assignedAt: 1, state: "open"';
  const passed = [
    "ctx.db.patch(row._id, { startedAt: 1, versionId: row.versionId })",
    `ctx.db.insert("onboardingAssignments", { ${fields} })`,
    'ctx.db.patch(resource._id, { title: "Example" })',
    "ctx.db.patch(resource._id, untyped)",
    "ctx.db.replace(resource._id, resource)",
    'row.userId.replace("a", "b")',
    "ctx.db.get(row._id)",
  ];
  const found = lookThrough(
    [...caught, ...passed].map((code) => `${before}{\n${code}\n}`),
  );
  expect(each(found, "saves")).toEqual([`${RULES}: saveEnding`]);

  const ends = [...caught, ...passed].filter(
    (_, i) => found.get(`sample-${i}.ts`)?.saves.length,
  );
  expect(ends).toEqual(caught);
});

test("closing looks at refusals, and no function records one", () => {
  const caught = [
    "ctx.db.patch(id, { refusal })",
    "ctx.db.patch(id, { refusal: requireRefusal(given, row, version, now) })",
    'ctx.db.patch(id, { ["refusal"]: given })',
    "row.refusal = given",
    "const fields = { refusal: given }; ctx.db.patch(id, fields)",
    "ctx.db.replace(id, { ...row, refusal: given })",
    "const checked = requireRefusal(given, row, version, now)",
    'import { requireRefusal as check } from "./lib/onboarding"',
  ];
  const passed = [
    "const refusal = overrideRefusal(actor); if (refusal) throw refusal",
    "const { refusal } = row",
    "rows.flatMap((row) => row.refusal?.at ?? [])",
    "const shown = (row) => ({ refusal: row.refusal?.at })",
    "const returns = v.object({ refusal: v.optional(v.number()) })",
  ];
  const found = lookThrough([...caught, ...passed]);
  expect(each(found, "records")).toEqual([]);
  const readers = [...found].filter(
    ([file, one]) => !file.startsWith("sample-") && one.reads.length > 0,
  );
  expect(readers.map(([file]) => file)).toContain(CLOSING);

  const records = [...caught, ...passed].filter(
    (_, i) => found.get(`sample-${i}.ts`)?.records.length,
  );
  expect(records).toEqual(caught);

  // A helper next to the check that hands on what is ready to save.
  const helper = "requireRefusal(given, row, version, now)";
  const added = lookThrough(
    [],
    `const next = () => ({ refusal: ${helper} });
     function record() { return ${helper}; }`,
  );
  expect(each(added, "records")).toEqual([
    `${RULES}: ${helper}`,
    `${RULES}: ${helper}`,
  ]);
});

// @vitest-environment node
// The TypeScript compiler runs as a program of its own, which needs Node.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Node, SyntaxKind } from "typescript/ast";
import {
  isBinaryExpression,
  isBindingElement,
  isCallExpression,
  isElementAccessExpression,
  isFunctionDeclaration,
  isIdentifier,
  isImportSpecifier,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
  isVariableDeclaration,
} from "typescript/ast/is";
import { createFileSystemLayer } from "typescript/fs";
import { API } from "typescript/sync";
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
  /** A `state` that is or can be "paper" or "declined". */
  states: string[];
  /** Whatever puts a `refusal` on something, and each use of the check that
   * makes one ready to save. */
  records: string[];
  /** Whatever looks at one. */
  reads: string[];
};

function lookThrough(samples: string[] = []): Map<string, Found> {
  const inHere = (file: string) => path.join(here, file);
  const written = samples.map((code, i) => [`sample-${i}.ts`, code] as const);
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
    return new Map(
      names.map((file) => {
        const source = program.getSourceFile(inHere(file));
        if (!source) throw new Error(`${file} wasn't read`);
        return [file, search(file, source)];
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

function search(file: string, source: Node): Found {
  const found: Found = { endings: [], states: [], records: [], reads: [] };
  const walk = (node: Node, within?: string) => {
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
    if (used && node.text === "requireRefusal" && file !== RULES) {
      found.records.push(parent.getText());
    }
    const set = setBy(node);
    if (
      set?.name === "state" &&
      set.value &&
      saysSo(set.value) &&
      !(file === RULES && within === "endAssignment")
    ) {
      found.states.push(node.getText());
    }
    if (set?.name === "refusal" && set.field && file !== "schema.ts") {
      found.records.push(node.getText());
    }
    if (fieldOf(node) === "refusal") found.reads.push(node.getText());

    const inside = isFunctionDeclaration(node) ? node.name?.text : within;
    node.forEachChild((child) => walk(child, inside));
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
  ];
  const passed = [
    'endAssignment(row, { state: "waived", by, reason }, now)',
    'ctx.db.patch(id, { refusal: { by, at, givenOn, how: "paper", witness } })',
    'const how = "paper"; const refusal = { how }',
    'const shown = { state: row.state === "paper" ? 1 : 2 }',
    'if (quote.status === "declined") {}',
    'import { endAssignment } from "./lib/onboarding"',
  ];
  const found = lookThrough([...caught, ...passed]);
  // Only these two end a task at all.
  expect(each(found, "endings")).toEqual([
    `${RULES}: done`,
    `${CLOSING}: waived`,
  ]);
  expect(each(found, "states")).toEqual([]);

  const wrong = [...caught, ...passed].filter((_, i) => {
    const one = found.get(`sample-${i}.ts`);
    return one?.states.length || one?.endings.some((s) => s !== "waived");
  });
  expect(wrong).toEqual(caught);
});

test("closing looks at refusals, and no function records one", () => {
  const caught = [
    "ctx.db.patch(id, { refusal })",
    "ctx.db.patch(id, { refusal: requireRefusal(given, row, version, now) })",
    'ctx.db.patch(id, { ["refusal"]: given })',
    "row.refusal = given",
    "const checked = requireRefusal(given, row, version, now)",
    'import { requireRefusal as check } from "./lib/onboarding"',
  ];
  const passed = [
    "const refusal = overrideRefusal(actor); if (refusal) throw refusal",
    "const { refusal } = row",
    "rows.flatMap((row) => row.refusal?.at ?? [])",
  ];
  const found = lookThrough([...caught, ...passed]);
  expect(each(found, "records")).toEqual([]);
  const readers = [...found].filter(
    ([file, one]) => !file.startsWith("sample-") && one.reads.length > 0,
  );
  expect(readers.map(([file]) => file)).toEqual([RULES, CLOSING]);

  const records = [...caught, ...passed].filter(
    (_, i) => found.get(`sample-${i}.ts`)?.records.length,
  );
  expect(records).toEqual(caught);
});

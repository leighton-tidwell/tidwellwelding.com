import {
  type Identifier,
  type Node,
  type SourceFile,
  SyntaxKind,
} from "typescript/ast";
import {
  isBindingElement,
  isCallExpression,
  isClassDeclaration,
  isElementAccessExpression,
  isExportAssignment,
  isExportDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isLiteralTypeNode,
  isNoSubstitutionTemplateLiteral,
  isPropertyAccessExpression,
  isStringLiteral,
  isVariableStatement,
} from "typescript/ast/is";
import { createFileSystemLayer } from "typescript/fs";
import { API } from "typescript/sync";

/**
 * Finds who can get at a session without the check for a locked person, for
 * `lib/access.test.ts`. TypeScript itself says what refers to what, so the
 * name something goes by doesn't matter.
 */

const ROOT = process.cwd();
const TEST = /\.(test|setup)\.\w+$/;

/** Text written in quotes. */
const isText = (node: Node) =>
  isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node);

/** `typeof something` in a type doesn't run it. */
const isInType = ({ parent }: Node) =>
  parent.kind === SyntaxKind.TypeQuery ||
  parent.kind === SyntaxKind.QualifiedName;

function* within(node: Node): Generator<Node> {
  yield node;
  const children: Node[] = [];
  node.forEachChild((child) => {
    children.push(child);
  });
  for (const child of children) yield* within(child);
}

const fileOf = (node: Node) =>
  node.getSourceFile().fileName.slice(ROOT.length + 1);

/** Tests and generated files don't count. */
const counts = (file: string) =>
  !TEST.test(file) && !/^node_modules\/|^convex\/_generated\//.test(file);

/** "timeClock.clockIn", or the whole path for a file outside convex/. */
const label = (node: Node, name: string) =>
  `${fileOf(node)
    .replace(/^convex\//, "")
    .replace(/\.\w+$/, "")}.${name}`;

const text = (name: Identifier | string) =>
  typeof name === "string" ? name : name.text;

/** The names that the top-level piece of code around a node gives itself. None
 * for an import, and "?" for code that has no name. */
function namesAround(node: Node): (Identifier | string)[] {
  let top = node;
  let declared = node;
  while (top.parent.kind !== SyntaxKind.SourceFile) {
    if (top.kind === SyntaxKind.VariableDeclaration) declared = top;
    top = top.parent;
  }
  if (isImportDeclaration(top) || isExportDeclaration(top)) return [];
  if (isFunctionDeclaration(top) || isClassDeclaration(top)) {
    return [top.name ?? "default"];
  }
  if (isExportAssignment(top)) return ["default"];
  if (!isVariableStatement(top)) return ["?"];
  // The outermost declaration was seen last. `const { a: b } = c` gives "b".
  const [pattern] = [...within(declared)].slice(1);
  if (!pattern) return ["?"];
  if (isIdentifier(pattern)) return [pattern];
  return [...within(pattern)].flatMap((part) =>
    isBindingElement(part) && part.name && isIdentifier(part.name)
      ? [part.name]
      : [],
  );
}

/** What the code in convex/ does, with some made-up files added to it. */
export function readCallers(planted: Record<string, string> = {}) {
  const api = new API({ cwd: ROOT });
  try {
    const snapshot = api.createSnapshot({
      openProjects: [`${ROOT}/convex/tsconfig.json`],
      fileSystem: createFileSystemLayer(
        Object.entries(planted).map(([file, text]) => [
          `${ROOT}/${file}`,
          text,
        ]),
      ),
    });
    const project = snapshot.getProjects()[0];
    if (!project) throw new Error("convex/tsconfig.json did not open");
    const { program, languageService } = project;

    const source = (file: string): SourceFile => {
      const found = program.getSourceFile(`${ROOT}/${file}`);
      if (!found) throw new Error(`${file} is not in convex/tsconfig.json`);
      return found;
    };
    const declared = (file: string, name: string): Identifier => {
      for (const node of within(source(file))) {
        if (isIdentifier(node) && node.text === name) return node;
      }
      throw new Error(`${file} has no ${name}`);
    };
    const usesOf = (name: Identifier) =>
      languageService
        .getReferencedSymbolsForNode(name, name.getStart())
        .flatMap(({ references }) => references.map((use) => use.resolve()))
        .filter((use) => use !== undefined)
        .filter((use) => counts(fileOf(use)) && !isInType(use));

    /** Who calls a Convex function by its path, such as `api.people.me`. */
    const byPath = new Map<string, Node[]>();
    /** Uses of `api` or `internal` that don't say which function. */
    const unclear: string[] = [];
    for (const root of ["api", "internal"]) {
      for (const use of usesOf(declared("convex/_generated/api.d.ts", root))) {
        if (namesAround(use).length === 0) continue;
        const path: string[] = [];
        let at: Node = use;
        for (;;) {
          const up: Node = at.parent;
          if (isPropertyAccessExpression(up)) path.push(up.name.text);
          else if (
            isElementAccessExpression(up) &&
            up.expression === at &&
            isText(up.argumentExpression)
          ) {
            path.push(up.argumentExpression.text);
          } else break;
          at = up;
        }
        const name = path.pop();
        if (!name || path.length === 0) {
          unclear.push(...namesAround(use).map((by) => label(use, text(by))));
          continue;
        }
        const key = `${path.join("/")}.${name}`;
        byPath.set(key, [...(byPath.get(key) ?? []), use]);
      }
    }

    // `findSession` is where every gate begins. Whatever uses it, or uses
    // something that does, works for a locked person.
    const found = new Set<string>();
    const queue = [declared("convex/auth.ts", "findSession")];
    for (let gate = queue.pop(); gate; gate = queue.pop()) {
      const uses = [
        ...usesOf(gate),
        ...(byPath.get(label(gate, gate.text)) ?? []),
      ];
      for (const use of uses) {
        for (const by of namesAround(use)) {
          const caller = label(use, text(by));
          // The one gate that asks whether the person is locked.
          if (caller === "lib/access.requireSession") continue;
          if (caller === "auth.findSession" || found.has(caller)) continue;
          found.add(caller);
          if (typeof by !== "string") queue.push(by);
        }
      }
    }

    const read = new Set(
      program.getSourceFileNames().map((name) => name.slice(ROOT.length + 1)),
    );
    const readsSessions = new Set<string>();
    const takesWhole = new Set<string>();
    for (const file of read) {
      if (!counts(file) || !program.getSourceFile(`${ROOT}/${file}`)) continue;
      for (const node of within(source(file))) {
        if (isText(node) && node.text === "adminSessions") {
          const { parent } = node;
          const isType =
            isLiteralTypeNode(parent) ||
            (isCallExpression(parent) &&
              isPropertyAccessExpression(parent.expression) &&
              parent.expression.name.text === "id");
          if (!isType) readsSessions.add(file);
        }
        // `* as`, `export *` and `import()` hand on everything in a file.
        const from =
          isImportDeclaration(node) || isExportDeclaration(node)
            ? node.moduleSpecifier
            : isCallExpression(node) &&
                node.expression.kind === SyntaxKind.ImportKeyword
              ? node.arguments[0]
              : undefined;
        if (!from || (isText(from) && !/^[.@]\/|^\.\./.test(from.text)))
          continue;
        const whole =
          isCallExpression(node) ||
          (isExportDeclaration(node) && node.exportClause === undefined) ||
          [...within(node)].some(
            ({ kind }) =>
              kind === SyntaxKind.NamespaceImport ||
              kind === SyntaxKind.NamespaceExport,
          );
        if (whole) takesWhole.add(file);
      }
    }

    return {
      /** What works for a locked person. */
      open: [...found].sort(),
      unclear: unclear.sort(),
      /** Files that look for a session themselves. */
      readsSessions: [...readsSessions].sort(),
      /** Files that take another file as a whole. */
      takesWhole: [...takesWhole].sort(),
      /** The files among these that TypeScript doesn't read. */
      unread: (files: string[]) => files.filter((file) => !read.has(file)),
    };
  } finally {
    api.close();
  }
}

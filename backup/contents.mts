/** What a Convex export holds: the rows of every table, and every file. */
import { createHash } from "node:crypto";
import { readZip } from "./zip.mts";

export type Row = { _id: string } & Record<string, unknown>;
export type StoredFile = { bytes: Buffer; sha256: string };
export type Contents = {
  /**
   * By the table's place in the ZIP: "jobs", or "_components/agent/threads" for
   * a table of a component. "_storage" holds one row for every file.
   */
  tables: Map<string, Row[]>;
  /** By place in the ZIP, without the ending: "_storage/<id>". */
  files: Map<string, StoredFile>;
};

const ROWS = "/documents.jsonl";

/**
 * Stops when the export isn't whole: a listed table without rows, a file
 * without its row, a row without its file, or a file that isn't as in its row.
 */
export function readExport(zip: Buffer): Contents {
  const entries = readZip(zip);
  const tables = new Map<string, Row[]>();
  const names = new Set<string>();
  const files: Contents["files"] = new Map();

  for (const [name, bytes] of entries) {
    const place = name.slice(0, name.lastIndexOf("/") + 1);
    const table = place.slice(0, -1);
    if (name.endsWith(`_tables${ROWS}`)) {
      const parent = place.slice(0, -"_tables/".length);
      for (const row of lines<{ name: string }>(bytes)) {
        names.add(parent + row.name);
      }
      names.add(`${parent}_storage`);
    } else if (name === `${table}${ROWS}`) {
      tables.set(table, rowsOf(bytes));
    } else if (/(^|\/)_storage\/[^/]+$/.test(name)) {
      const id = name.slice(place.length).split(".")[0];
      files.set(place + id, { bytes, sha256: sha256(bytes) });
    } else if (
      name !== "README.md" &&
      name !== `${table}/generated_schema.jsonl`
    ) {
      throw new Error("something in the export that this doesn't know");
    }
  }

  if (names.size === 0) throw new Error("no list of tables");
  sameKeys(names, tables, "tables");
  const rows = new Map<string, Row>();
  for (const [table, stored] of tables) {
    if (!/(^|\/)_storage$/.test(table)) continue;
    for (const row of stored) rows.set(`${table}/${row._id}`, row);
  }
  sameKeys(new Set(rows.keys()), files, "files");
  for (const [name, { bytes, sha256 }] of files) {
    const row = rows.get(name);
    if (row?.size !== bytes.length || !sameSha256(String(row.sha256), sha256)) {
      throw new Error("a stored file differs from its row");
    }
  }
  return { tables, files };
}

function lines<T>(jsonLines: Buffer): T[] {
  return jsonLines
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

function rowsOf(jsonLines: Buffer): Row[] {
  const rows = lines<Row>(jsonLines);
  const ids = new Set(rows.map((row) => row._id));
  if (ids.size !== rows.length || ids.has(undefined as never)) {
    throw new Error("a row without an ID of its own");
  }
  return rows;
}

function sameKeys(
  expected: Set<string>,
  found: Map<string, unknown>,
  what: string,
): void {
  if (
    expected.size !== found.size ||
    [...expected].some((key) => !found.has(key))
  ) {
    throw new Error(`the ${what} in the export aren't the ones it lists`);
  }
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Convex writes the SHA-256 of a stored file as hex or as base64. Anything that
 * isn't exactly one of these two forms of the same 32 bytes is a mismatch.
 */
export function sameSha256(stored: string, hex: string): boolean {
  return (
    /^[0-9a-f]{64}$/.test(hex) &&
    (stored.toLowerCase() === hex ||
      stored === Buffer.from(hex, "hex").toString("base64"))
  );
}

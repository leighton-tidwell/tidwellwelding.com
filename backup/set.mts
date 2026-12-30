/**
 * One backup is a "set": a folder with the locked export, a locked list of what
 * is in it, and `complete.json`, which is written last. A folder without
 * `complete.json` isn't a backup. Nothing here changes or removes a set.
 */
import {
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  stat,
} from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type Contents, readExport, sha256 } from "./contents.mts";
import { fingerprint, lock, unlock } from "./key.mts";
import { attempt, Stop } from "./stop.mts";

const EXPORT = "export.zip.age";
const LIST = "list.json.age";
const COMPLETE = "complete.json";
const UNFINISHED = "complete.json.part";

type Size = { size: number; sha256: string };
export type List = {
  format: 1;
  madeAt: string;
  /** The live site, or a database on this computer. */
  source: "live" | "local";
  zip: Size;
  /** Rows for each table, also for an empty one. */
  tables: Record<string, number>;
  files: Record<string, Size>;
};
type Complete = {
  format: 1;
  madeAt: string;
  key: string;
  files: Record<typeof EXPORT | typeof LIST, Size>;
};
export type LockedSet = {
  /** The SHA-256 of `complete.json`, which holds the ones of both files. */
  sha256: string;
  complete: Complete;
  zip: Buffer;
  list: Buffer;
};

const sizeOf = (file: Buffer): Size => ({
  size: file.length,
  sha256: sha256(file),
});

function listOf(
  zip: Buffer,
  { tables, files }: Contents,
  about: Pick<List, "madeAt" | "source">,
): List {
  const all = <T, U>(map: Map<string, T>, value: (item: T) => U) =>
    Object.fromEntries(
      [...map].sort().map(([name, item]) => [name, value(item)]),
    );
  return {
    format: 1,
    madeAt: about.madeAt,
    source: about.source,
    zip: sizeOf(zip),
    tables: all(tables, (rows) => rows.length),
    files: all(files, ({ bytes }) => sizeOf(bytes)),
  };
}

/** The place for the sets: a folder that exists, outside every git repository. */
export async function checkPlace(place: string): Promise<string> {
  const folder = await attempt(2, "There is no such folder.", async () => {
    const real = await realpath(place);
    if (!(await stat(real)).isDirectory()) throw new Error("not a folder");
    return real;
  });
  for (let at = folder; ; at = path.dirname(at)) {
    const inGit = await stat(path.join(at, ".git")).catch(() => undefined);
    if (inGit) throw new Stop(2, "That folder is inside a git repository.");
    if (at === path.dirname(at)) return folder;
  }
}

/** Checks the export, locks it, writes the set and reads it back before it counts. */
export async function writeSet(
  place: string,
  zip: Buffer,
  key: string,
  source: List["source"],
  now: Date,
): Promise<{ folder: string; sha256: string; list: List }> {
  const contents = await attempt(
    1,
    "FAILED: the export isn't whole. No backup was made.",
    () => readExport(zip),
  );
  const madeAt = now.toISOString();
  const list = listOf(zip, contents, { madeAt, source });
  const lockedZip = await lock(zip, key);
  const lockedList = await lock(Buffer.from(JSON.stringify(list)), key);
  const complete: Complete = {
    format: 1,
    madeAt,
    key: fingerprint(key),
    files: { [EXPORT]: sizeOf(lockedZip), [LIST]: sizeOf(lockedList) },
  };
  const last = Buffer.from(`${JSON.stringify(complete, null, 2)}\n`);

  const folder = path.join(place, `set-${madeAt.replace(/[:.]/g, "-")}`);
  await attempt(2, "The folder for this backup can't be made.", () =>
    mkdir(folder, { mode: 0o700 }),
  );
  await attempt(
    2,
    `NOT FINISHED: writing to the folder failed. A set without ${COMPLETE} isn't a backup.`,
    async () => {
      await writeAndCompare(path.join(folder, EXPORT), lockedZip);
      await writeAndCompare(path.join(folder, LIST), lockedList);
      await writeAndCompare(path.join(folder, UNFINISHED), last);
      await readLocked(folder, complete);
      // Nothing may follow this: with that name, the set counts as a backup.
      await rename(path.join(folder, UNFINISHED), path.join(folder, COMPLETE));
    },
  );
  return { folder, sha256: sha256(last), list };
}

async function writeAndCompare(name: string, file: Buffer): Promise<void> {
  const handle = await open(name, "wx", 0o600);
  try {
    await handle.writeFile(file);
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (!file.equals(await readFile(name))) throw new Error("not the same");
}

/** Both locked files, if they are as `complete` says. */
async function readLocked(folder: string, complete: Complete) {
  const read = async (name: typeof EXPORT | typeof LIST) => {
    const file = await readFile(path.join(folder, name));
    if (!isDeepStrictEqual(complete.files[name], sizeOf(file))) {
      throw new Error("another size or SHA-256");
    }
    return file;
  };
  return { zip: await read(EXPORT), list: await read(LIST) };
}

/** Reads a set and checks both locked files. This needs no secret key. */
export async function readSet(
  folder: string,
  expected?: string,
): Promise<LockedSet> {
  const last = await attempt(
    1,
    `NOT COMPLETE: this folder has no ${COMPLETE}. Don't use it as a backup.`,
    () => readFile(path.join(folder, COMPLETE)),
  );
  if (expected !== undefined && sha256(last) !== expected.toLowerCase()) {
    throw new Stop(1, "FAILED: this isn't the set with that SHA-256.");
  }
  return attempt(
    1,
    "FAILED: a file of this set is missing or damaged.",
    async () => {
      const complete: Complete = JSON.parse(last.toString("utf8"));
      if (complete.format !== 1) throw new Error("another format");
      // Both are shown as they are, so they may hold nothing else.
      if (
        new Date(complete.madeAt).toISOString() !== complete.madeAt ||
        !/^([0-9a-f]{4} ){3}[0-9a-f]{4}$/.test(complete.key)
      ) {
        throw new Error("another date or key");
      }
      const locked = await readLocked(folder, complete);
      return { sha256: sha256(last), complete, ...locked };
    },
  );
}

/** Opens a set in memory and compares everything in it with its list. */
export async function openSet(
  set: LockedSet,
  secret: string,
): Promise<{ zip: Buffer; contents: Contents; list: List }> {
  const [zip, list] = await attempt(
    1,
    "FAILED: this secret key doesn't open this set.",
    async () => [
      await unlock(set.zip, secret),
      JSON.parse((await unlock(set.list, secret)).toString("utf8")) as List,
    ],
  );
  return attempt(1, "FAILED: the set differs from its own list.", () => {
    const contents = readExport(zip);
    const same = isDeepStrictEqual(listOf(zip, contents, list), list);
    if (!same || list.madeAt !== set.complete.madeAt) {
      throw new Error("another list");
    }
    return { zip, contents, list };
  });
}

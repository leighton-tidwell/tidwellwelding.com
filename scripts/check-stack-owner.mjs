#!/usr/bin/env node
// Stops make before it starts, stops, wipes or seeds a local setup that isn't
// this folder's. SLOT has only 90 values, so two folders can get the same
// Compose project, and with it the same database. The owner is on record in
// ~/.tsws-local-stacks/<project>: outside the repo, because separate clones
// share numbers too, and outside Docker, because `make down` removes the
// containers and a volume doesn't say whose it is. The record also notes when
// Docker made the volume, to tell this folder's data from a later replacement.
//
//   --start  (up, reset) also put a new setup on record, before it exists
//   --port   (seed, and the pushes in up and dev) also check the backend they write to
import { execFileSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const project = process.env.COMPOSE_PROJECT_NAME ?? "";
const here = realpathSync.native(".");
const records = path.join(homedir(), ".tsws-local-stacks");
const record = path.join(records, project);
const ANOTHER_NUMBER = `To start your own, use a number from 90 up that no other folder uses, for example: make dev SLOT=95
If that one is refused too, try the next. Then add the same SLOT to every later make command in this folder.
If you exported COMPOSE_PROJECT_NAME or a port yourself, unset it first: it wins over SLOT.
More: docs/local-stack.md, "Shared numbers".`;

function stop(problem, whatToDo = ANOTHER_NUMBER) {
  console.error(
    `\nStopped before touching any setup in this step. ${problem}\n\n${whatToDo}\n`,
  );
  process.exit(1);
}

function stopForeign(folders) {
  const list = [...new Set(folders)].map(
    (folder) => `\n  "${folder || "(no folder on record)"}"`,
  );
  stop(
    `The local setup "${project}" belongs to another folder:${list.join("")}\nThis folder is:\n  "${here}"`,
  );
}

function isHere(folder) {
  try {
    return path.isAbsolute(folder) && realpathSync.native(folder) === here;
  } catch {
    return false; // the folder is gone, so it isn't this one
  }
}

/** The folder on record and the lines after it, or null when there is no record. */
function readRecord() {
  try {
    const [folder, ...lines] = readFileSync(record, "utf8").split("\n");
    if (path.isAbsolute(folder)) return { folder, lines };
    throw new Error("There is no folder in it.");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    stop(
      `The owner record of the local setup "${project}" can't be read:\n  ${record}\n  ${error.message}`,
    );
  }
}

/** The same, but stops if another folder is on record. */
function ownRecord() {
  const found = readRecord();
  if (found && !isHere(found.folder)) stopForeign([found.folder]);
  return found;
}

/** Puts this folder on record. linkSync keeps a record that is already there,
 * renameSync replaces it. */
function writeRecord(lines, put) {
  const draft = `${record}.${process.pid}`;
  try {
    mkdirSync(records, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(draft, `${[here, ...lines].join("\n")}\n`);
      // Unlike a plain write, neither shows half a record.
      put(draft, record);
    } finally {
      rmSync(draft, { force: true });
    }
  } catch (error) {
    if (error.code === "EEXIST") return;
    stop(
      `The owner record can't be written:\n  ${error.message}`,
      "Fix that, then run the same command again.",
    );
  }
}

/** Runs a docker command that prints one JSON value per line. */
function docker(...args) {
  try {
    return execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" })
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    stop(
      `Docker could not say who owns the local setup "${project}":\n${error.stderr?.trim() || error.message}`,
      "Check that Docker is running, then run the same command again.",
    );
  }
}
const label = (name) => `{{json (.Label "com.docker.compose.${name}")}}`;

// Compose would fall back to the folder's name when this is empty.
if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) {
  stop(`"${project}" is not a usable COMPOSE_PROJECT_NAME.`);
}

/** One line for each data volume of this setup: its name and when Docker made it.
 * A volume that was wiped and made again has the same name, but a new time. */
function dataVolumes() {
  const all = `[{{json .Name}},${label("project")}]`;
  const names = docker("volume", "ls", "--format", all)
    .filter(([name, of]) => of === project || name.startsWith(`${project}_`))
    .map(([name]) => name);
  if (names.length === 0) return [];
  const made = "[{{json .Name}},{{json .CreatedAt}}]";
  return docker("volume", "inspect", "--format", made, ...names).map(
    ([name, time]) =>
      `volume ${name} ${time || stop(`Docker doesn't say when "${name}" was made.`)}`,
  );
}

let owner = ownRecord();
// Ask Docker even when this folder is on record: branches from before the
// records can wipe a setup and start their own under the same name.
const containers = `[${label("project")},${label("project.working_dir")}]`;
const folders = docker("ps", "-a", "--format", containers)
  .filter(([name]) => name === project)
  .map(([, folder]) => folder);
const others = folders.filter((folder) => !isHere(folder));
if (others.length > 0) stopForeign(others);
const volumes = dataVolumes();
// Without containers to tell whose data this is, it must be the data on record.
if (
  folders.length === 0 &&
  volumes.some((volume) => !owner?.lines.includes(volume))
) {
  stop(
    `The local setup "${project}" has saved data, but ${owner ? "it isn't the data this folder has on record" : "nobody is on record as its owner"}.\nIt could be another folder's data.`,
  );
}
if (
  folders.length > 0 ||
  (owner === null && process.argv.includes("--start"))
) {
  // Read it again: another folder may have come first while Docker answered.
  owner = ownRecord();
  writeRecord(volumes, owner ? renameSync : linkSync);
  if (ownRecord() === null) stopForeign([""]);
}

if (process.argv.includes("--port")) {
  // The address seed.mjs writes to, whichever variable it was changed through.
  const url = process.env.CONVEX_SELF_HOSTED_URL ?? "";
  const port = url.match(/:(\d+)$/)?.[1];
  const names = port
    ? docker("ps", "--filter", `publish=${port}`, "--format", label("project"))
    : [];
  if (names.length === 0) {
    stop(
      `No local setup is running at "${url}".`,
      "Start this folder's first: make up (with the same SLOT, if you use one).",
    );
  }
  const other = names.find((name) => name !== project);
  if (other !== undefined) {
    stop(
      `The backend at ${url} belongs to the local setup "${other}", not to this folder's, "${project}".`,
    );
  }
}

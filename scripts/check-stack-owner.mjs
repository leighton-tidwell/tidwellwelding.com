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
//   --port   (seed, e2e, screenshot, and the pushes in up and dev) also check the
//            backend they write to
//   --claim  (claim) make this folder the owner of $STACK; changes only the record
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
// Set when SLOT was typed after `make`. If it was only in the environment, make
// passes on the number it worked out itself, which fits the name too.
const slot = process.env.SLOT ? ` SLOT=${process.env.SLOT}` : "";
// Make lists what was typed after it in MAKEFLAGS. An exported name needs no repeating.
const typedName = / COMPOSE_PROJECT_NAME=/.test(` ${process.env.MAKEFLAGS}`)
  ? ` COMPOSE_PROJECT_NAME=${project}`
  : "";
const ANOTHER_NUMBER = `To start your own, use a number from 90 up that no other folder uses, for example: make dev SLOT=95
If that one is refused too, try the next. Then add the same SLOT to every later make command in this folder.
If you exported COMPOSE_PROJECT_NAME or a port yourself, unset it first: it wins over SLOT.
More: docs/local-stack.md, "Shared numbers".`;
const NUMBER_OR_CLAIM = `${ANOTHER_NUMBER}

Or, only if its data is really yours, take it over: make claim STACK=${project}${slot}${typedName}
Agents: only a setup you created, or with a yes from the person whose data it is.`;

function stop(problem, whatToDo = NUMBER_OR_CLAIM) {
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
  stop(`"${project}" is not a usable COMPOSE_PROJECT_NAME.`, ANOTHER_NUMBER);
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

/** Every container Docker has for this setup, stopped ones too. */
function setupContainers() {
  const row = `[${label("project")},${label("project.working_dir")},{{json .ID}}]`;
  return docker("ps", "-a", "--no-trunc", "--format", row)
    .filter(([name]) => name === project)
    .map(([, folder, id]) => ({ folder, line: `container ${id}` }));
}

/** What the record notes after the folder: the data, and each container that
 * another folder started. Only a claim adds those; `make up` keeps the backend's
 * container, with its old folder, until `make down`. */
const notes = (containers, volumes) => [
  ...volumes,
  ...containers.filter((c) => !isHere(c.folder)).map((c) => c.line),
];

if (process.argv.includes("--claim")) {
  const { STACK } = process.env;
  if (STACK !== project) {
    stop(
      `${STACK ? `"${STACK}" is not this folder's local setup` : "No name was given"}. This folder's is "${project}".`,
      "Type the full name of the setup, with the same SLOT if you use one: make claim STACK=<name>",
    );
  }
  let before = "nobody";
  let known = [];
  try {
    const [folder, ...lines] = readFileSync(record, "utf8").split("\n");
    before = JSON.stringify(folder);
    known = lines;
  } catch (error) {
    if (error.code !== "ENOENT") before = error.message;
  }
  const containers = setupContainers();
  const folders = [...new Set(containers.map((c) => `"${c.folder}"`))];
  const volumes = dataVolumes();
  const names = volumes.map((line) => line.split(" ")[1]).join(", ");
  const unknown =
    containers.length === 0 && volumes.some((line) => !known.includes(line));
  // Before the change: afterwards nothing else knows who the owner was.
  console.log(`Local setup "${project}"
  Owner on record before: ${before}
  Folders Docker has containers from: ${folders.join(", ") || "none"}
  Saved data: ${names || "none"}${unknown ? " (no record says whose: it could be another folder's)" : ""}`);
  writeRecord(notes(containers, volumes), renameSync);
  console.log(`  Owner on record now: "${readRecord()?.folder}"
Only the record was changed. From now on make works on this setup here, and
make reset wipes its data. In any other folder make refuses it, but a make dev
that is already running there goes on: stop that one first.
Not yours? If this folder ever started it, first run here: make down${slot}${typedName}
Then delete the record: ${record}
After that make refuses the data here. Its owner may have to claim it.`);
  process.exit();
}

let owner = ownRecord();
// Ask Docker even when this folder is on record: branches from before the
// records can wipe a setup and start their own under the same name.
const containers = setupContainers();
const others = containers.filter(
  (c) => !isHere(c.folder) && !owner?.lines.includes(c.line),
);
if (others.length > 0) stopForeign(others.map((c) => c.folder));
const volumes = dataVolumes();
// Without containers to tell whose data this is, it must be the data on record.
if (
  containers.length === 0 &&
  volumes.some((volume) => !owner?.lines.includes(volume))
) {
  stop(
    `The local setup "${project}" has saved data, but ${owner ? "it isn't the data this folder has on record" : "nobody is on record as its owner"}.\nIt could be another folder's data.`,
  );
}
if (
  containers.length > 0 ||
  (owner === null && process.argv.includes("--start"))
) {
  // Read it again: another folder may have come first while Docker answered.
  owner = ownRecord();
  const lines = notes(containers, volumes);
  // Not when nothing changed: that could undo a claim made at this moment.
  if (owner?.lines.join("\n") !== [...lines, ""].join("\n")) {
    writeRecord(lines, owner ? renameSync : linkSync);
  }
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
      ANOTHER_NUMBER,
    );
  }
}

#!/usr/bin/env node
// Stops make before it starts, stops, wipes or seeds a local setup that isn't
// this folder's. SLOT has only 90 values, so two folders can get the same
// Compose project, and with it the same database. The owner is on record in
// ~/.tsws-local-stacks/<project>: outside the repo, because separate clones
// share numbers too, and outside Docker, because `make down` removes the
// containers and a volume doesn't say whose it is.
//
//   --start  (up, reset) also put a new setup on record, before it exists
//   --port   (seed) also check the backend that `make seed` writes to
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
const MORE = `More: docs/local-stack.md, "Shared numbers".`;
const ANOTHER_NUMBER = `Run it again with another number from 90 up, for example: make dev SLOT=95
Then add the same SLOT to every later make command in this folder.`;
const NUMBER_OR_CLAIM = `${ANOTHER_NUMBER}

Or, only if its data is really yours, take it over: make claim STACK=${project}${slot}
Agents: only a setup you created, or with a yes from the person whose data it is.`;

function stop(problem, whatToDo = NUMBER_OR_CLAIM) {
  console.error(
    `\nStopped, nothing was changed. ${problem}\n\n${whatToDo}\n${MORE}\n`,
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

/** The folder on record, or null when there is no record. */
function readRecord() {
  try {
    const folder = readFileSync(record, "utf8").replace(/\n$/, "");
    if (path.isAbsolute(folder)) return folder;
    throw new Error("There is no folder in it.");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    stop(
      `The owner record of the local setup "${project}" can't be read:\n  ${record}\n  ${error.message}`,
    );
  }
}

/** Puts this folder on record. linkSync keeps a record that is already there;
 * a claim passes renameSync, which replaces it. */
function writeRecord(put = linkSync) {
  const draft = `${record}.${process.pid}`;
  try {
    mkdirSync(records, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(draft, `${here}\n`);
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

const containers = `[${label("project")},${label("project.working_dir")}]`;
/** The folder of each container Docker has for this setup, stopped ones too. */
const containerFolders = () =>
  docker("ps", "-a", "--format", containers)
    .filter(([name]) => name === project)
    .map(([, folder]) => folder);

if (process.argv.includes("--claim")) {
  const { STACK } = process.env;
  if (STACK !== project) {
    stop(
      `${STACK ? `"${STACK}" is not this folder's local setup` : "No name was given"}. This folder's is "${project}".`,
      "Type the full name of the setup, with the same SLOT if you use one: make claim STACK=<name>",
    );
  }
  let before = "nobody";
  try {
    before = JSON.stringify(readFileSync(record, "utf8").trim());
  } catch (error) {
    if (error.code !== "ENOENT") before = error.message;
  }
  const folders = [...new Set(containerFolders())].map((f) => `"${f}"`);
  writeRecord(renameSync);
  console.log(`Local setup "${project}"
  Owner on record before: ${before}
  Folders Docker has containers from: ${folders.join(", ") || "none"}
  Owner on record now: "${readRecord()}"
Only the record was changed. From now on make works on this setup here, and
make reset wipes its data, also data without containers. In any other folder
make refuses it. Not yours? Run the same claim in the folder named above.`);
  process.exit();
}

let owner = readRecord();
if (owner === null) {
  // Not on record yet: started before there were records, or new.
  const folders = containerFolders();
  const others = folders.filter((folder) => !isHere(folder));
  if (others.length > 0) stopForeign(others);
  const volumes = `[{{json .Name}},${label("project")}]`;
  if (
    folders.length === 0 &&
    docker("volume", "ls", "--format", volumes).some(
      ([name, of]) => of === project || name.startsWith(`${project}_`),
    )
  ) {
    stop(
      `The local setup "${project}" has saved data, but nobody is on record as its owner.\nIt could be another folder's data.`,
    );
  }
  if (folders.length > 0 || process.argv.includes("--start")) {
    writeRecord();
    owner = readRecord() ?? "";
  }
}
if (owner !== null && !isHere(owner)) stopForeign([owner]);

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

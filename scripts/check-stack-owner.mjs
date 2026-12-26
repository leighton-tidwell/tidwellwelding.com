#!/usr/bin/env node
// Stops make before it starts, stops, wipes or seeds a local setup that isn't
// this folder's. SLOT has only 90 values, so two worktrees can get the same
// Compose project, and with it the same database. Docker's containers record
// the folder that started them; a volume records nobody. Only reads.
//
//   node scripts/check-stack-owner.mjs          who owns COMPOSE_PROJECT_NAME?
//   node scripts/check-stack-owner.mjs --port   ...and the backend `make seed` writes to?
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";

const project = process.env.COMPOSE_PROJECT_NAME ?? "";
const here = realpathSync.native(".");
const ANOTHER_NUMBER = `Run it again with another number from 90 up, for example: make dev SLOT=95
Then add the same SLOT to every later make command in this folder.
More: docs/local-stack.md, "Shared numbers".`;

function stop(problem, whatToDo) {
  console.error(`\nStopped, nothing was changed. ${problem}\n\n${whatToDo}\n`);
  process.exit(1);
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

// One [project, folder] per container.
const CONTAINER =
  '[{{json (.Label "com.docker.compose.project")}},{{json (.Label "com.docker.compose.project.working_dir")}}]';
const VOLUME =
  '[{{json .Name}},{{json (.Label "com.docker.compose.project")}}]';

function isHere(folder) {
  try {
    return path.isAbsolute(folder) && realpathSync.native(folder) === here;
  } catch {
    return false; // the folder is gone, so it isn't this one
  }
}
const list = (folders) =>
  [...new Set(folders)]
    .map((folder) => `\n  ${JSON.stringify(folder || "(no folder on record)")}`)
    .join("");

// Compose would fall back to the folder's name when this is empty.
if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) {
  stop(`"${project}" is not a usable COMPOSE_PROJECT_NAME.`, ANOTHER_NUMBER);
}

const folders = docker("ps", "-a", "--format", CONTAINER)
  .filter(([name]) => name === project)
  .map(([, folder]) => folder);
const others = folders.filter((folder) => !isHere(folder));
if (others.length > 0) {
  stop(
    `The local setup "${project}" belongs to another folder:${list(others)}\nThis folder is:${list([here])}`,
    ANOTHER_NUMBER,
  );
}
if (folders.length === 0) {
  const volumes = docker("volume", "ls", "--format", VOLUME).filter(
    ([name, owner]) => owner === project || name.startsWith(`${project}_`),
  );
  if (volumes.length > 0) {
    stop(
      `The local setup "${project}" has saved data, but nobody is on record as its owner.\nIt could be another folder's data.`,
      ANOTHER_NUMBER,
    );
  }
}

if (process.argv.includes("--port")) {
  // The address seed.mjs writes to, whichever variable it was changed through.
  const url = process.env.CONVEX_SELF_HOSTED_URL ?? "";
  const port = url.match(/:(\d+)$/)?.[1];
  const running = port
    ? docker("ps", "--filter", `publish=${port}`, "--format", CONTAINER)
    : [];
  if (running.length === 0) {
    stop(
      `No local setup is running at "${url}".`,
      "Start this folder's first: make up (with the same SLOT, if you use one).",
    );
  }
  const other = running.find(
    ([name, folder]) => name !== project || !isHere(folder),
  );
  if (other) {
    stop(
      `The backend at ${url} belongs to the local setup "${other[0]}" of:${list([other[1]])}\nThis folder's is "${project}", in:${list([here])}`,
      ANOTHER_NUMBER,
    );
  }
}

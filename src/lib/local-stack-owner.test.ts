import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Runs the real Makefile in throwaway folders with a throwaway home, against a
// fake `docker` that answers from docker.json and writes down what it was asked
// to change. Real Docker is never reached: the fakes come first in PATH.
type Setup = {
  record?: string;
  containers?: ReturnType<typeof mine>[];
  volumes?: (typeof DATA)[];
  silent?: boolean;
  portTaken?: boolean;
  /** Answer about volumes only once this many commands have asked. */
  together?: number;
};

const FAKE_DOCKER = `#!/usr/bin/env node
const fs = require("node:fs");
const { FAKE, HOME, COMPOSE_PROJECT_NAME: project, CONVEX_PORT: port } = process.env;
const state = JSON.parse(fs.readFileSync(FAKE + "/docker.json", "utf8"));
const args = process.argv.slice(2);
const print = (rows) => rows.forEach((row) => console.log(JSON.stringify(row)));
const notThis = (x) => x.project !== project;
if (state.silent) { console.error("Cannot connect to the Docker daemon"); process.exit(1); }
if (args[0] === "ps") {
  const publish = args.find((a) => a.startsWith("publish="))?.slice(8);
  print(state.containers
    .filter((c) => (args.includes("-a") || c.running) && (!publish || c.port === publish))
    .map((c) => (publish ? c.project : [c.project, c.dir])));
} else if (args[0] === "volume" && args[1] === "ls") {
  fs.appendFileSync(FAKE + "/asked", ".");
  for (let i = 0; i < 500 && fs.statSync(FAKE + "/asked").size < state.together; i++)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  print(state.volumes.map((v) => [v.name, v.project]));
} else if (args[0] === "volume") {
  print(state.volumes.filter((v) => args.includes(v.name)).map((v) => [v.name, v.made]));
} else {
  const onRecord = fs.existsSync(HOME + "/.tsws-local-stacks/" + project);
  fs.appendFileSync(FAKE + "/calls", [...args, project, port, onRecord ? "on record" : "NOT on record"].join(" ") + "\\n");
  if (state.portTaken) process.exit(1);
  const made = String((state.clock = (state.clock ?? 0) + 1));
  if (args[1] === "down") state.containers = state.containers.filter(notThis);
  if (args.includes("-v")) state.volumes = state.volumes.filter(notThis);
  if (args[1] === "up") {
    // Like Compose: what is there already stays, with its old folder.
    if (state.containers.every(notThis))
      state.containers.push({ id: "c" + made, project, dir: process.cwd(), port });
    for (const c of state.containers) if (!notThis(c)) c.running = true;
    if (state.volumes.every(notThis))
      state.volumes.push({ name: project + "_convex-data", project, made });
  }
  fs.writeFileSync(FAKE + "/docker.json", JSON.stringify(state));
}
`;
const DATA = { name: "tsws-95_convex-data", project: "tsws-95", made: "0" };
const UP = "compose up -d --wait tsws-95 20951 on record";
const DOWN = "compose down tsws-95 20951 on record";
const WIPE = "compose down -v tsws-95 20951 on record";

let tmp: string;
let repo: string;
let other: string;
let record: string;

// Every `make` starts a few processes; CI runners are several times slower.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "stack-owner-")));
  repo = path.join(tmp, "my folder");
  other = path.join(tmp, "other folder");
  record = path.join(tmp, ".tsws-local-stacks/tsws-95");
  for (const folder of [repo, other]) {
    mkdirSync(path.join(folder, "local"), { recursive: true });
    cpSync("Makefile", path.join(folder, "Makefile"));
    cpSync("scripts", path.join(folder, "scripts"), { recursive: true });
    writeFileSync(
      path.join(folder, "local/seed.mjs"),
      `import { appendFileSync } from "node:fs";
       appendFileSync(process.env.FAKE + "/calls", "seed\\n");`,
    );
  }
  const exec = { mode: 0o755 };
  mkdirSync(path.join(tmp, "bin"));
  writeFileSync(path.join(tmp, "bin/docker"), FAKE_DOCKER, exec);
  const pnpm = '#!/bin/sh\necho pnpm >> "$FAKE/calls"\n';
  writeFileSync(path.join(tmp, "bin/pnpm"), pnpm, exec);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** Runs a shell line; without a setup, all stays as the last run left it. */
function shell(setup: Setup | null, line: string) {
  if (setup) {
    const state = { containers: [], volumes: [], ...setup };
    writeFileSync(path.join(tmp, "docker.json"), JSON.stringify(state));
    rmSync(path.dirname(record), { recursive: true, force: true });
    if (setup.record !== undefined) {
      mkdirSync(path.dirname(record));
      writeFileSync(record, setup.record);
    }
  }
  writeFileSync(path.join(tmp, "calls"), "");
  writeFileSync(path.join(tmp, "asked"), "");
  const run = spawnSync("bash", ["-c", line], {
    cwd: repo,
    encoding: "utf8",
    // Not all of process.env: an outer `make` exports its own name and ports.
    env: {
      PATH: `${path.join(tmp, "bin")}:${process.env.PATH}`,
      HOME: tmp,
      FAKE: tmp,
      NODE_ENV: "test",
    },
  });
  const calls = readFileSync(path.join(tmp, "calls"), "utf8").split("\n");
  return {
    ok: run.status === 0,
    error: run.stderr,
    calls: calls.filter((call) => call && call !== "pnpm"),
    pushed: calls.includes("pnpm"),
    record: existsSync(record) ? readFileSync(record, "utf8") : undefined,
  };
}
const make = (setup: Setup | null, args: string) =>
  shell(setup, `make ${args} SLOT=95`);
/** Runs a shell line in the other folder, as a branch without the check would. */
const oldBranch = (line: string) =>
  shell(
    null,
    `cd "${other}" && export COMPOSE_PROJECT_NAME=tsws-95 CONVEX_PORT=20951; ${line}`,
  );
const mine = (more = {}) => ({
  project: "tsws-95",
  dir: repo,
  running: true,
  port: "20951",
  ...more,
});
const theirs = (more = {}) => mine({ dir: other, ...more });

describe("a local setup that isn't this folder's", () => {
  // Not `dev`: without the check, its `kill 0` would end this test run too.
  test.each<[string, () => Setup, string]>([
    [
      "another folder's containers",
      () => ({ containers: [theirs({ running: false })] }),
      "other folder",
    ],
    [
      "this folder's containers and another's",
      () => ({ containers: [mine(), theirs()] }),
      "other folder",
    ],
    [
      "another folder on record, with data",
      () => ({ record: other, containers: [mine()], volumes: [DATA] }),
      "other folder",
    ],
    [
      "another folder on record, without data",
      () => ({ record: other }),
      "other folder",
    ],
    [
      "data without an owner",
      () => ({ volumes: [DATA] }),
      "nobody is on record as its owner",
    ],
    [
      "data that isn't the data on record",
      () => ({ record: `${repo}\nvolume ${DATA.name} 1`, volumes: [DATA] }),
      "isn't the data this folder has on record",
    ],
    [
      "a record that can't be read",
      () => ({ record: "", containers: [mine()] }),
      "can't be read",
    ],
    [
      "Docker not answering",
      () => ({ silent: true }),
      "Cannot connect to the Docker daemon",
    ],
  ])("%s: no command changes anything", (_, setup, says) => {
    for (const args of "up,down,reset,seed,e2e,-j8 screenshot".split(",")) {
      const run = make(setup(), args);
      expect(run, args).toMatchObject({ ok: false, calls: [], pushed: false });
      expect(run.record, args).toBe(setup().record);
      expect(run.error).toContain(says);
    }
  });

  test("the error names the setup, its owner and the way out", () => {
    const { error } = make({ record: other }, "up");
    expect(error).toContain('"tsws-95" belongs to another folder');
    expect(error).toContain(other);
    expect(error).toContain("make dev SLOT=95");
  });

  test("make -i, which ignores errors, still wipes and pushes nothing", () => {
    const setup = { record: other, containers: [theirs()] };
    expect(make(setup, "-i reset")).toMatchObject({ calls: [], pushed: false });
  });

  test("a setup that a branch without the records took over is left alone", () => {
    const refused = () => {
      for (const args of ["up", "down", "seed", "reset"])
        expect(make(null, args), args).toMatchObject({ ok: false, calls: [] });
    };
    make({}, "up");
    make(null, "down");
    oldBranch("docker compose down -v; docker compose up");
    refused();
    oldBranch("docker compose down");
    refused();
  });

  test("make up pushes nothing to a backend that is not this folder's", () => {
    const setup = {
      containers: [theirs({ project: "tsws-7", port: "20071" })],
    };
    const address = "CONVEX_SELF_HOSTED_URL=http://127.0.0.1:20071";
    const run = make(setup, `up ${address}`);
    expect(run).toMatchObject({ ok: false, calls: [UP], pushed: false });
  });

  test("make down leaves Docker alone when there is nothing to stop", () => {
    const run = make({}, "down");
    expect(run).toMatchObject({ ok: true, calls: [], record: undefined });
  });

  test("an empty project name is refused: Compose would use the folder's", () => {
    const run = make({}, "reset COMPOSE_PROJECT_NAME=");
    expect(run).toMatchObject({ ok: false, calls: [] });
  });

  test("make seed refuses a backend that is not this folder's", () => {
    const neighbour = theirs({ project: "tsws-7", port: "20071" });
    const running = { containers: [mine(), neighbour] };
    for (const port of [
      "CONVEX_PORT=20071",
      "CONVEX_SELF_HOSTED_URL=http://127.0.0.1:20071",
    ]) {
      const run = make(running, `seed ${port}`);
      expect(run).toMatchObject({ ok: false, calls: [] });
      expect(run.error).toContain('belongs to the local setup "tsws-7"');
    }
    const stopped = make({ containers: [mine({ running: false })] }, "seed");
    expect(stopped).toMatchObject({ ok: false, calls: [] });
    expect(stopped.error).toContain("No local setup is running");
  });

  test("two first starts at once: one wins, the other is stopped", () => {
    const up = (folder: string) => `make -C "${folder}" up SLOT=95 &`;
    // More than one round: an unsafe write can get away with a single one.
    for (let round = 0; round < 4; round++) {
      const both = shell({ together: 2 }, `${up(repo)} ${up(other)} wait`);
      expect(both.calls).toEqual([UP]);
      expect(both.error).toContain('"tsws-95" belongs to another folder');
    }
  });
});

describe("this folder's own local setup", () => {
  test("a new one goes on record; down, up and reset keep working on it", () => {
    // Neighbours whose names only look alike.
    const docker = {
      containers: [theirs({ project: "tsws-9", port: "20091" })],
      volumes: [{ ...DATA, name: "tsws-950_convex-data", project: "tsws-950" }],
    };
    const started = { ok: true, calls: [UP], pushed: true };
    expect(make(docker, "up")).toMatchObject({
      ...started,
      record: `${repo}\nvolume ${DATA.name} 1\n`,
    });
    for (let round = 0; round < 2; round++) {
      expect(make(null, "down")).toMatchObject({ ok: true, calls: [DOWN] });
      expect(make(null, "up")).toMatchObject(started);
      expect(make(null, "down")).toMatchObject({ ok: true, calls: [DOWN] });
      expect(make(null, "reset").calls).toEqual([WIPE, UP, "seed"]);
    }
  });

  test.each([
    ["running", {}],
    ["stopped", { running: false }],
  ])("a %s one from before the records gets one before it goes", (_, state) => {
    const docker = { containers: [mine(state)], volumes: [DATA] };
    expect(make(docker, "down").calls).toEqual([DOWN]);
    expect(make(docker, "reset").calls).toEqual([WIPE, UP, "seed"]);
  });

  // -j8 runs targets side by side, but seeding must wait for the backend.
  test.each(["reset", "-j8 reset"])(
    "make %s puts a new one on record before it wipes, and seeds last",
    (args) => {
      expect(make({}, args).calls).toEqual([WIPE, UP, "seed"]);
    },
  );

  test("it is recognised through a symlink and a trailing slash", () => {
    const link = path.join(tmp, "link");
    symlinkSync(repo, link);
    expect(make({ containers: [mine({ dir: `${link}/` })] }, "seed")).toEqual(
      expect.objectContaining({ calls: ["seed"], record: `${repo}\n` }),
    );
    expect(make({ record: `${link}/` }, "down").calls).toEqual([DOWN]);
  });

  test("nothing is pushed when another setup holds the port", () => {
    const run = make({ portTaken: true }, "up");
    expect(run).toMatchObject({ ok: false, calls: [UP], pushed: false });
  });
});

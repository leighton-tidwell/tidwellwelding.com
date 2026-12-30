import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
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
    .map((c) => (publish ? c.project : [c.project, c.dir, c.id])));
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

// Every `make` starts a few processes, and some tests run nine. On a computer
// where many agents work at once those took over 30 seconds.
vi.setConfig({ testTimeout: 90_000 });

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "stack-owner-")));
  repo = path.join(tmp, "my folder");
  other = path.join(tmp, "other folder");
  record = path.join(tmp, ".tsws-local-stacks/tsws-95");
  for (const folder of [repo, other]) {
    mkdirSync(path.join(folder, "local"), { recursive: true });
    cpSync("Makefile", path.join(folder, "Makefile"));
    cpSync("scripts", path.join(folder, "scripts"), { recursive: true });
    // `make up` changes a file in here while it pushes.
    cpSync("convex/lib", path.join(folder, "convex/lib"), { recursive: true });
    writeFileSync(
      path.join(folder, "local/seed.mjs"),
      `import { appendFileSync } from "node:fs";
       appendFileSync(process.env.FAKE + "/calls", "seed\\n");`,
    );
    writeFileSync(
      path.join(folder, "scripts/screenshot.mjs"),
      `import { appendFileSync } from "node:fs";
       appendFileSync(process.env.FAKE + "/calls", "screenshot\\n");`,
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
    output: run.stdout,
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
  id: "old",
  project: "tsws-95",
  dir: repo,
  running: true,
  port: "20951",
  ...more,
});
const theirs = (more = {}) => mine({ dir: other, ...more });
/** The record after a claim: this folder, and exactly what was there. */
const CLAIMED = () => `${repo}\nvolume ${DATA.name} 0\ncontainer old\n`;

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

  test("the error names the exact claim command, and that command works", () => {
    const { error } = make({ record: other, volumes: [DATA] }, "reset");
    const [command] = error.match(/make claim .+/) ?? [""];
    expect(command).toBe("make claim STACK=tsws-95 SLOT=95");
    expect(shell(null, command)).toMatchObject({
      ok: true,
      record: `${repo}\nvolume ${DATA.name} 0\n`,
    });
  });

  test("the claim command it names repeats a project name typed after make", () => {
    const name = "COMPOSE_PROJECT_NAME=tsws-95";
    const run = shell({ record: other }, `make reset ${name}`);
    const [command] = run.error.match(/make claim .+/) ?? [""];
    expect(command).toBe(`make claim STACK=tsws-95 ${name}`);
    expect(shell(null, command).ok).toBe(true);
  });

  test("make -i, which ignores errors, still wipes and pushes nothing", () => {
    const setup = { record: other, containers: [theirs()] };
    expect(make(setup, "-i reset")).toMatchObject({ calls: [], pushed: false });
  });

  test.each(["e2e", "screenshot"])(
    "make -i %s, which ignores errors, still does nothing to it",
    (args) => {
      const run = make({ record: other, containers: [theirs()] }, `-i ${args}`);
      expect(run).toMatchObject({ calls: [], pushed: false });
    },
  );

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

  test("make screenshot works on it after seeding, and -i on no other", () => {
    expect(make({}, "screenshot").calls).toEqual([UP, "seed", "screenshot"]);
    const setup = { record: other, containers: [theirs()] };
    expect(make(setup, "-i screenshot").calls).toEqual([]);
  });

  // `set -m` gives `dev` a process group of its own for its `kill 0`.
  const DEPLOY = "convex deploy";
  const ENV = "convex env";
  describe.each([
    ["up", [DEPLOY, ENV, ENV]],
    ["dev", [DEPLOY, ENV, ENV, "convex dev", "next dev"]],
    ["seed", ["seed"]],
    ["e2e", [DEPLOY, ENV, ENV, "playwright test"]],
  ])("make %s runs every command without a deploy key", (target, commands) => {
    const KEYS = "CONVEX_DEPLOY_KEY=made-up CONVEX_DEPLOYMENT_TOKEN=made-up";
    test.each([
      ["from the shell", `export ${KEYS}; make ${target}`],
      ["typed after make", `make ${target} ${KEYS}`],
    ])("%s", (_, line) => {
      const key = "[$CONVEX_DEPLOY_KEY$CONVEX_DEPLOYMENT_TOKEN]";
      writeFileSync(
        path.join(tmp, "bin/pnpm"),
        // Once `next dev` ends, `dev` stops `convex dev`: let that write first.
        `#!/bin/bash
         for ((i = 0; i < 200; i++)); do
           [ "$2" != next ] || grep -q "convex dev" "$FAKE/calls" && break
           sleep 0.1
         done
         echo "$2 $3 ${key}" >> "$FAKE/calls"`,
      );
      writeFileSync(
        path.join(repo, "local/seed.mjs"),
        `import { execSync } from "node:child_process";
         execSync('echo "seed ${key}" >> "$FAKE/calls"');`,
      );
      const { calls } = shell(
        { containers: [mine()] },
        `set -m; ${line} SLOT=95 & wait`,
      );
      const ran = calls.filter((call) => !call.startsWith("compose "));
      // `dev` starts its last two side by side.
      expect(ran.sort()).toEqual(commands.map((c) => `${c} []`).sort());
    });
  });

  test("nothing is pushed when another setup holds the port", () => {
    const run = make({ portTaken: true }, "up");
    expect(run).toMatchObject({ ok: false, calls: [UP], pushed: false });
  });
});

describe("make claim", () => {
  test.each<[string, () => Setup, string]>([
    ["another folder's record", () => ({ record: other }), "other folder"],
    ["a record that can't be read", () => ({ record: "" }), '""'],
    ["no record", () => ({}), "nobody"],
  ])(
    "replaces %s, says what was there and changes nothing else",
    (_, setup, before) => {
      const docker = { containers: [theirs()], volumes: [DATA] };
      const run = make({ ...docker, ...setup() }, "claim STACK=tsws-95");
      expect(run).toMatchObject({ ok: true, calls: [], pushed: false });
      expect(run.record).toBe(CLAIMED());
      expect(run.output.match(/on record before: (.+)/)?.[1]).toContain(before);
      expect(run.output).toContain(`containers from: "${other}"`);
      // From now on it is this folder's, and no longer the other one's.
      expect(make(null, "seed").calls).toEqual(["seed"]);
      const back = shell(null, `make -C "${other}" reset SLOT=95`);
      expect(back).toMatchObject({ ok: false, calls: [] });
    },
  );

  test.each([
    "claim",
    "claim STACK=",
    "claim STACK=tsws-7",
    "claim STACK=95",
    "claim STACK=tsws-*",
    "claim STACK=tsws-9",
    "claim STACK=tsws-950",
    "claim STACK='tsws-$(SLOT)'",
    "claim STACK='$(COMPOSE_PROJECT_NAME)'",
  ])(
    "make %s is refused: only the full name of this folder's setup counts",
    (args) => {
      const run = make({ record: other }, args);
      expect(run).toMatchObject({ ok: false, calls: [], record: other });
      expect(run.error).toContain('This folder\'s is "tsws-95"');
    },
  );

  test.each(["STACK=tsws-95 make", "export STACK=tsws-95; make -e"])(
    "%s claim is refused: the name must be typed after make",
    (command) => {
      const run = shell({ record: other }, `${command} claim SLOT=95`);
      expect(run).toMatchObject({ ok: false, calls: [], record: other });
      expect(run.error).toContain("No name was given");
    },
  );

  test("it says whether there is saved data, and when no record says whose", () => {
    const saved = (setup: Setup) =>
      make(setup, "claim STACK=tsws-95").output.match(/Saved data: (.+)/)?.[1];
    expect(saved({})).toBe("none");
    const record = `${other}\nvolume ${DATA.name} `;
    expect(saved({ record: `${record}0`, volumes: [DATA] })).toBe(DATA.name);
    expect(saved({ containers: [theirs()], volumes: [DATA] })).toBe(DATA.name);
    const unknown = `${DATA.name} (no record says whose: it could be another folder's)`;
    expect(saved({ volumes: [DATA] })).toBe(unknown);
    // Made after what the old owner has on record: a third folder's, maybe.
    expect(saved({ record: `${record}7`, volumes: [DATA] })).toBe(unknown);
  });

  // The last one is a branch without the check that started on another's data.
  test.each<[string, () => Setup, string[]]>([
    ["nobody was on record", () => ({}), []],
    ["it was started here since", () => ({}), ["up", "down"]],
    [
      "this folder was on record with other data",
      () => ({ record: `${repo}\nvolume ${DATA.name} 7` }),
      ["up", "down"],
    ],
    [
      "another folder was on record with other data",
      () => ({ record: `${other}\nvolume ${DATA.name} 7` }),
      ["up", "down"],
    ],
    [
      "it was started here before",
      () => ({ record: other, containers: [mine()] }),
      ["down"],
    ],
  ])("undone as it says, reset is refused again: %s", (_, setup, since) => {
    const docker = { volumes: [DATA], ...setup() };
    const { output } = make(docker, "claim STACK=tsws-95");
    expect(output).toContain(
      "ever started it, first run here: make down SLOT=95\n",
    );
    expect(output).toContain(`Then delete the record: ${record}\n`);
    for (const args of since) expect(make(null, args).ok, args).toBe(true);
    rmSync(record);
    const inOther = (args: string) =>
      shell(null, `make -C "${other}" ${args} SLOT=95`);
    for (const run of [make(null, "reset"), inOther("reset")]) {
      expect(run).toMatchObject({ ok: false, calls: [] });
      expect(run.error).toContain("nobody is on record");
    }
    // The owner can still take it back.
    expect(inOther("claim STACK=tsws-95").ok).toBe(true);
    expect(inOther("up").ok).toBe(true);
  });

  test("it says who the owner was before it changes the record", () => {
    // A folder in the record's place: writing the record fails.
    const run = shell(
      { containers: [theirs()] },
      `mkdir -p "${record}/x"; make claim STACK=tsws-95 SLOT=95; rm -r "${record}"; false`,
    );
    expect(run.error).toContain("can't be written");
    expect(run.output).toContain(`containers from: "${other}"`);
  });

  test("it stops when Docker does not answer", () => {
    const run = make({ record: other, silent: true }, "claim STACK=tsws-95");
    expect(run).toMatchObject({ ok: false, calls: [], record: other });
    expect(run.error).toContain("Cannot connect to the Docker daemon");
  });

  test.each(["down", "up", "reset"])(
    "make %s works on the containers and data that were there",
    (args) => {
      const docker = { containers: [theirs()], volumes: [DATA] };
      make({ ...docker, record: other }, "claim STACK=tsws-95");
      // The second round has a record that a command wrote, not the claim.
      for (let round = 0; round < 2; round++) {
        expect(make(null, "up")).toMatchObject({ ok: true, record: CLAIMED() });
      }
      expect(make(null, args).ok).toBe(true);
      expect(make(null, "down").calls).toEqual([DOWN]);
      expect(make(null, "reset").calls).toEqual([WIPE, UP, "seed"]);
    },
  );

  test("the record is left alone when nothing changed", () => {
    // Writing it again could undo another folder's claim made at that moment.
    const docker = { containers: [theirs()], volumes: [DATA] };
    make({ ...docker, record: other }, "claim STACK=tsws-95");
    expect(make(null, "up").ok).toBe(true);
    // The time too: Linux can give a rewritten file the same inode again.
    utimesSync(record, 0, 0);
    const { ino } = statSync(record);
    expect(make(null, "up").ok).toBe(true);
    expect(statSync(record)).toMatchObject({ ino, mtimeMs: 0 });
  });

  test.each([
    ["new containers", "docker compose down; docker compose up"],
    ["new data", "docker compose down -v; docker compose up"],
    [
      "new data, without containers",
      `docker compose down -v; docker compose up; docker compose down`,
    ],
  ])("it doesn't cover %s from another folder", (_, line) => {
    const docker = { containers: [theirs()], volumes: [DATA] };
    make({ ...docker, record: other }, "claim STACK=tsws-95");
    oldBranch(line);
    for (const args of ["up", "down", "seed", "reset"]) {
      const run = make(null, args);
      expect(run, args).toMatchObject({ ok: false, calls: [] });
      expect(run.record, args).toBe(CLAIMED());
    }
  });
});

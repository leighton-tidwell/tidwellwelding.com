import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Runs the real Makefile in a throwaway folder against a fake `docker`, which
// answers from docker.json and writes down what it was asked to do. Real Docker
// is never reached: the fakes come first in PATH.
type Docker = {
  containers?: {
    project: string;
    dir: string;
    running: boolean;
    port: string;
  }[];
  volumes?: { name: string; project: string }[];
  silent?: boolean;
  portTaken?: boolean;
};

const FAKE_DOCKER = `#!/usr/bin/env node
const fs = require("node:fs");
const file = process.env.FAKE + "/docker.json";
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const { COMPOSE_PROJECT_NAME: project, CONVEX_PORT: port } = process.env;
const note = (line) => fs.appendFileSync(process.env.FAKE + "/calls", line + "\\n");
const print = (rows) => rows.forEach((row) => console.log(JSON.stringify(row)));
const notThis = (x) => x.project !== project;
if (state.silent) { console.error("Cannot connect to the Docker daemon"); process.exit(1); }
if (args[0] === "ps") {
  note("asked");
  const publish = args.find((a) => a.startsWith("publish="))?.slice(8);
  print(state.containers
    .filter((c) => (args.includes("-a") || c.running) && (!publish || c.port === publish))
    .map((c) => [c.project, c.dir]));
} else if (args[0] === "volume" && args[1] === "ls") {
  print(state.volumes.map((v) => [v.name, v.project]));
} else {
  note(["docker", ...args, project, port].join(" "));
  if (state.portTaken) process.exit(1);
  if (args[1] !== "stop") state.containers = state.containers.filter(notThis);
  if (args.includes("-v")) state.volumes = state.volumes.filter(notThis);
  if (args[1] === "up") {
    state.containers.push({ project, dir: process.cwd(), running: true, port });
    state.volumes.push({ name: project + "_convex-data", project });
  }
  fs.writeFileSync(file, JSON.stringify(state));
}
`;
const NOTE = (line: string) => `#!/bin/sh\necho ${line} >> "$FAKE/calls"\n`;
const DATA = { name: "tsws-95_convex-data", project: "tsws-95" };
const UP = "docker compose up -d --wait tsws-95 20951";

let tmp: string;
let repo: string;

// Every `make` starts a few processes; CI runners are several times slower.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "stack-owner-"));
  repo = path.join(tmp, "my folder");
  for (const dir of ["bin", "other folder", "my folder/local"]) {
    mkdirSync(path.join(tmp, dir), { recursive: true });
  }
  cpSync("Makefile", path.join(repo, "Makefile"));
  cpSync("scripts", path.join(repo, "scripts"), { recursive: true });
  const exec = { mode: 0o755 };
  writeFileSync(path.join(tmp, "bin/docker"), FAKE_DOCKER, exec);
  writeFileSync(path.join(tmp, "bin/pnpm"), NOTE("pnpm"), exec);
  writeFileSync(
    path.join(repo, "local/seed.mjs"),
    `import { appendFileSync } from "node:fs";
     appendFileSync(process.env.FAKE + "/calls", "seed\\n");`,
  );
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** Runs make with SLOT=95; without `docker`, Docker stays as the last run left it. */
function make(docker: Docker | null, ...args: string[]) {
  const state = { containers: [], volumes: [], ...docker };
  if (docker) {
    writeFileSync(path.join(tmp, "docker.json"), JSON.stringify(state));
  }
  writeFileSync(path.join(tmp, "calls"), "");
  const run = spawnSync("make", [...args, "SLOT=95"], {
    cwd: repo,
    encoding: "utf8",
    // Not all of process.env: an outer `make` exports its own name and ports.
    env: {
      PATH: `${path.join(tmp, "bin")}:${process.env.PATH}`,
      FAKE: tmp,
      NODE_ENV: "test",
    },
  });
  const lines = readFileSync(path.join(tmp, "calls"), "utf8").split("\n");
  return {
    ok: run.status === 0,
    error: run.stderr,
    askedFirst: lines[0] === "asked",
    calls: lines.filter((line) => line && line !== "asked" && line !== "pnpm"),
    pushed: lines.includes("pnpm"),
  };
}
const mine = (more = {}) => ({
  project: "tsws-95",
  dir: repo,
  running: true,
  port: "20951",
  ...more,
});
const theirs = (more = {}) =>
  mine({ dir: path.join(tmp, "other folder"), ...more });

describe("a local setup that isn't this folder's", () => {
  const REFUSED = { ok: false, calls: [], pushed: false };

  // Not `dev`: without the check, its `kill 0` would end this test run too.
  test.each([
    ["another folder's", "other folder"],
    ["this folder's and another's", "other folder"],
    ["data without containers", "nobody is on record as its owner"],
    ["Docker not answering", "Cannot connect to the Docker daemon"],
  ])(
    "%s: up, down, reset, seed and what uses them change nothing",
    (state, says) => {
      const docker: Record<string, Docker> = {
        "another folder's": { containers: [theirs({ running: false })] },
        "this folder's and another's": { containers: [mine(), theirs()] },
        "data without containers": { volumes: [DATA] },
        "Docker not answering": { silent: true },
      };
      for (const args of [
        ["up"],
        ["down"],
        ["reset"],
        ["seed"],
        ["e2e"],
        ["-j8", "screenshot"],
      ]) {
        const run = make(docker[state]!, ...args);
        expect(run, args.join(" ")).toMatchObject(REFUSED);
        expect(run.error).toContain(says);
      }
    },
  );

  test("the error names the setup, its owner and the way out", () => {
    const { error } = make({ containers: [theirs()] }, "up");
    expect(error).toContain('"tsws-95" belongs to another folder');
    expect(error).toContain(path.join(tmp, "other folder"));
    expect(error).toContain("make dev SLOT=95");
  });

  test("make -i, which ignores errors, still wipes nothing", () => {
    expect(make({ containers: [theirs()] }, "-i", "reset").calls).toEqual([]);
  });

  test("an empty project name is refused: Compose would use the folder's", () => {
    expect(make({}, "reset", "COMPOSE_PROJECT_NAME=")).toMatchObject(REFUSED);
  });

  test("make seed refuses a backend that is not this folder's", () => {
    const neighbour = theirs({ project: "tsws-7", port: "20071" });
    const byPort = make(
      { containers: [mine(), neighbour] },
      "seed",
      "CONVEX_PORT=20071",
    );
    expect(byPort).toMatchObject(REFUSED);
    expect(byPort.error).toContain('belongs to the local setup "tsws-7"');
    const url = "CONVEX_SELF_HOSTED_URL=http://127.0.0.1:20071";
    expect(make(null, "seed", url)).toMatchObject(REFUSED);
    const stopped = make({ containers: [mine({ running: false })] }, "seed");
    expect(stopped).toMatchObject(REFUSED);
    expect(stopped.error).toContain("No local setup is running");
  });
});

describe("this folder's own local setup", () => {
  test("a new one starts, and SLOT sets its name and port together", () => {
    // Neighbours whose names only look alike.
    const docker = {
      containers: [theirs({ project: "tsws-9" })],
      volumes: [{ name: "tsws-950_convex-data", project: "tsws-950" }],
    };
    expect(make(docker, "up")).toMatchObject({
      ok: true,
      askedFirst: true,
      calls: [UP],
      pushed: true,
    });
  });

  test.each([
    ["running", {}],
    ["stopped", { running: false }],
  ])("reset wipes, starts and seeds a %s one", (_, state) => {
    const docker = { containers: [mine(state)], volumes: [DATA] };
    expect(make(docker, "reset")).toMatchObject({
      ok: true,
      askedFirst: true,
      calls: ["docker compose down -v tsws-95 20951", UP, "seed"],
    });
  });

  test("make down keeps the record of the owner, so make up works again", () => {
    make({}, "up");
    expect(make(null, "down").calls).toEqual([
      "docker compose stop tsws-95 20951",
    ]);
    expect(make(null, "up")).toMatchObject({ ok: true, calls: [UP] });
  });

  test("it is recognised through a symlink and a trailing slash", () => {
    const link = path.join(tmp, "link");
    symlinkSync(repo, link);
    const docker = { containers: [mine({ dir: `${link}/` })] };
    expect(make(docker, "seed")).toMatchObject({
      ok: true,
      askedFirst: true,
      calls: ["seed"],
    });
  });

  test("nothing is pushed when another setup holds the port", () => {
    expect(make({ portTaken: true }, "up")).toMatchObject({
      ok: false,
      askedFirst: true,
      calls: [UP],
      pushed: false,
    });
  });
});

"use node";

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { v } from "convex/values";
import { PDFDocument } from "pdf-lib";
import { internalAction } from "./lib/server";

/**
 * A measurement, never merged: how much time and memory a Node.js action and a
 * child process of it get. Every call starts at most one child, and answers
 * with numbers, versions, exit codes and messages written here.
 */

const MB = 1024 * 1024;
/** The caller stops an endless loop after this long. */
const LOOP_STOP_MS = 20_000;
/** No child lives longer than this: the caller kills it, and it ends itself. */
const HARD_STOP_MS = 25_000;
/** The most a child fills. With both processes' own use it stays under 1 GB. */
const MOST_MB = 768;
const STEP_MB = 16;
/** Memory is only filled where the machine itself has no more than this. */
const SMALL_MACHINE_MB = 1024;
/** How far the last child got, for the next call if this one dies with it. */
const PROGRESS = join(tmpdir(), "action-limits-progress.txt");

const mode = v.union(
  v.literal("info"),
  v.literal("ordinary"),
  v.literal("memory"),
  v.literal("loop"),
);
type ChildMode = "ordinary" | "memory" | "loop";

/** Lasts as long as the process does, so two calls can tell if they share it. */
const shared = globalThis as { limitsProcess?: { id: string; calls: number } };
shared.limitsProcess ??= { id: randomUUID().slice(0, 8), calls: 0 };
const thisProcess = shared.limitsProcess;

const inMb = (bytes: number) => Math.round(bytes / MB);

function machineMb(): number {
  const limit = process.constrainedMemory();
  return inMb(limit > 0 ? Math.min(limit, totalmem()) : totalmem());
}

/** One number, in MB, from a file Linux keeps about memory. */
function readMb(file: string, field: string): number | null {
  try {
    const found = readFileSync(file, "utf8").match(
      new RegExp(`^${field}:\\s+(\\d+) kB`, "m"),
    );
    return found ? Math.round(Number(found[1]) / 1024) : null;
  } catch {
    return null; // the process is gone, or this isn't Linux
  }
}

function takeProgress(): string | null {
  try {
    const text = readFileSync(PROGRESS, "utf8");
    rmSync(PROGRESS);
    return text;
  } catch {
    return null;
  }
}

/** What the child runs. It is this same file, so it brings the library along. */
const START_CHILD =
  "const file = await import(process.argv[1]); await file.childMain(process.argv[2], process.argv[1]);";

/** Not a Convex function: only the child process calls it. */
export async function childMain(what: ChildMode, file: string) {
  const startedAt = Date.now();
  const tell = (message: object) =>
    writeSync(1, `${JSON.stringify(message)}\n`);
  const timeIsUp = () => Date.now() - startedAt > HARD_STOP_MS;

  if (what === "ordinary") {
    let foundByName = true;
    try {
      createRequire(file).resolve("pdf-lib");
    } catch {
      foundByName = false;
    }
    const pdf = await PDFDocument.load(readFileSync(0));
    tell({ pages: pdf.getPageCount(), foundByName });
  } else if (what === "loop") {
    tell({ looping: true });
    while (!timeIsUp()) {
      // Busy on purpose: nothing in here gives way to a timer or a message.
    }
    tell({ endedItself: true });
  } else {
    const filled: Buffer[] = [];
    while (filled.length * STEP_MB < MOST_MB && !timeIsUp()) {
      filled.push(Buffer.alloc(STEP_MB * MB, 1));
      const filledMb = filled.length * STEP_MB;
      writeFileSync(PROGRESS, `${filledMb} MB filled`);
      tell({ filledMb });
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    tell({ endedItself: true, filledMb: filled.length * STEP_MB });
  }
}

async function runChild(what: ChildMode, input: Uint8Array) {
  const file = new URL(import.meta.url);
  file.search = "";
  const startedAt = Date.now();
  const child = spawn(
    process.execPath,
    ["--input-type=module", "-e", START_CHILD, file.href, what],
    // An empty environment: Node needs nothing from it to start.
    { env: {} as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "pipe"] },
  );
  let last = "";
  let trouble = "";
  let stoppedByCaller = false;
  child.stdout.on("data", (data: Buffer) => {
    last = data.toString().trim().split("\n").at(-1) ?? last;
    console.log(last);
  });
  child.stderr.on("data", (data: Buffer) => {
    trouble = (trouble + data.toString()).slice(0, 2000);
  });
  child.stdin.on("error", () => {}); // the child can be gone before it reads
  child.stdin.end(input);

  const most = { callerMb: 0, childMb: 0, togetherMb: 0 };
  let leastFreeMb: number | null = null;
  const sampling = setInterval(() => {
    const callerMb = readMb("/proc/self/status", "VmRSS") ?? 0;
    const childMb = readMb(`/proc/${child.pid}/status`, "VmRSS") ?? 0;
    const freeMb = readMb("/proc/meminfo", "MemAvailable");
    most.callerMb = Math.max(most.callerMb, callerMb);
    most.childMb = Math.max(most.childMb, childMb);
    most.togetherMb = Math.max(most.togetherMb, callerMb + childMb);
    if (freeMb !== null) leastFreeMb = Math.min(leastFreeMb ?? freeMb, freeMb);
  }, 20);
  const stop = setTimeout(
    () => {
      stoppedByCaller = true;
      child.kill("SIGKILL");
    },
    what === "loop" ? LOOP_STOP_MS : HARD_STOP_MS,
  );
  let giveUp: NodeJS.Timeout | undefined;
  try {
    const ended = await new Promise<object>((resolve) => {
      child.on("error", (error) => resolve({ couldNotStart: error.message }));
      child.on("close", (exitCode, signal) => resolve({ exitCode, signal }));
      giveUp = setTimeout(
        () => resolve({ stillThere: true }),
        HARD_STOP_MS + 3000,
      );
    });
    return {
      ...ended,
      stoppedByCaller,
      childMs: Date.now() - startedAt,
      lastMessage: last,
      // The child has no secrets to print: its environment is empty.
      childError: trouble.match(/^\w*Error.*$/m)?.[0].slice(0, 300) ?? null,
      most,
      leastFreeMb,
    };
  } finally {
    clearInterval(sampling);
    clearTimeout(stop);
    clearTimeout(giveUp);
    child.kill("SIGKILL");
  }
}

export const run = internalAction({
  args: { mode },
  returns: v.string(),
  handler: async (_ctx, args): Promise<string> => {
    const startedAt = Date.now();
    thisProcess.calls += 1;
    const about = {
      mode: args.mode,
      node: process.version,
      machineMb: machineMb(),
      // Convex builds the code in once a deploy has settled. Until then a
      // stand-in with more memory downloads it to the temporary folder.
      codeDownloaded: import.meta.url.includes(`${tmpdir()}/`),
      process: thisProcess.id,
      callInProcess: thisProcess.calls,
      leftByLastCall: takeProgress(),
    };
    if (args.mode === "info") return JSON.stringify(about);
    if (args.mode === "memory" && about.machineMb > SMALL_MACHINE_MB) {
      return JSON.stringify({ ...about, skipped: "too much memory here" });
    }
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const child = await runChild(args.mode, await pdf.save());
    takeProgress(); // the caller is still here, so nobody needs it
    return JSON.stringify({
      ...about,
      ...child,
      callMs: Date.now() - startedAt,
    });
  },
});

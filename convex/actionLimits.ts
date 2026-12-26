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
/** No child lives longer than this. The caller and the child's guard see to it. */
const HARD_STOP_MS = 25_000;
/** The most a child fills, and the most caller and child may use together. */
const MOST_MB = 640;
const MOST_TOGETHER_MB = 900;
const STEP_MB = 16;
/** Memory is only filled where the machine itself has no more than this. */
const SMALL_MACHINE_MB = 1024;
/** How far the last child got, for the next call if this one dies with it. */
const PROGRESS = join(tmpdir(), "action-limits-progress.txt");
/**
 * The log is public, so of a child's error only its kind goes out, and only
 * one of these. It has to start a line: Node prints a piece of the code first,
 * and that names errors too.
 */
const ERROR_KIND =
  /^(?:Range|Type|Syntax|Reference)?Error(?= \[|:)|(?<=^ {2}code: ')ERR_(?:MODULE_NOT_FOUND|MEMORY_ALLOCATION_FAILED|WORKER_OUT_OF_MEMORY|ACCESS_DENIED)(?=')|^FATAL ERROR(?=:)/gm;
/** The same for a child that doesn't start. */
const START_ERRORS = [
  "EACCES",
  "EAGAIN",
  "ENOENT",
  "ENOMEM",
  "ENOSYS",
  "EPERM",
];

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

function takeProgress(): number | null {
  try {
    const filledMb = Number(readFileSync(PROGRESS, "utf8"));
    rmSync(PROGRESS);
    return filledMb;
  } catch {
    return null;
  }
}

/**
 * Runs beside the child's own code, in a thread, so it needs neither the
 * caller nor a child that still listens. It ends the child when its time is up
 * or when caller and child together use too much memory. A child that fills
 * memory also ends when that can't be read, so when the caller is gone too. The
 * child's own code starts after the first check.
 */
const GUARD = `
  const { readFileSync, writeSync } = require("node:fs");
  const { parentPort, workerData } = require("node:worker_threads");
  const caller = process.ppid;
  const usedMb = (pid) => {
    try {
      const status = readFileSync("/proc/" + pid + "/status", "utf8");
      return Number(/^VmRSS:\\s+(\\d+)/m.exec(status)[1]) / 1024;
    } catch {
      return NaN; // the process is gone, or this isn't Linux
    }
  };
  const end = (why) => {
    try {
      writeSync(1, why + "=1\\n");
    } finally {
      process.kill(process.pid, "SIGKILL"); // also when nobody reads any more
    }
  };
  const check = () => {
    const togetherMb = usedMb(process.pid) + usedMb(caller);
    if (Date.now() > workerData.until) end("guardTime");
    if (togetherMb > workerData.mostMb) end("guardMemory");
    if (workerData.fills && Number.isNaN(togetherMb)) end("guardUnread");
  };
  check();
  setInterval(check, 10);
  parentPort.postMessage("checked");
`;

/** The child: first the guard, then this same file, which has the library. */
const START_CHILD = `
  import { Worker } from "node:worker_threads";
  const [, file, what, code, until, mostMb, progress] = process.argv;
  const workerData = {
    until: Number(until),
    mostMb: Number(mostMb),
    fills: what === "memory",
  };
  const guard = new Worker(code, { eval: true, execArgv: [], workerData });
  await new Promise((resolve) => guard.once("message", resolve));
  guard.unref();
  const { childMain } = await import(file);
  await childMain(what, file, progress);
`;

/** Not a Convex function: only the child process calls it. */
export async function childMain(
  what: ChildMode,
  file: string,
  progress: string,
) {
  const tell = (name: string, value: number) =>
    writeSync(1, `${name}=${value}\n`);

  if (what === "ordinary") {
    let foundByName = 1;
    try {
      createRequire(file).resolve("pdf-lib");
    } catch {
      foundByName = 0;
    }
    const pdf = await PDFDocument.load(readFileSync(0));
    tell("pages", pdf.getPageCount());
    tell("foundByName", foundByName);
  } else if (what === "loop") {
    tell("looping", 1);
    while (true) {
      // Busy on purpose: only the caller or the guard can end this.
    }
  } else {
    const filled: Buffer[] = [];
    while (filled.length * STEP_MB < MOST_MB) {
      filled.push(Buffer.alloc(STEP_MB * MB, 1));
      const filledMb = filled.length * STEP_MB;
      writeFileSync(progress, String(filledMb));
      tell("filledMb", filledMb);
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    tell("finished", 1);
  }
}

/** The numbers in what the child said. Nothing else it prints is passed on. */
function numbersIn(text: string) {
  const known =
    /^(pages|foundByName|looping|filledMb|finished|guardTime|guardMemory|guardUnread)=(\d+)$/gm;
  return Object.fromEntries(
    [...text.matchAll(known)].map(([, name, value]) => [name, Number(value)]),
  );
}

async function runChild(what: ChildMode, input: Uint8Array) {
  const file = new URL(import.meta.url);
  file.search = "";
  const startedAt = Date.now();
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      START_CHILD,
      file.href,
      what,
      GUARD,
      String(startedAt + HARD_STOP_MS),
      String(MOST_TOGETHER_MB),
      PROGRESS,
    ],
    // An empty environment: Node needs nothing from it to start.
    { env: {} as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "pipe"] },
  );
  let said = "";
  let trouble = "";
  let stoppedByCaller = false;
  child.stdout.on("data", (data: Buffer) => {
    said += data.toString();
    // Also in the log, in case this process dies before it can answer.
    const { filledMb } = numbersIn(said);
    if (filledMb) console.log(`filledMb=${filledMb}`);
  });
  child.stderr.on("data", (data: Buffer) => {
    trouble = (trouble + data.toString()).slice(-5000);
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
      child.on("error", (error) => resolve(couldNotStart(error)));
      child.on("close", (exitCode, signal) => resolve({ exitCode, signal }));
      giveUp = setTimeout(
        () => resolve({ stillThere: true }),
        HARD_STOP_MS + 3000,
      );
    });
    return {
      ...ended,
      ...numbersIn(said),
      stoppedByCaller,
      childMs: Date.now() - startedAt,
      errorKinds: [...new Set(trouble.match(ERROR_KIND))],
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

function couldNotStart(error: unknown) {
  const code = String((error as NodeJS.ErrnoException).code);
  return { couldNotStart: START_ERRORS.includes(code) ? code : "other" };
}

export const run = internalAction({
  args: { mode },
  returns: v.string(),
  handler: async (_ctx, args): Promise<string> => {
    // A preview has no email key (docs/previews.md); production does.
    if (process.env.RESEND_API_KEY) throw new Error("only on a preview");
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
      filledMbByLastCall: takeProgress(),
    };
    if (args.mode === "info") return JSON.stringify(about);
    if (args.mode === "memory" && about.machineMb > SMALL_MACHINE_MB) {
      return JSON.stringify({ ...about, skipped: "too much memory here" });
    }
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const child = await runChild(args.mode, await pdf.save()).catch(
      couldNotStart, // some refusals are thrown by `spawn` itself
    );
    takeProgress(); // the caller is still here, so nobody needs it
    return JSON.stringify({
      ...about,
      ...child,
      callMs: Date.now() - startedAt,
    });
  },
});

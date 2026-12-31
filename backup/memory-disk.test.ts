import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { withMemoryDisk } from "./memory-disk.mts";

// The disk is made with macOS's own commands. A test for the other system isn't
// there at all, because fail-first counts a skipped one as not passing.
const nowhere = () => {};
const onMac = process.platform === "darwin" ? test : nowhere;
const elsewhere = process.platform === "darwin" ? nowhere : test;

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "backup-test-")));
});
afterEach(() => rmSync(dir, { recursive: true }));

elsewhere("says that it needs a Mac", async () => {
  await expect(withMemoryDisk(dir, async () => {})).rejects.toThrow("Mac");
});

onMac("the disk is private, and gone after the work", async () => {
  let used = "";
  const result = await withMemoryDisk(dir, async (folder) => {
    used = folder;
    expect(lstatSync(folder).dev).not.toBe(lstatSync(dir).dev);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(readdirSync(folder)).toContain(".metadata_never_index");
    writeFileSync(path.join(folder, "plain"), "made up");
    return "done";
  });
  expect(result).toBe("done");
  expect(existsSync(used)).toBe(false);
  expect(readdirSync(dir)).toEqual([]);
});

onMac("the disk is gone after a failure too", async () => {
  const work = withMemoryDisk(dir, async (folder) => {
    writeFileSync(path.join(folder, "plain"), "made up");
    throw new Error("broke off");
  });
  await expect(work).rejects.toThrow("broke off");
  expect(readdirSync(dir)).toEqual([]);
});

onMac("a disk of another run makes this one stop, and stays", async () => {
  await withMemoryDisk(dir, async (folder) => {
    const plain = path.join(folder, "plain");
    writeFileSync(plain, "made up");
    const second = withMemoryDisk(dir, async () => {});
    await expect(second).rejects.toThrow("Another run is busy");
    expect(existsSync(plain)).toBe(true);
  });
});

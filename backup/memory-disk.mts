/**
 * A disk in the computer's memory, for the moment in which Convex's command
 * writes the export as a plain file. It is gone when the work is done.
 */
import {
  chmod,
  lstat,
  mkdtemp,
  readdir,
  rmdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { run } from "./run.mts";
import { attempt, Stop } from "./stop.mts";

const NAME = "tsws-backup-";
const SECTORS = 2 * 1024 * 1024; // 1 GB. It takes memory only as it fills.
/** Away from the terminal, so that Ctrl+C can't stop it halfway. */
const apart = { detached: true };

export async function withMemoryDisk<T>(
  parent: string,
  work: (folder: string) => Promise<T>,
): Promise<T> {
  if (process.platform !== "darwin") {
    throw new Stop(2, "This only works on a Mac.");
  }
  const { dev: parentDisk } = await lstat(parent);
  for (const name of await readdir(parent)) {
    if (!name.startsWith(NAME)) continue;
    const { dev } = await lstat(path.join(parent, name));
    if (dev !== parentDisk) {
      throw new Stop(
        2,
        "Another run is busy, or one broke off and left its memory disk. If none is busy, restart the computer: that removes it.",
      );
    }
  }

  const folder = await mkdtemp(path.join(parent, NAME));
  let device = "";
  let mounted: number | undefined;
  try {
    await attempt(2, "The memory disk can't be made.", async () => {
      const attach = ["attach", "-nomount", `ram://${SECTORS}`];
      device = (await run("/usr/bin/hdiutil", attach, apart)).trim();
      if (!/^\/dev\/disk\d+$/.test(device)) throw new Error("no device");
      const raw = device.replace("disk", "rdisk");
      await run("/sbin/newfs_hfs", ["-v", "tsws-backup", raw], apart);
      const options = "nobrowse,nosuid,nodev,noexec";
      const mount = ["-t", "hfs", "-o", options, device, folder];
      await run("/sbin/mount", mount, apart);
      mounted = (await lstat(folder)).dev;
      if (mounted === parentDisk) throw new Error("not mounted");
      await chmod(folder, 0o700);
      await writeFile(path.join(folder, ".metadata_never_index"), "");
    });
    return await work(folder);
  } finally {
    await attempt(
      2,
      "The memory disk couldn't be removed. Restart the computer: that removes it.",
      async () => {
        // Only the disk made above, never one that somebody put in its place.
        if (mounted !== undefined && (await lstat(folder)).dev === mounted) {
          await run("/sbin/umount", [folder], apart);
        }
        if (device) await run("/usr/bin/hdiutil", ["detach", device], apart);
        await rmdir(folder);
      },
    );
  }
}

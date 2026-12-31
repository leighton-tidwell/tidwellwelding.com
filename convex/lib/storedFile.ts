import type { QueryCtx } from "../_generated/server";

/** What a row says about its file. Without a size or a SHA-256, no file can be
 * the one it means. */
export type FileFacts = { key: string; bytes?: number; sha256?: string };

/** Whether two texts are the same SHA-256. Ours has to be 64 hex characters.
 * Storage's may be that or the base64 of the 32 bytes, and nothing else. */
export function sameSha256(stored: string, ours: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(ours)) return false;
  const hex = ours.toLowerCase();
  const pairs = hex.match(/../g) ?? [];
  const bytes = pairs.map((pair) => Number.parseInt(pair, 16));
  const base64 = btoa(String.fromCharCode(...bytes));
  return stored.toLowerCase() === hex || stored === base64;
}

/** Compares a row's file with what storage has on record for it: its size, and
 * the SHA-256 from when it arrived. It doesn't read the file itself. */
export async function storedState(
  ctx: Pick<QueryCtx, "db">,
  { key, bytes, sha256 }: FileFacts,
): Promise<"fine" | "missing" | "changed"> {
  const storageId = ctx.db.system.normalizeId("_storage", key);
  // Another spelling of the ID finds the file too, but opening the document
  // refuses it, and the cleanup in uploads.ts wouldn't know the file is in use.
  const stored =
    storageId === key ? await ctx.db.system.get("_storage", storageId) : null;
  if (!stored) return "missing";
  const same =
    sha256 !== undefined &&
    stored.size === bytes &&
    sameSha256(stored.sha256, sha256);
  return same ? "fine" : "changed";
}

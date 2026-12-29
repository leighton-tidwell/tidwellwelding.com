import { createHash } from "node:crypto";
import type { R2Bucket } from "@cloudflare/workers-types";
import { getCloudflareContext } from "@opennextjs/cloudflare";

declare global {
  interface CloudflareEnv {
    /** Videos, PDFs, captions and covers (wrangler.jsonc). Private: only these
     * routes open it, so no address in it is ever made or given out. */
    RESOURCES: R2Bucket;
  }
}

export const bucket = () => getCloudflareContext().env.RESOURCES;

/** Which sign-in an address is for, without giving it away. Each tab has its
 * own. */
export const tabOf = (token: string) =>
  createHash("sha256").update(token).digest("hex").slice(0, 16);

/** Holds a sign-in for the addresses of files, since a video player can't send
 * a header. Only reading takes it. One each, so that signing out in one tab
 * doesn't stop a video in another. */
export const cookieName = (tab: string) => `tsws_files_${tab}`;

/** The sign-in, or the ticket for `read`, that a request brings in its header,
 * which no other site can make a browser send. */
export const tokenOf = (request: Request) =>
  /^Bearer ([\da-f]{64})$/.exec(
    request.headers.get("Authorization") ?? "",
  )?.[1];

/** The same for a wrong sign-in or ticket, a hidden file and one that is not
 * there. */
export const notFound = () =>
  new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });

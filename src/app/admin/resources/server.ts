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

/** Holds the sign-in for the addresses of files, since a video player can't
 * send a header. Only reading takes it. */
export const FILES_COOKIE = "tsws_files";
export const FILES_PATH = "/admin/resources";

/** The sign-in a request brings in its header, which no other site can make a
 * browser send. */
export const tokenOf = (request: Request) =>
  /^Bearer ([\da-f]{64})$/.exec(
    request.headers.get("Authorization") ?? "",
  )?.[1];

/** The same for a wrong sign-in, a hidden file and one that is not there. */
export const notFound = () =>
  new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });

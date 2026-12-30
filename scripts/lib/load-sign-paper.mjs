// Sends one paper to the site it is handed. scripts/load-sign-paper.mjs is what
// a person starts; docs/onboarding-load-paper.md says how.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";

/** The same as in convex/lib/signPapers.ts. */
export const LIVE_URL = "https://resilient-mockingbird-325.convex.cloud";
export const MAX_PAPER_BYTES = 4_194_304;

const LOCAL_URL = /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/;

/** The name in front of the `|` in a site's own keys. The local one is
 * `INSTANCE_NAME` in compose.yaml. */
function keyName(site) {
  if (site === LIVE_URL) return "prod:resilient-mockingbird-325";
  if (LOCAL_URL.test(site)) return "tsws-local";
}

/** Whether this is a site we know, and a key made for exactly that site. */
export function isKeyFor(site, key) {
  const [name, secret, ...rest] = key.split("|");
  return (
    name === keyName(site) && rest.length === 0 && /^[!-~]+$/.test(secret ?? "")
  );
}

/**
 * One of the two jobs with papers, on the site it is handed. Each call is sent
 * once. It gives the job's answer, or nothing for every error: an error's own
 * words can hold what was sent.
 */
export function jobAt(site, key, name) {
  if (!isKeyFor(site, key)) throw new Error("Unknown site, or not its key.");
  const convex = new ConvexHttpClient(site, {
    logger: false,
    fetch: (url, init) => fetch(url, { ...init, redirect: "error" }),
  });
  convex.setAdminAuth(key);
  return async (args) => {
    try {
      return await convex.mutation(makeFunctionReference(name), args);
    } catch {
      return undefined;
    }
  };
}

/** The file, or zero bytes when it isn't exactly the one asked for. */
async function readPaper(path, sha256) {
  let handle;
  try {
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
    handle = await open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_PAPER_BYTES) {
      return new ArrayBuffer(0);
    }
    const file = new Uint8Array(info.size);
    let at = 0;
    while (at < file.length) {
      const { bytesRead } = await handle.read(file, at, file.length - at);
      if (bytesRead === 0) break;
      at += bytesRead;
    }
    const found = createHash("sha256").update(file).digest("hex");
    return found === sha256 ? file.buffer : new ArrayBuffer(0);
  } catch {
    return new ArrayBuffer(0);
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * Makes one call to `paperLoading.loadPaper`. The wrong file isn't sent: the
 * call then has zero bytes, so that the site still keeps a record of the try.
 * @param {{ site: string, key: string, path: string, sha256: string,
 *   typedName: string, storeLostFileAgain: boolean }} paper
 * @returns {Promise<"accepted" | "refused" | "unclear">} "unclear" for every
 * error, because the paper can be loaded when only the answer was lost.
 */
export async function loadSignPaper({
  site,
  key,
  path,
  sha256,
  typedName,
  storeLostFileAgain,
}) {
  const send = jobAt(site, key, "paperLoading:loadPaper");
  const file = await readPaper(path, sha256);
  const answer = await send({ file, sha256, typedName, storeLostFileAgain });
  return answer === "accepted" || answer === "refused" ? answer : "unclear";
}

import { SITE_URL } from "../../src/lib/business";
import { LIVE_URL } from "./signPapers";

/**
 * The site that has this backend's files, without a slash at the end, or null.
 * The live backend always asks the live site, and no other backend ever does:
 * it asks the one in its own `ADMIN_SITE_URL`, or none. That has to be https, or
 * http on localhost, and nothing but an address: no user name, path or query, and
 * a port only on localhost.
 */
export function siteWithFiles(): string | null {
  if (process.env.CONVEX_CLOUD_URL === LIVE_URL) return SITE_URL;
  const own = process.env.ADMIN_SITE_URL;
  if (!own || !URL.canParse(own)) return null;
  const { href, origin, protocol, hostname, port } = new URL(own);
  const isLocalhost = hostname === "localhost";
  const isPlain = href === `${origin}/`;
  const isSafe = protocol === "https:" || (protocol === "http:" && isLocalhost);
  if (!isPlain || !isSafe || (port && !isLocalhost)) return null;
  const live = new URL(SITE_URL).hostname;
  const isLive = `.${hostname.replace(/\.+$/, "")}`.endsWith(`.${live}`);
  return isLive ? null : origin;
}

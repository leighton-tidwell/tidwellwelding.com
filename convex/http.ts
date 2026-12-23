import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";

/**
 * Files of resources: `/resources/<id>/<file|captions|cover>?pass=…`. Convex's
 * own storage addresses open for anyone who has one, for ever, so they never
 * leave the server. This checks on every request that whoever holds the pass is
 * still signed in and may see the resource, then passes the file along.
 */
const http = httpRouter();

const PARTS = ["file", "captions", "cover"] as const;

/** The same for a wrong pass, a hidden file and one that is not there. */
const notFound = () =>
  new Response("Not found", {
    status: 404,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });

http.route({
  pathPrefix: "/resources/",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const { pathname, searchParams } = new URL(request.url);
    const [, , id = "", last] = pathname.split("/");
    const part = PARTS.find((name) => name === last);
    const pass = searchParams.get("pass");
    if (!part || !pass) return notFound();
    const found = await ctx.runQuery(internal.resources.fileFor, {
      pass,
      id,
      part,
    });
    if (!found?.url) return notFound();

    // A phone asks for a video in pieces.
    const range = request.headers.get("Range");
    const file = await fetch(found.url, {
      headers: range ? { Range: range } : {},
    });
    if (!file.ok && file.status !== 416) return notFound();

    const headers = new Headers({
      "Content-Type": found.type,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(found.name)}`,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      // The admin is on another address, and captions load only with this. The
      // pass is what guards the file, not where the request comes from.
      "Access-Control-Allow-Origin": "*",
    });
    for (const name of ["Accept-Ranges", "Content-Length", "Content-Range"]) {
      const value = file.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(file.body, { status: file.status, headers });
  }),
});

export default http;

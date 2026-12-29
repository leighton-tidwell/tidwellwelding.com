import { HTML } from "./html";

/**
 * The page for a person's own W-9. It is a document of its own and not a Next
 * page, so it loads only its own script and stylesheet.
 */
export function GET(request: Request) {
  // The host the browser asked for. A policy needs it to name one file.
  const own = `${request.headers.get("Host") ?? new URL(request.url).host}/admin/w9`;
  return new Response(HTML, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // no-transform: the page arrives as it is written here.
      "Cache-Control": "no-store, no-transform",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Content-Security-Policy": [
        "default-src 'none'",
        `script-src ${own}.js`,
        `style-src ${own}.css`,
        `connect-src ${own}/`,
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
        "require-trusted-types-for 'script'",
      ].join("; "),
    },
  });
}

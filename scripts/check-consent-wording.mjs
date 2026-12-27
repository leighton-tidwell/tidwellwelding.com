#!/usr/bin/env node
// Stops a production deploy unless the consent wording is exactly the reviewed
// one. It asks the module itself, bundled the way Convex bundles it, and doesn't
// search the source. It takes no settings and prints fixed text only.
//
// A new wording changes REVIEWED in the same PR. The SHA-256 is that of the
// wording alone: printf %s '<wording>' | shasum -a 256
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const REVIEWED = {
  version: "1",
  sha256: "e762af3a17164efe8ae7e0a872a5e837e09ec6fbc106c230f1938ed8936cf969",
};

// Failed until proven otherwise, also if the module ends this process itself.
let passed = false;
process.on("exit", () => {
  if (passed) {
    console.log("The consent wording is the reviewed one.");
  } else {
    console.error(
      "::error::Stopped before the deploy: the consent wording is not the reviewed one, or could not be read. See scripts/check-consent-wording.mjs.",
    );
    process.exitCode = 1;
  }
});

const isReviewed = ({ version, wording, sha256 }) =>
  version === REVIEWED.version &&
  sha256 === REVIEWED.sha256 &&
  createHash("sha256").update(wording).digest("hex") === REVIEWED.sha256;

try {
  const { resolve } = createRequire(import.meta.url);
  const { build } = createRequire(resolve("convex/package.json"))("esbuild");
  const { outputFiles } = await build({
    // The same import as in convex/signing.ts, so it finds the same file.
    stdin: {
      contents: 'export * from "./lib/consent";',
      resolveDir: fileURLToPath(new URL("../convex", import.meta.url)),
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    conditions: ["convex", "module"],
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  const code = Buffer.from(outputFiles[0].contents).toString("base64");
  const consent = await import(`data:text/javascript;base64,${code}`);
  const shown = await consent.currentWording();
  // It refuses a draft, and then gives no wording to check.
  const signed = await consent.checkedWording().catch(() => shown);
  passed = isReviewed(shown) && isReviewed(signed);
} catch {
  // The exit handler says that it failed, without details.
}
process.exit();

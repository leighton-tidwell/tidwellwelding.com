import { defineConfig, devices } from "@playwright/test";
import { assertLocalBackend } from "./tests/e2e/convex-run";

// Local: run through `make e2e`, which starts the Docker stack and exports
// NEXT_PUBLIC_CONVEX_URL and WEB_PORT for the dev server below. No Turnstile
// keys locally, so the captcha passes in dev mode.
// Remote: E2E_BASE_URL points the read-only specs at a deployed site
// (`make smoke`) and no server is started. The other specs run locally only.
const PORT = process.env.WEB_PORT ?? "3311";
const remote = process.env.E2E_BASE_URL || undefined;
if (!remote) assertLocalBackend();

export default defineConfig({
  testDir: "./tests/e2e",
  // A flaky test is a bug to fix, not to retry past.
  retries: 0,
  use: {
    baseURL: remote ?? `http://localhost:${PORT}`,
  },
  projects: remote
    ? [
        {
          name: "read-only",
          testMatch: /\/(smoke|seo)\.spec\.ts$/,
          use: { ...devices["Desktop Chrome"] },
        },
      ]
    : [
        // Provisions a disposable admin account (and exercises the real one-time
        // setup link) before the admin specs run.
        {
          name: "admin-setup",
          testMatch: /admin\.setup\.ts/,
          use: { ...devices["Desktop Chrome"] },
        },
        {
          name: "chromium",
          use: { ...devices["Desktop Chrome"] },
          dependencies: ["admin-setup"],
        },
        // Safari's engine, for the one page where a video has to play to its end.
        {
          name: "webkit",
          testMatch: /\/required-video\.spec\.ts$/,
          use: { ...devices["Desktop Safari"] },
          dependencies: ["admin-setup"],
        },
      ],
  webServer: remote
    ? undefined
    : {
        command: `pnpm exec next dev --port ${PORT}`,
        url: `http://localhost:${PORT}`,
        // Always a new one, on the backend that was just checked.
        reuseExistingServer: false,
        timeout: 120_000,
      },
});

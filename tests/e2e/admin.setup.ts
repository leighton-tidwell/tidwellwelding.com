import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test as setup } from "@playwright/test";
import { ADMIN_URL } from "./admin-url";
import { convexLocal, convexRun, isLocalBackend } from "./convex-run";
import { openSetPassword } from "./set-password";

/**
 * Provisions a disposable admin account on the local Convex backend and walks
 * the real one-time setup link, so the rest of the suite has credentials and
 * the burn-on-use rule is exercised against the live backend rather than a mock.
 *
 * The owner's own account (eric@tidwellwelding.com) is never touched.
 */
const TEST_EMAIL = `e2e-admin-${Date.now()}@tidwellwelding.test`;
// A deployed preview passes its own per-run password: these accounts outlive
// the run there, and this file is public.
const TEST_PASSWORD =
  process.env.E2E_ADMIN_PASSWORD ?? "e2e-password-not-a-secret";

setup(
  "provision an admin account through the real setup link",
  async ({ page }) => {
    const userId = convexRun("auth:createAdminUser", { email: TEST_EMAIL });
    const token = convexRun("auth:issueSetupToken", { userId });

    // Use the link exactly as the owner would.
    await openSetPassword(page, token, { timeout: 60_000 });
    await page.getByLabel("New password").fill(TEST_PASSWORD);
    await page.getByLabel("Confirm password").fill(TEST_PASSWORD);
    await page.getByRole("button", { name: "Save password" }).click();
    await expect(
      page.getByRole("heading", { name: "You are set" }),
    ).toBeVisible({
      timeout: 30_000,
    });

    // Prove the account works before the suite depends on it.
    await page.goto(ADMIN_URL, { timeout: 60_000 });
    await page.getByLabel("Email").fill(TEST_EMAIL);
    await page.getByLabel("Password").fill(TEST_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({
      timeout: 30_000,
    });

    // A second account whose link is left unburned, so tests that need to
    // reach the form itself have a genuinely valid token. The page now checks
    // the token server-side, so an invented one never renders a form.
    const spareUserId = convexRun("auth:createAdminUser", {
      email: `e2e-spare-${Date.now()}@tidwellwelding.test`,
    });
    const liveSetupToken = convexRun("auth:issueSetupToken", {
      userId: spareUserId,
    });

    writeFileSync(
      path.join(__dirname, ".admin-credentials.json"),
      JSON.stringify(
        {
          email: TEST_EMAIL,
          password: TEST_PASSWORD,
          usedSetupToken: token,
          liveSetupToken,
        },
        null,
        2,
      ),
    );
  },
);

// The local backend has no ADMIN_OWNER_ID. It gets one once and keeps it: what an
// earlier run saved belongs to that account.
setup("a local backend has a designated owner", () => {
  setup.skip(!isLocalBackend(), "Only a local backend's settings are changed.");
  const ownerId = convexLocal("env", "get", "ADMIN_OWNER_ID");
  // Only an empty answer means that there is none.
  if (ownerId === undefined) throw new Error("convex env get failed");
  if (ownerId) return;
  const userId = convexRun("auth:createAdminUser", {
    email: `e2e-owner-${Date.now()}@tidwellwelding.test`,
  });
  const token = convexRun("auth:issueSetupToken", { userId });
  convexRun("auth:setPassword", { token, password: TEST_PASSWORD });
  expect(
    convexLocal("env", "set", "ADMIN_OWNER_ID", String(userId)),
  ).toBeDefined();
});

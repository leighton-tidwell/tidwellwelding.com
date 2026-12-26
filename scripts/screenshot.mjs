#!/usr/bin/env node
// Proof for a PR: screenshot one page of the local stack.
//   make screenshot URL=/quote            desktop
//   make screenshot URL=/quote VIEWPORT=phone
//   make screenshot URL=/admin ADMIN=1    signed in as the seeded owner
//   make screenshot URL=/admin ADMIN=1 SCHEME=dark CLICK="Customers|/Ferris Fabrication/"
//   make screenshot URL=/admin ADMIN=1 AS=hr   signed in as a seeded staff role
//     SCHEME picks the color scheme. CLICK clicks each step in order: a link or
//     button with that accessible name, else that exact text. /.../ matches a
//     link's or button's name as a regex. A console view also has its own URL.
// Starts `next dev` if nothing is serving WEB_PORT, and stops it afterwards.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium, devices } from "@playwright/test";
import { OWNER, STAFF } from "../local/owner.mjs";

const base = `http://localhost:${process.env.WEB_PORT}`;
const route = process.env.URL || "/";
const phone = process.env.VIEWPORT === "phone";
// Matches STORAGE_KEY in src/app/admin/use-admin-session.ts.
const SESSION_KEY = "tsws_admin_session";
// AS names a seeded account by the part of its email before the @ (local/
// owner.mjs): a role such as hr, or helper. Every account shares the owner's
// local password, and each keeps its own replayed session.
const as = process.env.AS === "owner" ? "" : process.env.AS || "";
const staff = STAFF.find((p) => p.email.split("@")[0] === as);
if (as && !staff) {
  console.error(`AS=${as}: no seeded account by that name`);
  process.exit(1);
}
const account = {
  email: staff?.email ?? OWNER.email,
  password: OWNER.password,
};
const SESSION_FILE = `.screenshots/.admin-session${as ? `-${as}` : ""}`;
const dark = process.env.SCHEME === "dark";
const clicks = (process.env.CLICK || "").split("|").filter(Boolean);
const target = (page, step) =>
  step.startsWith("/") && step.endsWith("/")
    ? page
        .getByRole("link", { name: new RegExp(step.slice(1, -1)) })
        .or(page.getByRole("button", { name: new RegExp(step.slice(1, -1)) }))
    : page
        .getByRole("link", { name: step, exact: true })
        .or(page.getByRole("button", { name: step, exact: true }))
        .or(page.getByText(step, { exact: true }));

const serving = () =>
  fetch(base).then(
    () => true,
    () => false,
  );

let server;
if (!(await serving())) {
  server = spawn(
    "pnpm",
    ["exec", "next", "dev", "--port", process.env.WEB_PORT],
    {
      stdio: "ignore",
      detached: true,
    },
  );
  const deadline = Date.now() + 120_000;
  while (!(await serving())) {
    if (Date.now() > deadline)
      throw new Error(`next dev never answered on ${base}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    ...(phone ? devices["iPhone 13"] : devices["Desktop Chrome"]),
    colorScheme: dark ? "dark" : "light",
  });
  if (process.env.ADMIN) {
    // Login is rate limited per email, so a batch of shots replays one session
    // token instead of signing in for every picture.
    // The shell's sign-out button, or on a phone the account button, shows for
    // every role; a landing heading would not, since each role opens on its own
    // section.
    const shell = () =>
      page
        .getByRole("button", { name: phone ? "Account" : "Sign out" })
        .first();
    const signedIn = () =>
      shell()
        .waitFor({ timeout: 15_000 })
        .then(
          () => true,
          () => false,
        );
    await page.goto(`${base}/admin`);
    let reused = false;
    if (existsSync(SESSION_FILE)) {
      const token = readFileSync(SESSION_FILE, "utf8");
      await page.evaluate(
        ([key, value]) => window.sessionStorage.setItem(key, value),
        [SESSION_KEY, token],
      );
      await page.reload();
      reused = await signedIn();
    }
    if (!reused) {
      await page.evaluate(
        (key) => window.sessionStorage.removeItem(key),
        SESSION_KEY,
      );
      await page.reload();
      await page.getByLabel("Email").fill(account.email);
      await page.getByLabel("Password").fill(account.password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await shell().waitFor();
      mkdirSync(".screenshots", { recursive: true });
      writeFileSync(
        SESSION_FILE,
        await page.evaluate(
          (key) => window.sessionStorage.getItem(key) ?? "",
          SESSION_KEY,
        ),
      );
    }
  }
  await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  for (const step of clicks) {
    // On a phone the sidebar has a hidden copy of what is in the account menu.
    await target(page, step).filter({ visible: true }).first().click();
    // Convex data arrives over a websocket, which networkidle can't see; the
    // admin screens say "Loading…" until it lands.
    await page.getByText("Loading…").first().waitFor({ state: "hidden" });
    // Let the shell's screen-enter transition finish before the capture.
    await page.waitForTimeout(300);
  }
  mkdirSync(".screenshots", { recursive: true });
  const slug =
    [route, ...clicks]
      .join("-")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "") || "home";
  const who = process.env.ADMIN
    ? as
      ? `-as-${as}`
      : ""
    : route.startsWith("/admin")
      ? "-signed-out"
      : "";
  const file = `.screenshots/${slug}${who}-${phone ? "phone" : "desktop"}${dark ? "-dark" : ""}.png`;
  await page.screenshot({ path: file, fullPage: true });
  console.log(file);
} finally {
  await browser.close();
  if (server) process.kill(-server.pid);
}

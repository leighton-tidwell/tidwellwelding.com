#!/usr/bin/env node
// Proof for a PR: screenshot one page of the local stack.
//   make screenshot URL=/quote            desktop
//   make screenshot URL=/quote VIEWPORT=phone
//   make screenshot URL=/admin ADMIN=1    signed in as the seeded owner
//   make screenshot URL=/admin ADMIN=1 AS=employee
//                                         signed in as a seeded role account
//                                         (local/owner.mjs), same password
//   make screenshot URL=/admin ADMIN=1 CLICK="Customers|Dale Bishop"
//                                         then click each text, in order, for
//                                         screens with no URL of their own
// Starts `next dev` if nothing is serving WEB_PORT, and stops it afterwards.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium, devices } from "@playwright/test";
import { OWNER, STAFF } from "../local/owner.mjs";

const base = `http://localhost:${process.env.WEB_PORT}`;
const route = process.env.URL || "/";
const phone = process.env.VIEWPORT === "phone";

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
  const page = await browser.newPage(
    phone ? devices["iPhone 13"] : devices["Desktop Chrome"],
  );
  const as = process.env.AS || "owner";
  const email =
    as === "owner"
      ? OWNER.email
      : STAFF.find((p) => p.email.split("@")[0] === as)?.email;
  if (!email) throw new Error(`AS=${as}: no seeded account by that name`);
  if (process.env.ADMIN) {
    await page.goto(`${base}/admin`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    // Wherever this account lands, the console shows its section nav.
    await page.getByRole("navigation", { name: "Sections" }).waitFor();
  }
  await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  const clicks = (process.env.CLICK || "").split("|").filter(Boolean);
  for (const text of clicks) {
    await page.getByText(text, { exact: true }).first().click();
    // Convex data arrives over a websocket, which networkidle can't see; the
    // admin screens say "Loading…" until it lands.
    await page.getByText("Loading…").first().waitFor({ state: "hidden" });
  }
  mkdirSync(".screenshots", { recursive: true });
  const slug =
    [route, ...(process.env.AS ? [as] : []), ...clicks]
      .join("-")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "") || "home";
  const file = `.screenshots/${slug}-${phone ? "phone" : "desktop"}.png`;
  await page.screenshot({ path: file, fullPage: true });
  console.log(file);
} finally {
  await browser.close();
  if (server) process.kill(-server.pid);
}

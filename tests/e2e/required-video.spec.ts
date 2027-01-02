import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Doc, Id, TableNames } from "../../convex/_generated/dataModel";
import { ADMIN_URL } from "./admin-url";
import { convexLocal, convexRun, localRows } from "./convex-run";

/**
 * @live: somebody watches a required video to its end, in Chromium and WebKit.
 * Add the video through Resources and import the assignment for this viewer.
 * Import the file read too: the local backend can't reach the site to read it.
 */
test.describe.configure({ timeout: 120_000 });

/** H.264, the one kind that both browsers play. */
const VIDEO = readFileSync(path.join(__dirname, "six-seconds.mp4"));
const PASSWORD = "e2e-password-not-a-secret";

const md5 = (bytes: Buffer) => createHash("md5").update(bytes).digest();
/** What the bucket calls a file that came in one part. */
const ETAG = `${md5(md5(VIDEO)).toString("hex")}-1`;

function add<T extends TableNames>(
  table: T,
  row: Omit<Doc<T>, "_id" | "_creationTime">,
) {
  const file = test.info().outputPath(`${table}.jsonl`);
  writeFileSync(file, JSON.stringify(row));
  // Without --yes it fails while another spec's import is still running.
  const args = ["import", "--table", table, "--append", "--yes", file];
  if (convexLocal(...args) === undefined) {
    throw new Error(`convex import ${table} failed`);
  }
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto(ADMIN_URL, { timeout: 60_000 });
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Adds the video in Resources, and gives the version it made. */
async function addVideo(page: Page, name: string) {
  const { email, password } = JSON.parse(
    readFileSync(path.join(__dirname, ".admin-credentials.json"), "utf8"),
  );
  await signIn(page, email, password);
  await page.getByRole("link", { name: "Resources", exact: true }).click();
  await page.getByRole("button", { name: "Add resource" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByLabel("Topic").selectOption("Jobs and quotes");
  await page.getByLabel("Video file").setInputFiles({
    name: "six-seconds.mp4",
    mimeType: "video/mp4",
    buffer: VIDEO,
  });
  await page.getByText("Managers", { exact: true }).click();

  // The form waits for PATCH before saving. Seed this upload's key first
  // so the save won't queue a read and create a second row for it.
  await page.route("**/admin/resources/upload/*", async (route) => {
    const request = route.request();
    if (request.method() !== "PATCH") return route.continue();
    const id = new URL(request.url()).pathname.split("/").at(-1);
    const upload = localRows<Doc<"looseFiles">>("looseFiles").find(
      (row) => row._id === id,
    );
    if (!upload) throw new Error("the video has no upload");
    add("onboardingFiles", {
      ...{ key: upload.key, state: "ready", readAt: Date.now() },
      ...{ etag: ETAG, size: VIDEO.length, lengthMs: 6_000 },
    });
    await route.continue();
  });
  await page.getByRole("button", { name: "Add resource" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible({
    timeout: 20_000,
  });
  const version = localRows<Doc<"onboardingVersions">>(
    "onboardingVersions",
  ).find(({ title }) => title === name);
  if (!version) throw new Error("the video has no version");
  return version;
}

test(
  "somebody opens a required video, starts it and watches it to the end",
  {
    tag: "@live",
  },
  async ({ page, browser }, { project }) => {
    const now = Date.now();
    const name = `How to hang a gate, ${project.name} ${now}`;
    const email = `e2e-video-${project.name}-${now}@tidwellwelding.test`;
    const userId = convexRun("auth:createAdminUser", {
      ...{ email, role: "employee", name: "Jo Example" },
    }) as Id<"adminUsers">;
    const link = convexRun("auth:issueSetupToken", { userId });
    convexRun("auth:setPassword", { token: link, password: PASSWORD });

    const office = await browser.newPage();
    const version = await addVideo(office, name);
    await office.close();
    add("onboardingAssignments", {
      ...{ userId, taskId: version.taskId, versionId: version._id },
      ...{ kind: "video", order: 0, state: "open" },
      ...{ assignedBy: version.createdBy, assignedAt: now },
    });
    const given = () =>
      localRows<Doc<"onboardingAssignments">>("onboardingAssignments").find(
        (row) => row.userId === userId,
      );

    await signIn(page, email, PASSWORD);
    await page.getByRole("link", { name: /required task/ }).click();
    await page.getByRole("link", { name: `Start video: ${name}` }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    expect(given()?.startedAt).toBeUndefined();

    // On the picture, and under it.
    await page.getByRole("button", { name: "Start video" }).first().click();
    const watched = page.getByRole("progressbar", { name: "Watched" });
    await expect(watched).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Done. This one is finished.")).toBeVisible({
      timeout: 30_000,
    });
    expect(given()).toMatchObject({ state: "done", versionId: version._id });

    await page
      .getByRole("link", { name: "Back to your required tasks" })
      .click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Your required tasks" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: /^Start video/ })).toHaveCount(
      0,
    );
  },
);

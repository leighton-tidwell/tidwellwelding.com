import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import type { Doc, Id, TableNames } from "../../convex/_generated/dataModel";
import { convexLocal, convexRun, localRows } from "./convex-run";

/**
 * @live: "Files that need attention" with rows of the local stack. They are
 * imported, because the site itself can't make a copy that has stopped in a test.
 */
test.describe.configure({ timeout: 120_000 });

type Fields<T extends TableNames> = Omit<Doc<T>, "_id" | "_creationTime">;
type Job = Omit<Fields<"signCopyJobs">, "recordId">;

const MINUTE = 60_000;

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("a made-up row is missing");
  return value;
}

/** Adds these rows and gives them back in the same order, with their IDs. */
function add<T extends TableNames>(table: T, rows: Fields<T>[]): Id<T>[] {
  const known = new Set(localRows<Doc<T>>(table).map(({ _id }) => _id));
  const file = test.info().outputPath(`${table}.jsonl`);
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n"));
  if (convexLocal("import", "--table", table, "--append", file) === undefined) {
    throw new Error(`convex import ${table} failed`);
  }
  // Other specs add rows too, so they are told apart by what is in them.
  const added = localRows<Doc<T>>(table).filter(({ _id }) => !known.has(_id));
  return rows.map((row) => {
    const same = added.find((other) =>
      Object.entries(row).every(
        ([field, value]) =>
          value === undefined ||
          isDeepStrictEqual(other[field as keyof Doc<T>], value),
      ),
    );
    return must(same)._id;
  });
}

/** One signed document for each title, and its job. Gives a session of somebody
 * from HR, who may look at them. */
function signed(papers: { title: string; job: Job }[]): string {
  const now = Date.now();
  const sha256 = createHash("sha256").update(`${now}`).digest("hex");
  const account = (role: "hr" | "employee", name: string) =>
    convexRun("auth:createAdminUser", {
      email: `e2e-files-${role}-${now}@tidwellwelding.test`,
      ...{ name, role },
    }) as Id<"adminUsers">;
  const hr = account("hr", "Sam Example");
  const signer = account("employee", "Jo Example");
  // Only an account with a password can be signed in.
  const link = convexRun("auth:issueSetupToken", { userId: hr });
  convexRun("auth:setPassword", { token: link, password: randomUUID() });
  const token = randomUUID();
  const session = (userId: Id<"adminUsers">, secret: string) => ({
    tokenHash: createHash("sha256").update(secret).digest("hex"),
    userId,
    createdAt: now,
    expiresAt: now + 60 * MINUTE,
  });
  const sessionIds = add("adminSessions", [
    session(hr, token),
    session(signer, randomUUID()),
  ]);
  const taskIds = add("onboardingTasks", [
    {
      ...{ kind: "sign", title: `Files ${now}`, audience: "contractor" },
      ...{ active: false, createdBy: hr, updatedAt: now },
    },
  ]);
  const [sessionId, taskId] = [must(sessionIds[1]), must(taskIds[0])];
  const versionIds = add(
    "onboardingVersions",
    papers.map(({ title }, at) => ({
      ...{ taskId, number: at + 1, title, bucket: "signing" },
      file: { key: `made-up-${now}-${at}`, sha256, bytes: 1 },
      ...{ createdBy: hr, createdAt: now },
    })),
  );
  const assignmentIds = add(
    "onboardingAssignments",
    versionIds.map((versionId, order) => ({
      ...{ userId: signer, taskId, versionId, kind: "sign", order },
      ...{ assignedBy: hr, assignedAt: now, state: "done", finishedAt: now },
    })),
  );
  const recordIds = add(
    "signRecords",
    assignmentIds.map((assignmentId, at) => ({
      ...{ userId: signer, assignmentId, versionId: must(versionIds[at]) },
      ...{ signedAt: must(papers[at]).job.queuedAt, schemaVersion: 1, sha256 },
      accountEmail: "jo@tidwellwelding.test",
      ...{ typedName: "Jo Example", act: "received", statement: "Made up." },
      ...{ consentVersion: "made up", consentWording: "Made up." },
      ...{ releasedAt: now, passwordCheckedAt: now, sessionId },
      ...{ sessionStartedAt: now, passwordSetAt: now, passwordSetFrom: null },
      ...{ earlierPasswordOnRecord: false, linkSent: null },
      ...{ nameDiffers: false, nameChanged: false },
    })),
  );
  add(
    "signCopyJobs",
    recordIds.map((recordId, at) => ({ recordId, ...must(papers[at]).job })),
  );
  return token;
}

async function open(page: Page, token: string) {
  await page.addInitScript(
    (value) => window.sessionStorage.setItem("tsws_admin_session", value),
    token,
  );
  await page.goto("/admin?screen=papers", { timeout: 60_000 });
  await expect(
    page.getByRole("heading", { name: "Files that need attention" }),
  ).toBeVisible({ timeout: 30_000 });
}

test("a stopped copy is started again, on a phone and on a computer", {
  tag: "@live",
}, async ({ page }) => {
  const now = Date.now();
  const [gone, stopped, going] = [
    `Example paper with a much longer title than most others have ${now}`,
    `Stopped paper ${now}`,
    `Late paper ${now}`,
  ];
  const queuedAt = now - 61 * MINUTE;
  const failed = { queuedAt, startedAt: now, problem: "not made" } as const;
  const token = signed([
    {
      title: gone,
      job: { queuedAt, tries: 1, doneAt: queuedAt, wrongFileAt: now },
    },
    { title: stopped, job: { ...failed, tries: 28 } },
    { title: going, job: { ...failed, tries: 5 } },
  ]);
  await open(page, token);
  const row = (title: string) =>
    page.getByRole("listitem").filter({ hasText: title });
  const button = row(stopped).getByRole("button", { name: /^Try again/ });
  await expect(button).toBeVisible();
  await expect(row(gone)).toContainText("The site is keeping this file back.");
  await expect(row(going)).toContainText("The site tries again by itself.");
  await expect(row(gone).getByRole("button")).toHaveCount(0);
  await expect(row(going).getByRole("button")).toHaveCount(0);

  const words = row(stopped).getByText("The copy isn't ready");
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      // The menu fades from one color to the other; half way isn't a color of it.
      await page.waitForFunction(() => document.getAnimations().length === 0);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    const [at, text, all] = await Promise.all(
      [button, words, row(stopped)].map((it) => it.boundingBox()),
    );
    if (!at || !text || !all) throw new Error("not on the page");
    expect(at.height).toBeGreaterThanOrEqual(44);
    if (width < 640) {
      expect(at.y).toBeGreaterThanOrEqual(text.y + text.height);
      expect(at.width).toBeGreaterThan(all.width * 0.8);
    } else {
      expect(at.x).toBeGreaterThanOrEqual(text.x + text.width);
      // In the middle of its row; the browser rounds to whole pixels.
      const middle = (box: typeof at) => box.y + box.height / 2;
      expect(Math.abs(middle(at) - middle(all))).toBeLessThanOrEqual(1);
    }
  }

  await button.focus();
  await button.press("Enter");
  const pressed = row(stopped).getByText("The site is trying again.");
  await expect(pressed).toBeFocused();
  await expect(button).toHaveCount(0);
  // Another look at the page: the site is trying, so there is nothing to press.
  await page.reload();
  await expect(row(stopped)).toContainText("The site tries again by itself.");
  await expect(row(stopped).getByRole("button")).toHaveCount(0);
});

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// The server is made up here, and so is everything typed.
const NUMBER = "900-70-0001";
const PDF = "%PDF-1.4\n%%EOF";

async function openForm(page: Page) {
  await page.route("**/admin/w9/state", (route) =>
    route.fulfill({ json: { canSign: true, test: false } }),
  );
  await page.route("**/admin/w9/preview", (route) =>
    route.fulfill({
      contentType: "application/pdf",
      headers: { "W9-Proof": "made up" },
      body: PDF,
    }),
  );
  await page.goto("/admin/w9");
}

test.use({ viewport: { width: 390, height: 844 } });

test("a contractor fills in the W-9 on a phone and checks it", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await openForm(page);
  const group = (name: string | RegExp) => page.getByRole("group", { name });
  await group("Are you a U.S. person?").getByLabel("Yes").check();
  await page.getByLabel("Line 1. Name").fill("Bob Example");
  await group(/^Line 3a/)
    .getByLabel("LLC")
    .check();
  await group("How is the LLC taxed?").getByLabel("Partnership").check();
  await page.getByLabel("Line 5. Address").fill("1 Sample St");
  await page.getByLabel(/^Line 6/).fill("Sampletown, TX 00000");
  await group(/^Part I\./)
    .getByLabel("Employer identification number")
    .check();
  const number = page.getByLabel("Your tax number");
  await number.fill(NUMBER);
  await expect(number).toHaveCSS("-webkit-text-security", "disc");
  await page.getByLabel("Show the number").check();
  await expect(number).toHaveCSS("-webkit-text-security", "none");
  await group(/^Part II/)
    .getByLabel("No")
    .check();
  await group("May you sign for this business?").getByLabel("Yes").check();

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );

  // What went wrong is said where the person is looking.
  const ready = page.getByRole("button", { name: "Check my W-9" });
  await page.route("**/admin/w9/preview", (route) => route.abort(), {
    times: 1,
  });
  await ready.click();
  await expect(page.getByText("That didn't work.")).toBeInViewport();
  const name = page.getByLabel("Line 1. Name");
  await name.fill("");
  await ready.click();
  await expect(name).toBeInViewport();
  await expect(page.getByText("This one needs an answer.")).toBeInViewport();
  await name.fill("Bob Example");
  await group("May you sign for this business?").getByLabel("Yes").check();

  await ready.click();
  const heading = page.getByRole("heading", { name: "Check your W-9" });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect(page.getByText("Ends in 0001")).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  // This browser has no viewer for a PDF, as some phones.
  await expect(page.getByText("Delete it once you have read it")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Save my filled-in W-9" }).click();
  expect((await download).suggestedFilename()).toBe("W-9 to check.pdf");

  await page.getByRole("button", { name: "Change my answers" }).click();
  await expect(number).toHaveValue(NUMBER);

  const { origin } = new URL(page.url());
  expect(requests.filter((url) => !url.startsWith("blob:"))).toEqual(
    ["", ".css", ".js", "/state", "/preview", "/preview"].map(
      (end) => `${origin}/admin/w9${end}`,
    ),
  );
});

test("the W-9 page lets no other script in and talks to nobody else", async ({
  page,
}) => {
  await page.route("**/other.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "document.title = 'other script'",
    }),
  );
  const state = page.waitForRequest("**/admin/w9/state");
  await openForm(page);
  expect(await (await state).headerValue("Referer")).toBeNull();
  await expect(page.locator("form")).toBeVisible();

  // Text can't become a script, and neither can another file of this site.
  await expect(page.addScriptTag({ content: "1" })).rejects.toThrow();
  const reached = await page.evaluate(async () => {
    const policy = (
      window as unknown as {
        trustedTypes: {
          createPolicy: <T>(name: string, rules: T) => T;
        };
      }
    ).trustedTypes.createPolicy("test", {
      createScriptURL: (url: string) => url,
    });
    const other = document.createElement("script");
    other.src = policy.createScriptURL("/other.js");
    const over = new Promise((done) => {
      other.onload = other.onerror = done;
    });
    document.head.append(other);
    await over;
    const ask = (url: string) =>
      fetch(url).then(
        () => "answered",
        () => "refused",
      );
    return [document.title, await ask("/"), await ask("/admin/w9/state")];
  });
  expect(reached).toEqual(["Form W-9", "refused", "answered"]);
});

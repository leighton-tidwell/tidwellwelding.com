import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// The server is made up here, and so is everything typed.
const NUMBER = "900-70-0001";
const PDF = {
  contentType: "application/pdf",
  headers: { "W9-Proof": "made up", "W9-Attempt": "made up" },
  body: "%PDF-1.4\n%%EOF",
};

async function openForm(page: Page) {
  let signed: object | null = null;
  await page.route("**/admin/w9/state", (route) =>
    route.fulfill({
      json: {
        canSign: true,
        consent: { version: "1", text: "I agree to sign this here." },
        signed,
        attempt: null,
      },
    }),
  );
  await page.route("**/admin/w9/preview", (route) => route.fulfill(PDF));
  await page.route("**/admin/w9/sign", (route) => {
    signed = { signedAt: Date.UTC(2027, 0, 2, 18) };
    return route.fulfill(PDF);
  });
  await page.goto("/admin/w9");
}

/** Nothing sticks out, and both color schemes can be read. */
async function looksRight(page: Page) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  }
  const [inside, screen] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    innerWidth,
  ]);
  expect(inside).toBe(screen);
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test.describe(`${viewport.width} wide`, () => {
    test.use({ viewport });

    test("a contractor fills in the W-9, reads it, signs it and saves the copy", async ({
      page,
    }) => {
      const requests: string[] = [];
      page.on("request", (request) => requests.push(request.url()));
      await openForm(page);
      const group = (name: string | RegExp) =>
        page.getByRole("group", { name });
      const button = (name: string) => page.getByRole("button", { name });
      const save = async (name: string) => {
        const download = page.waitForEvent("download");
        await page.getByRole("link", { name }).click();
        return (await download).suggestedFilename();
      };

      await group("Are you a U.S. person?").getByLabel("Yes").check();
      await group("Who is this W-9 for?").getByLabel("My LLC").check();
      const name = page.getByLabel("Line 1. Your name");
      await name.fill("Bob Example");
      await page.getByLabel("Line 2. Your LLC's name").fill("Sample LLC");
      await page.getByLabel("Line 5. Address").fill("1 Sample St");
      await page.getByLabel(/^Line 6/).fill("Sampletown, TX 00000");
      await group(/^Part I\./)
        .getByLabel("Social Security number")
        .check();
      const number = page.getByLabel("Your tax number");
      await number.fill(NUMBER);
      await expect(number).toHaveCSS("-webkit-text-security", "disc");
      await page.getByRole("checkbox", { name: "Show the number" }).check();
      await expect(number).toHaveCSS("-webkit-text-security", "none");
      await group(/^Part II/)
        .getByLabel("Yes")
        .check();
      await looksRight(page);

      // What went wrong is said where the person is looking.
      await page.route("**/admin/w9/preview", (route) => route.abort(), {
        times: 1,
      });
      await button("Check my W-9").click();
      await expect(page.getByText("That didn't work.")).toBeInViewport();
      await name.fill("");
      await button("Check my W-9").click();
      await expect(name).toBeInViewport();
      await expect(
        page.getByText("This one needs an answer."),
      ).toBeInViewport();
      await name.fill("Bob Example");

      await button("Check my W-9").click();
      const heading = page.getByRole("heading", { name: "Check your W-9" });
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport();
      await looksRight(page);
      // This browser has no viewer for a PDF, as some phones.
      expect(await save("Save my filled-in W-9, not signed")).toBe(
        "W-9 not signed.pdf",
      );
      await button("Go on to sign").click();
      await expect(page.getByText(/^First choose/)).toBeInViewport();
      await expect(page.getByText(NUMBER)).toBeHidden();
      await page.getByRole("checkbox", { name: "Show the number" }).check();
      await expect(page.getByText(NUMBER)).toBeVisible();
      await button("Go on to sign").click();

      await expect(
        page.getByRole("heading", { name: "Sign your W-9" }),
      ).toBeInViewport();
      await expect(page.locator("s")).toHaveCSS(
        "text-decoration-line",
        "line-through",
      );
      await looksRight(page);
      await page.getByLabel("I agree").check();
      await page.getByLabel("Type your full name").fill("Bob Example");
      await page.getByLabel("Your password").fill("made-up password");
      await button("Sign and send my W-9").click();

      await expect(
        page.getByRole("heading", { name: "Your W-9 is signed" }),
      ).toBeInViewport();
      await expect(page.getByText("Signed on January 2, 2027.")).toBeVisible();
      await looksRight(page);
      expect(await save("Save my copy")).toBe("W-9 signed.pdf");
      await button("Send a new W-9").click();
      await expect(
        group("Are you a U.S. person?").getByLabel("Yes"),
      ).not.toBeChecked();

      const { origin } = new URL(page.url());
      expect(requests.filter((url) => !url.startsWith("blob:"))).toEqual(
        [
          "",
          ".css",
          ".js",
          "/state",
          "/preview",
          "/preview",
          "/sign",
          "/state",
          "/state",
        ].map((end) => `${origin}/admin/w9${end}`),
      );
    });
  });
}

test("the sign-in link of an ended W-9 page leads to the ordinary sign-in", async ({
  page,
}) => {
  await page.route("**/admin/w9/state", (route) =>
    route.fulfill({ status: 401 }),
  );
  await page.goto("/admin/w9");
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page.getByLabel("Password")).toBeVisible();
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
    "/admin",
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
  await expect(page.locator("#form")).toBeVisible();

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

import { HOUR, MINUTE } from "@convex-dev/rate-limiter";
import { expect, type Page, test } from "@playwright/test";
import { SIGN_IN_LINK_SUBJECT } from "../../convex/emailTemplates";
import { ADMIN_URL } from "./admin-url";
import { convexLocal, convexRun } from "./convex-run";
import { expectNoFocusZoom } from "./field-sizes";

/** Follows a sign-in link from the form to its email and back. The email is
 * read from the Resend fake, so this runs on the local stack only. */
const FAKES = `http://127.0.0.1:${process.env.FAKES_PORT ?? "4010"}`;
const CONVEX = process.env.NEXT_PUBLIC_CONVEX_URL;
const PASSWORD = "e2e-password-not-a-secret";

/** Starts the 15 minutes for this email's sign-in tries and uses none up. By
 * itself the first try starts them at a random moment in the past, so they
 * could end, and give the tries back, in the middle of a test. Only for an email
 * without a try yet: `start` does nothing once the 15 minutes have begun. */
function startTries(email: string) {
  // Not this very moment: the backend's clock can be a little behind.
  const start = Date.now() - MINUTE;
  // More tries than anyone gets, so that the limit in auth.ts is what counts.
  const config = { kind: "fixed window", rate: 100, period: HOUR, start };
  const args = { name: "adminLogin", key: email, count: 0, config };
  const component = ["--component", "rateLimiter"];
  const command = ["run", ...component, "lib:rateLimit", JSON.stringify(args)];
  if (convexLocal(...command) === undefined) {
    throw new Error("the sign-in tries could not be started");
  }
}

/** An account with a password whose email has no sign-in tries left. */
async function withoutTries(page: Page, name: string) {
  const email = `e2e-link-${Date.now()}@tidwellwelding.test`;
  startTries(email);
  const userId = convexRun("auth:createAdminUser", { email, name });
  const token = convexRun("auth:issueSetupToken", { userId });
  await page.goto(`/admin/set-password?token=${token}`, { timeout: 60_000 });
  await page.getByLabel("New password").fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByRole("heading", { name: "You are set" })).toBeVisible({
    timeout: 30_000,
  });
  for (let i = 0; i < 10; i++) {
    const args = { email, password: "not this one" };
    const answer = await fetch(`${CONVEX}/api/mutation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "auth:login", args, format: "json" }),
    });
    expect((await answer.json()).value.error).toBe(
      "Email or password is incorrect.",
    );
  }
  return email;
}

async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** The link in the email to this person, once it has come. */
async function emailedLink(name: string) {
  let link: string | undefined;
  await expect
    .poll(async () => {
      const emails = (await (await fetch(`${FAKES}/emails`)).json()) as {
        subject: string;
        text: string;
      }[];
      const mine = emails.filter(
        ({ subject, text }) =>
          subject === SIGN_IN_LINK_SUBJECT && text.startsWith(`Hi ${name},`),
      );
      link = mine[0]?.text.match(/^http\S+$/m)?.[0];
      return mine.length;
    })
    .toBe(1);
  if (!link) throw new Error("no link in the email");
  return link;
}

for (const { device, width } of [
  { device: "computer", width: 1280 },
  { device: "phone", width: 320 },
]) {
  test(`on a ${device}, someone signs in from an emailed link after too many attempts`, {
    tag: "@live",
  }, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 800 });
    const fits = async (on: Page) =>
      expect(
        await on.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    const name = `Link ${device} ${Date.now()}`;
    const email = await withoutTries(page, name);

    await page.goto(ADMIN_URL, { timeout: 60_000 });
    await signIn(page, email);
    await expect(
      page.getByText("Try again later, or ask for a link by email."),
    ).toBeVisible();
    await fits(page);
    const ask = page.getByRole("button", { name: "Email me a link" });
    expect((await ask.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await ask.click();
    await expect(page.getByText("Check your email")).toBeVisible();
    await expect(page.getByRole("button", { name: "Ask again" })).toBeFocused();
    await fits(page);

    const link = await emailedLink(name);
    const code = new URL(link).hash.replace("#link=", "");
    expect(code).toMatch(/^[0-9a-f]{64}$/);

    // In a tab of its own, like from a mail app.
    const tab = await context.newPage();
    await tab.setViewportSize({ width, height: 800 });
    const asked: string[] = [];
    tab.on("request", (request) => asked.push(request.url()));
    const codeIsNowhere = async () => {
      expect(tab.url()).not.toContain("#");
      expect(
        await tab.evaluate(() =>
          JSON.stringify([
            window.location.href,
            window.history.state,
            { ...window.sessionStorage },
            { ...window.localStorage },
          ]),
        ),
      ).not.toContain(code);
    };
    await tab.goto(link);
    await expect(tab.getByText("You opened your sign-in link.")).toBeVisible();
    await codeIsNowhere();
    // Next.js writes the address again after a refresh, from its own copy.
    await tab.evaluate(
      () =>
        new Promise<void>((done) => {
          const { history } = window;
          const write = history.replaceState;
          history.replaceState = (...args) => {
            history.replaceState = write;
            write.apply(history, args);
            done();
          };
          (
            window as unknown as { next: { router: { refresh(): void } } }
          ).next.router.refresh();
        }),
    );
    await codeIsNowhere();
    await fits(tab);
    await expectNoFocusZoom(tab.locator("form"));

    await signIn(tab, email, "not this one");
    await expect(
      tab.getByText("Email or password is incorrect."),
    ).toBeVisible();
    await codeIsNowhere();
    await signIn(tab, email);
    await expect(tab.getByRole("heading", { name: "Overview" })).toBeVisible({
      timeout: 20_000,
    });
    await codeIsNowhere();

    // Next.js writes the address again on every move.
    if (width < 900) await tab.getByRole("button", { name: "Menu" }).click();
    await tab.getByRole("link", { name: "Jobs", exact: true }).click();
    await expect(tab.getByRole("heading", { name: "Jobs" })).toBeVisible();
    await codeIsNowhere();
    await tab.goBack();
    await expect(tab.getByRole("heading", { name: "Overview" })).toBeVisible();
    await codeIsNowhere();
    expect(asked.filter((url) => url.includes(code))).toEqual([]);

    // Without the link, the email's own tries are still used up.
    await signIn(page, email);
    await expect(
      page.getByText("Try again later, or ask for a link by email."),
    ).toBeVisible();
  });
}

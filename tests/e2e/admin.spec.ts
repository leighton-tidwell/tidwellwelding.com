import AxeBuilder from "@axe-core/playwright";
import {
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

test.describe.configure({ timeout: 90_000 });

/**
 * These specs drive the local Convex backend. A disposable owner account and its
 * password are created by tests/e2e/admin.setup.ts before the suite runs, which
 * writes the credentials to tests/e2e/.admin-credentials.json.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Doc } from "../../convex/_generated/dataModel";
import { dayOf } from "../../convex/lib/dates";
import { shopWallTime, shopWeekStart } from "../../convex/lib/timesheet";
import { extractText } from "../../convex/pdfText";
import { NAME } from "../../src/lib/business";
import { ADMIN_URL } from "./admin-url";
import { convexLocal, convexRun, localRows } from "./convex-run";
import { expectNoFocusZoom } from "./field-sizes";
import { openSetPassword, setPasswordHtml } from "./set-password";

type Credentials = {
  email: string;
  password: string;
  usedSetupToken: string;
  /** Issued but never redeemed, for tests that need to reach the form. */
  liveSetupToken: string;
};

function credentials(): Credentials {
  const file = path.join(__dirname, ".admin-credentials.json");
  return JSON.parse(readFileSync(file, "utf8")) as Credentials;
}

/**
 * Login is rate limited (10 attempts / 15 min per email) — a real security
 * control, not a test obstacle. Signing in once per worker and replaying the
 * session token keeps the suite from exhausting its own budget.
 */
let cachedSessionToken: string | null = null;

/** Answers the question about unsaved changes by staying. */
async function keepEditing(page: Page) {
  const question = page.getByRole("alertdialog", { name: /not saved/ });
  await expect(question).toBeVisible();
  const stay = question.getByRole("button", { name: "Keep editing" });
  await expect(stay).toBeFocused();
  await stay.click();
}

async function signIn(page: Page) {
  const { email, password } = credentials();

  if (cachedSessionToken) {
    await page.goto(ADMIN_URL, { timeout: 60_000 });
    await page.evaluate(
      ([key, token]) => window.sessionStorage.setItem(key, token),
      ["tsws_admin_session", cachedSessionToken] as const,
    );
    await page.reload();
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({
      timeout: 20_000,
    });
    return;
  }

  await page.goto(ADMIN_URL, { timeout: 60_000 });
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({
    timeout: 20_000,
  });
  cachedSessionToken = await page.evaluate(() =>
    window.sessionStorage.getItem("tsws_admin_session"),
  );
}

/** A second person with their own password, set in a tab that then closes. */
async function addStaff(
  context: BrowserContext,
  role: "manager" | "hr" | "owner",
  name?: string,
) {
  const email = `e2e-${role}-${Date.now()}@tidwellwelding.test`;
  const password = `${credentials().password}-${role}`;
  const userId = convexRun("auth:createAdminUser", { email, role, name });
  const token = convexRun("auth:issueSetupToken", { userId });
  const setup = await context.newPage();
  await openSetPassword(setup, token);
  await setup.getByLabel("New password").fill(password);
  await setup.getByLabel("Confirm password").fill(password);
  await setup.getByRole("button", { name: "Save password" }).click();
  await expect(
    setup.getByRole("heading", { name: "You are set" }),
  ).toBeVisible();
  await setup.close();
  return { email, password, userId };
}

/** Its words are "Account", and on a computer the person's name and role too. */
const accountButton = (page: Page) =>
  page.getByRole("button", { name: /^Account/ });

/** Opens the account menu and picks one of its rows. */
async function pickFromAccount(
  page: Page,
  name: "Profile" | "Settings" | "Sign out",
) {
  await accountButton(page).click();
  await page.locator("#adm-account").getByText(name, { exact: true }).click();
}

/** Next.js injects its own role="alert" route announcer, so scope to ours. */
function formAlert(page: Page) {
  return page.locator("p[role='alert']");
}

/** A unique customer name per run so repeated runs never collide. */
function uniqueName(prefix: string) {
  return `${prefix} ${Date.now().toString().slice(-7)}`;
}

/** Fill in the "Add a customer" card for an individual and save it. */
async function savePerson(
  page: Page,
  name: string,
  details: { Phone?: string; Email?: string; Address?: string } = {},
) {
  await page
    .getByLabel("Company or individual?")
    .selectOption({ label: "An individual" });
  await page.getByLabel("Name").fill(name);
  for (const [label, value] of Object.entries(details)) {
    await page.getByLabel(label).fill(value);
  }
  await page.getByRole("button", { name: "Save customer" }).click();
  // The heading, as Next.js's route announcer repeats the name as page text.
  await expect(page.getByRole("heading", { name })).toBeVisible({
    timeout: 15_000,
  });
}

/** In the form that starts a new invoice or slip: the list's filters have a
 * Customer box too. */
async function pickCustomer(page: Page, name: string) {
  await page
    .getByRole("region", { name: /^Start a new/ })
    .getByLabel("Customer")
    .selectOption({ label: name });
}

/** Set the status of the open invoice and wait until it is stored. */
async function markAs(page: Page, status: "Sent" | "Paid") {
  await page
    .getByLabel("Status", { exact: true })
    .selectOption({ label: status });
  // By keyboard: it can land where the button that opened this invoice was just
  // clicked, and a second click this fast is what the double-click guard drops.
  await page.getByRole("button", { name: "Update status" }).press("Enter");
  await expect(page.getByText(`Status is now ${status}.`)).toBeVisible({
    timeout: 15_000,
  });
}

/** Wait until the list is in: the search box, or word that there are no jobs.
 * The form to start a job shows only then. */
async function jobsLoaded(page: Page) {
  await page
    .getByLabel("Search jobs")
    .or(page.getByText("No jobs yet"))
    .waitFor();
}

/** A new company, its first contact and a job for them, from one form. */
async function startCompanyJob(page: Page, company: string, title: string) {
  await jobsLoaded(page);
  await page.getByLabel("Job title").fill(title);
  await page
    .getByRole("combobox", { name: "Company", exact: true })
    .selectOption({ label: "Add a new company" });
  await page.getByLabel("Company name").fill(company);
  await page.getByLabel("Contact name").fill("Dana Whitfield");
  await page.getByLabel("Phone").fill("8175550140");
  await page.getByRole("button", { name: "Start job" }).click();
  await expect(page.locator("h1.admin-title")).toContainText(title, {
    timeout: 15_000,
  });
}

/** Save the open document and wait until it is stored. The totals on screen
 * change while typing, so seeing one does not mean the save has finished. */
async function saveChanges(page: Page) {
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByRole("button", { name: "Saved", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
}

const priceLineOne = async (page: Page) => {
  const row = page.getByRole("group", { name: "Line item 1" });
  await row.getByLabel("Qty").fill("2");
  await row
    .getByLabel("Description of work / materials")
    .fill("Guard rail section");
  await row.getByLabel("Rate").fill("450.00");
};

/** The words on the PDF the button downloads. */
async function downloadedText(page: Page, filename: RegExp) {
  const waiting = page.waitForEvent("download", { timeout: 60_000 });
  await page.getByRole("button", { name: /Download PDF/ }).click();
  const download = await waiting;
  expect(download.suggestedFilename()).toMatch(filename);
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream())
    chunks.push(chunk as Buffer);
  return extractText(new Uint8Array(Buffer.concat(chunks)));
}

test.describe("access control", () => {
  test("the sign-in screen shows no data before authenticating", async ({
    page,
  }) => {
    await page.goto(ADMIN_URL, { timeout: 60_000 });

    await expect(
      page.getByRole("heading", { name: "Shop admin" }),
    ).toBeVisible();
    // Nothing from the console may render behind the gate.
    await expect(page.getByRole("heading", { name: "Overview" })).toHaveCount(
      0,
    );
    await expect(accountButton(page)).toHaveCount(0);
  });

  test("admin pages send one opener policy, public pages none", async ({
    request,
  }) => {
    for (const [address, sent] of [
      [ADMIN_URL, ["same-origin"]],
      ["/admin/set-password", ["same-origin"]],
      ["/admin/w9", ["same-origin"]],
      ["/contact", []],
    ] as const) {
      const response = await request.get(address, { timeout: 60_000 });
      expect(response.status(), address).toBe(200);
      const policies = response
        .headersArray()
        .filter(
          ({ name }) => name.toLowerCase() === "cross-origin-opener-policy",
        )
        .map(({ value }) => value);
      expect(policies, address).toEqual(sent);
    }
  });

  test("a wrong password is rejected and does not sign anyone in", async ({
    page,
  }) => {
    const { email } = credentials();
    await page.goto(ADMIN_URL, { timeout: 60_000 });

    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("definitely-not-the-password");
    await page.getByRole("button", { name: "Sign in" }).click();

    // Either rejection is correct: bad credentials, or the rate limiter
    // stepping in. What must never happen is getting in.
    await expect(formAlert(page)).toContainText(
      /incorrect|did not match|too many/i,
    );
    await expect(page.getByRole("heading", { name: "Overview" })).toHaveCount(
      0,
    );
  });

  test("an unknown email fails the same way, revealing nothing", async ({
    page,
  }) => {
    await page.goto(ADMIN_URL, { timeout: 60_000 });

    await page.getByLabel("Email").fill("nobody@example.com");
    await page.getByLabel("Password").fill("some-long-password");
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(formAlert(page)).toContainText(
      /incorrect|did not match|too many/i,
    );
    await expect(page.getByRole("heading", { name: "Overview" })).toHaveCount(
      0,
    );
  });
});

test.describe("the set-password link burns after one use", () => {
  test("a spent link is refused in the server HTML, with no form flash", async ({
    page,
    request,
  }) => {
    const { usedSetupToken } = credentials();

    // The server response itself must already say the link is spent. If the
    // check only ran in the browser the form would paint first and flash.
    const html = await setPasswordHtml(request, usedSetupToken);
    expect(html).toMatch(/can.t be used anymore/i);
    expect(html).not.toMatch(/New password/i);

    await openSetPassword(page, usedSetupToken, { timeout: 60_000 });
    await expect(
      page.getByRole("heading", { name: /can.t be used anymore/i }),
    ).toBeVisible();
    await expect(page.getByLabel("New password")).toHaveCount(0);
  });

  test("a cut-off token is refused as unrecognized, not as spent", async ({
    page,
    request,
  }) => {
    // A token that isn't whole gets its own screen: telling someone their link
    // can't be used anymore when it was only cut off sends them hunting for the
    // wrong problem.
    const html = await (
      await request.get("/admin/set-password?token=deadbeefdeadbeefdeadbeef")
    ).text();
    expect(html).toMatch(/recognize that link/i);
    expect(html).not.toMatch(/New password/i);

    await page.goto("/admin/set-password?token=deadbeefdeadbeefdeadbeef", {
      timeout: 60_000,
    });
    await expect(
      page.getByRole("heading", { name: /recognize that link/i }),
    ).toBeVisible();
  });

  test("no token at all is refused separately from a bad one", async ({
    page,
  }) => {
    await page.goto("/admin/set-password", { timeout: 60_000 });
    await expect(
      page.getByRole("heading", { name: /link is incomplete/i }),
    ).toBeVisible();
    await expect(page.getByLabel("New password")).toHaveCount(0);
  });

  test("mismatched confirmations never reach the server", async ({ page }) => {
    // A real, unredeemed token: the page validates server-side now, so an
    // invented one renders the spent screen instead of the form.
    const { liveSetupToken } = credentials();
    await openSetPassword(page, liveSetupToken, { timeout: 60_000 });
    await page.getByLabel("New password").fill("a-long-enough-password");
    await page.getByLabel("Confirm password").fill("a-different-password-x");
    await page.getByRole("button", { name: "Save password" }).click();

    // The message is tied to the box it is about, so a screen reader hears it.
    await expect(
      page.getByLabel("Confirm password"),
    ).toHaveAccessibleDescription(/do not match/i);
  });
});

test.describe("invoicing, end to end", () => {
  test("build the reference invoice and get the balance right", async ({
    page,
  }) => {
    await signIn(page);

    // A customer to bill.
    const name = uniqueName("Ferris");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name, { Phone: "(972) 555-0142" });

    // Start an invoice for them. No job and no quote is fine.
    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-\d{6}/, {
      timeout: 15_000,
    });

    // The seven lines of the reference invoice, fuel split onto its own
    // row. Totals must land on $9,932.48.
    const lines: [string, string, string, string][] = [
      ["1", "ea", "Cantilever gate opener, single-arm unit", "2645.00"],
      [
        "32",
        "hr",
        "Shop fabrication, on-site fitting and delivery labor",
        "165.00",
      ],
      ["1", "lot", "Fuel — delivery surcharge", "38.15"],
      ["1", "ea", "Steel channel, plate and consumables", "987.35"],
      ["1", "ea", "Primer and finish paint", "125.00"],
      ["1", "ea", "Grout", "60.00"],
      ["1", "ea", "Grinding and cutting discs", "40.00"],
    ];

    for (let i = 0; i < lines.length; i += 1) {
      if (i > 0) await page.getByRole("button", { name: "Add line" }).click();
      const row = page.getByRole("group", { name: `Line item ${i + 1}` });
      const [qty, unit, description, rate] = lines[i]!;
      await row.getByLabel("Qty").fill(qty);
      await row.getByLabel("Unit").selectOption(unit);
      await row.getByLabel("Description of work / materials").fill(description);
      await row.getByLabel("Rate").fill(rate);
    }

    await page.getByRole("button", { name: "Save changes" }).click();

    // The number the owner actually cares about.
    await expect(page.getByText("$9,932.48").first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("$9,175.50")).toBeVisible();
    await expect(page.getByText("$756.98")).toBeVisible();
  });

  test("customer PO and due date survive a reload", async ({ page }) => {
    await signIn(page);

    const name = uniqueName("Terms");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name);

    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-/, {
      timeout: 15_000,
    });

    // A new invoice is due today, since the terms are due-on-receipt.
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Chicago",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    await expect(page.getByLabel("Due date")).toHaveValue(today);

    // Eric fills in the customer's PO and can move the due date out. The date is
    // counted from today because a due date before the invoice date is refused.
    const [y, m, d] = today.split("-").map(Number) as [number, number, number];
    const later = new Date(Date.UTC(y, m - 1, d + 30))
      .toISOString()
      .slice(0, 10);
    await page.getByLabel("Customer PO #").fill("4500001234");
    await page.getByLabel("Due date").fill(later);

    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Qty").fill("1");
    await row.getByLabel("Description of work / materials").fill("Gate work");
    await row.getByLabel("Rate").fill("100.00");
    await saveChanges(page);

    await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();

    // Both survive a round trip through the database. A reload stays on the
    // invoice.
    await page.reload();
    await expect(page.getByLabel("Customer PO #")).toHaveValue("4500001234", {
      timeout: 20_000,
    });
    await expect(page.getByLabel("Due date")).toHaveValue(later);
  });

  test("the invoice list can be searched and filtered, and keeps it", async ({
    page,
  }) => {
    await signIn(page);

    // Two invoices for the same customer, one moved to paid.
    const name = uniqueName("Filter");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name);

    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-/, {
      timeout: 15_000,
    });
    const paidNumber = await page.locator("h1.admin-title").textContent();
    await markAs(page, "Paid");

    await page.getByRole("link", { name: "All invoices" }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-/, {
      timeout: 15_000,
    });
    const draftNumber = await page.locator("h1.admin-title").textContent();
    await page.getByRole("link", { name: "All invoices" }).click();

    const paid = page.getByRole("link", {
      name: new RegExp(paidNumber!.trim()),
    });
    const draft = page.getByRole("link", {
      name: new RegExp(draftNumber!.trim()),
    });
    await expect(paid).toBeVisible({ timeout: 15_000 });
    await expect(draft).toBeVisible();

    // Words in any case and order, and only this customer's are left.
    await page.getByLabel("Search invoices").fill(name.toUpperCase());
    await expect(page.getByText(/^2 of \d+ invoices/)).toBeVisible();

    await page.getByRole("button", { name: "Status", exact: true }).click();
    // The words beside the box: the box itself is drawn, over an input of no size.
    await page
      .getByRole("group", { name: "Status" })
      .getByText("Paid", { exact: true })
      .click();
    await expect(page.getByRole("checkbox", { name: /^Paid/ })).toBeChecked();
    await expect(paid).toBeVisible();
    await expect(draft).toHaveCount(0);

    // All of it is in the address, so it is there after a refresh, and on the
    // way back from a record.
    await page.reload();
    await expect(paid).toBeVisible({ timeout: 20_000 });
    await expect(draft).toHaveCount(0);
    await paid.click();
    await expect(page.locator("h1.admin-title")).toContainText(
      paidNumber!.trim(),
    );
    await page.goBack();
    await expect(page.getByLabel("Search invoices")).toHaveValue(
      name.toUpperCase(),
    );
    await expect(draft).toHaveCount(0);

    await page.getByRole("button", { name: "Remove filter: Paid" }).click();
    await expect(draft).toBeVisible();
    await expect(paid).toBeVisible();
  });

  test("downloading produces a real PDF and blocks repeat clicks", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("Download");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name, {
      Phone: "8175550142",
      Email: "billing@example.com",
      Address: "1200 Test Road, Granbury TX 76048",
    });

    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();

    await page.getByLabel("Customer PO #").fill("PO-7731");
    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Qty").fill("4");
    await row.getByLabel("Unit").selectOption("hr");
    await row.getByLabel("Description of work / materials").fill("Gate repair");
    await row.getByLabel("Rate").fill("175.00");
    await page.getByRole("button", { name: "Save changes" }).click();

    const button = page.getByRole("button", { name: /Download PDF/ });

    const downloadPromise = page.waitForEvent("download", { timeout: 60_000 });
    await button.click();

    // While it works the control must lock, or an impatient tap fires again.
    await expect(
      page.getByRole("button", { name: /Building the PDF/ }),
    ).toBeVisible();

    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^TSWS-\d{6}(-\d+)?\.pdf$/);

    // Prove the bytes are a PDF, not an error page saved with a .pdf name.
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const bytes = Buffer.concat(chunks);
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(bytes.byteLength).toBeGreaterThan(1000);

    // The backend renders what the owner asked for: shop address in the
    // header, the customer's email and address, their PO, and a due date in
    // place of the payment terms (#65). A draft invoice is still an invoice.
    const text = await extractText(new Uint8Array(bytes));
    for (const expected of [
      "4889 Glen Rose Highway, Ste 400",
      "EMAIL",
      "billing@example.com",
      "ADDRESS",
      "1200 Test Road, Granbury TX 76048",
      "CUSTOMER PO #",
      "PO-7731",
      "INVOICE #",
      "DUE DATE",
    ]) {
      expect(text, `missing from PDF: ${expected}`).toContain(expected);
    }
    expect(text).not.toContain("TERMS");

    expect(text).not.toContain("QUOTE");

    // And it recovers: the button comes back for a second download.
    await expect(button).toBeEnabled({ timeout: 30_000 });
  });

  test("a sent invoice counts on its customer's page and on the overview", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("Ledger");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name);

    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();

    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Qty").fill("1");
    await row.getByLabel("Description of work / materials").fill("Gate");
    await row.getByLabel("Rate").fill("1000.00");
    await saveChanges(page);
    await expect(page.getByText("$1,082.50").first()).toBeVisible();

    await markAs(page, "Sent");

    // The customer page rolls it up, and its figure opens their invoices.
    await page.getByRole("link", { name: "Customers" }).click();
    await page.getByRole("link", { name: new RegExp(name) }).click();
    const owes = page
      .getByRole("link", { name: "Owes: $1,082.50 1 invoice", exact: true })
      .first();
    await owes.click({ timeout: 15_000 });
    await expect(page.getByText(/^1 of \d+ invoices/)).toBeVisible();

    // A part of an overview chart opens the list it counted. Other tests add
    // invoices at the same time, so the count is read and followed until the
    // two agree.
    await expect(async () => {
      await page.getByRole("link", { name: "Overview" }).click();
      const part = page.getByRole("link", { name: /^Not due yet/ });
      const count = /(\d+) invoices?/.exec((await part.textContent()) ?? "");
      expect(count).not.toBeNull();
      await part.click();
      await expect(
        page.getByText(new RegExp(`^${count![1]} of \\d+ invoices`)),
      ).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
  });

  test("status is the owner's to set by hand", async ({ page }) => {
    await signIn(page);

    const name = uniqueName("Status");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name);

    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();

    await markAs(page, "Paid");
    await page.getByRole("link", { name: "All invoices" }).click();
    await expect(page.getByText("paid").first()).toBeVisible({
      timeout: 15_000,
    });
  });
});

test.describe("packing slips", () => {
  test("fill one in from its own tab and download the PDF", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("Ashmoor");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name, {
      Address: "1200 Test Road, Granbury TX 76048",
    });

    await page.getByRole("link", { name: "Packing slips" }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create packing slip" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^PS-\d{6}/, {
      timeout: 15_000,
    });

    // Ship-to starts as the customer and can be changed.
    await expect(page.getByLabel("Company or person")).toHaveValue(name);
    await page.getByLabel("Company or person").fill("Gridmoor");
    await page.getByLabel("Customer PO #").fill("4500001234");
    await page.getByLabel("Shipped via").fill("Truck");
    await page.getByLabel("Total packages").fill("9");
    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Part / stock #").fill("2040-1001");
    await row.getByLabel("Qty").fill("36");
    await page.getByRole("button", { name: "Save changes" }).click();

    const downloadPromise = page.waitForEvent("download", { timeout: 60_000 });
    await page.getByRole("button", { name: /Download PDF/ }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^PS-\d{6}(-\d+)?\.pdf$/);

    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream())
      chunks.push(chunk as Buffer);
    const text = await extractText(new Uint8Array(Buffer.concat(chunks)));
    for (const expected of [
      "PACKING SLIP",
      "Gridmoor",
      "1200 Test Road, Granbury TX 76048",
      "4500001234",
      "Truck",
      "9",
      "2040-1001",
      "36",
      "RECEIVED BY",
    ]) {
      expect(text, `missing from PDF: ${expected}`).toContain(expected);
    }
  });

  test("an invoice makes a packing slip with its PO and goods", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("SlipFromInvoice");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name);

    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();
    await page.getByLabel("Customer PO #").fill("PO-5521");
    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Qty").fill("12");
    await row
      .getByLabel("Description of work / materials")
      .fill("Gate hinge brackets");
    await row.getByLabel("Rate").fill("40.00");

    await page.getByRole("button", { name: "Make packing slip" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^PS-\d{6}/, {
      timeout: 15_000,
    });
    await expect(
      page.getByText(/For invoice/).getByRole("link", { name: /^TSWS-\d{6}/ }),
    ).toBeVisible();
    await expect(page.getByLabel("Customer PO #")).toHaveValue("PO-5521");
    const slipRow = page.getByRole("group", { name: "Line item 1" });
    await expect(slipRow.getByLabel("Description")).toHaveValue(
      "Gate hinge brackets",
    );
    await expect(slipRow.getByLabel("Qty")).toHaveValue("12");
    // Already linked to its invoice, so it can't be billed again.
    await expect(
      page.getByRole("button", { name: "Make invoice" }),
    ).toHaveCount(0);
  });

  test("HR reads a billed slip but gets no way into its invoice", async ({
    page,
    context,
  }) => {
    const { email, password } = await addStaff(context, "hr");
    await signIn(page);
    const name = uniqueName("SlipForHr");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name);
    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();
    await page.getByRole("button", { name: "Make packing slip" }).click();
    const slip = page.locator("h1.admin-title");
    await expect(slip).toContainText(/^PS-\d{6}/, { timeout: 15_000 });
    const number = await slip.innerText();

    // Sign-ins are kept per tab, so HR gets one of their own.
    const hr = await context.newPage();
    await hr.goto(ADMIN_URL);
    await hr.getByLabel("Email").fill(email);
    await hr.getByLabel("Password").fill(password);
    await hr.getByRole("button", { name: "Sign in" }).click();
    await expect(hr.locator("h1.admin-title")).toHaveText("Time clock", {
      timeout: 20_000,
    });
    await hr.getByRole("link", { name: "Customers" }).click();
    await hr.getByRole("link", { name }).click();
    // By keyboard: the slip can land where the customer was just clicked, and
    // the double-click guard drops a second click there.
    await hr.getByRole("link", { name: number }).press("Enter");
    await expect(hr.locator("h1.admin-title")).toHaveText(number);
    await expect(hr.getByText(/For invoice TSWS-\d{6}/)).toBeVisible();
    await expect(hr.getByRole("link", { name: /TSWS-/ })).toHaveCount(0);
    await expect(hr.getByRole("button", { name: "Make invoice" })).toHaveCount(
      0,
    );
  });

  test("a packing slip makes an invoice of what shipped", async ({ page }) => {
    await signIn(page);

    const name = uniqueName("InvoiceFromSlip");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name);

    await page.getByRole("link", { name: "Packing slips" }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create packing slip" }).click();
    await page.getByLabel("Customer PO #").fill("PO-8812");
    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Part / stock #").fill("2040-1001");
    await row.getByLabel("Description").fill("skid frame");
    await row.getByLabel("Qty").fill("36");

    await page.getByRole("button", { name: "Make invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-\d{6}/, {
      timeout: 15_000,
    });
    await expect(page.getByLabel("Customer PO #")).toHaveValue("PO-8812");
    const invoiceRow = page.getByRole("group", { name: "Line item 1" });
    await expect(
      invoiceRow.getByLabel("Description of work / materials"),
    ).toHaveValue("2040-1001 skid frame");
    await expect(invoiceRow.getByLabel("Qty")).toHaveValue("36");
  });
});

test.describe("jobs", () => {
  test("a job goes from quote to invoice to packing slip", async ({ page }) => {
    await signIn(page);
    const company = uniqueName("Carvell");
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, company, "Dock rail");
    await expect(page.getByText(/^TSWS-J-\d{6}/).first()).toBeVisible();

    // The quote. It cannot expire before it is dated, and a year typed as "5"
    // is not a date: the box says so, takes the focus, and nothing downloads.
    await page.getByRole("button", { name: "New quote" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(
      /^TSWS-Q-\d{6}/,
      { timeout: 15_000 },
    );
    await priceLineOne(page);
    const validUntil = page.getByLabel("Valid until");
    await expect(validUntil).not.toHaveValue("");
    let downloads = 0;
    page.on("download", () => {
      downloads += 1;
    });
    for (const [typed, said] of [
      ["2020-01-06", "A quote cannot expire before its quote date."],
      ["0005-03-14", "Enter a year from 2000 to 2100."],
    ] as const) {
      await validUntil.fill(typed);
      await page.getByRole("button", { name: /Download PDF/ }).click();
      await expect(page.getByText(said)).toBeVisible();
      await expect(validUntil).toBeFocused();
      await expect(validUntil).toHaveAttribute("aria-invalid", "true");
    }
    expect(downloads).toBe(0);
    await validUntil.fill("2031-03-14");
    const quoteText = await downloadedText(page, /^TSWS-Q-\d{6}(-\d+)?\.pdf$/);
    for (const expected of [
      "QUOTE #",
      "VALID UNTIL",
      "Mar 14, 2031",
      company,
      "Dana Whitfield",
      "Dock rail",
      "$974.25",
    ]) {
      expect(quoteText, `missing from quote: ${expected}`).toContain(expected);
    }
    expect(quoteText).not.toContain("INVOICE");
    expect(quoteText).not.toContain("DUE DATE");

    // With no last day it prints N/A, and somebody has to say that it expired.
    const status = page.getByLabel("Status", { exact: true });
    const expired = status.getByRole("option", { name: "Expired" });
    await status.selectOption("Sent");
    await page.getByRole("button", { name: "Update status" }).click();
    await expect(page.getByText("Status is now Sent.")).toBeVisible();
    await expect(expired).toHaveCount(0);
    await page.getByRole("button", { name: "Remove end date" }).click();
    await expect(page.locator("#quote-valid-until-empty")).toBeFocused();
    // Half a date is not an empty box, and only a real browser has one.
    await validUntil.focus();
    await page.keyboard.type("03");
    await page.getByRole("button", { name: "Save changes" }).press("Enter");
    await expect(
      page.getByText(
        "Enter a full date, like 03/14/2027, or clear it for no end date.",
      ),
    ).toBeVisible();
    await expect(validUntil).toBeFocused();
    await page.keyboard.press("Backspace");
    const undated = await downloadedText(page, /^TSWS-Q-\d{6}(-\d+)?\.pdf$/);
    expect(undated).toMatch(/VALID UNTIL\s+N\/A/);
    await status.selectOption("Expired");
    await page.getByRole("button", { name: "Update status" }).click();
    await expect(page.getByText("Status is now Expired.")).toBeVisible();
    // A date takes over again.
    await validUntil.fill("2031-03-14");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(
      page.getByText("Saved. This quote is Sent again."),
    ).toBeVisible();
    await expect(status).toHaveValue("sent");
    await expect(expired).toHaveCount(0);
    await expect(
      page.getByText("Reason: A Valid until date was saved"),
    ).toBeVisible();

    // The PO arrives with the customer's yes, and the bill takes it along.
    await page.getByLabel("Customer PO #").fill("PO-4471");
    // By keyboard: it can land where "Save changes" was just clicked, and a
    // second click this fast is what the double-click guard drops.
    await page.getByRole("button", { name: "Make invoice" }).press("Enter");
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-\d{6}/, {
      timeout: 15_000,
    });
    await expect(page.getByLabel("Customer PO #")).toHaveValue("PO-4471");
    const invoiceText = await downloadedText(page, /^TSWS-\d{6}(-\d+)?\.pdf$/);
    for (const expected of [
      "INVOICE #",
      "DUE DATE",
      "PO-4471",
      "Guard rail section",
      "$974.25",
    ]) {
      expect(invoiceText, `missing: ${expected}`).toContain(expected);
    }
    expect(invoiceText).not.toContain("VALID UNTIL");

    await page.getByRole("button", { name: "Make packing slip" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^PS-\d{6}/, {
      timeout: 15_000,
    });
    await expect(page.getByLabel("Customer PO #")).toHaveValue("PO-4471");
  });

  test("invoices go to the billing contact, and the editor says who that is", async ({
    page,
  }) => {
    await signIn(page);
    const company = uniqueName("Billing");
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, company, "Stair rail");

    await page.getByRole("link", { name: "Customers" }).click();
    await page.getByRole("link", { name: new RegExp(company) }).click();
    await page.getByLabel("Contact name").fill("Priya Shah");
    await page.getByRole("button", { name: "Add contact" }).click();
    await page.getByRole("button", { name: "Edit Priya Shah" }).click();
    // The label, as a person would: the drawn box covers the real one.
    await page.getByText("Send invoices to this person").click();
    await expect(page.getByLabel("Send invoices to this person")).toBeChecked();
    await page.getByRole("button", { name: "Save contact" }).click();
    await expect(page.getByLabel("Send invoices to this person")).toHaveCount(
      0,
    );

    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await page
      .getByRole("link", { name: new RegExp(`Stair rail.*${company}`) })
      .click();
    await page.getByRole("button", { name: "New blank invoice" }).click();
    const panel = page.getByRole("region", { name: "Who this goes to" });
    await expect(panel).toContainText("Priya Shah", { timeout: 15_000 });
    await expect(panel).not.toContainText("Dana Whitfield");
  });

  test("a website request becomes a customer and a priced quote", async ({
    page,
  }) => {
    const name = uniqueName("Website");
    convexRun("quotes:insertQuote", {
      name,
      phone: "8175550177",
      job: {
        type: "Fabrication",
        desc: "Weld a new hinge on a ranch gate",
      },
      estimate: {
        title: "Gate hinge",
        summary: "Cut off the old hinge and weld a new one.",
        line_items: [{ task: "Weld new hinge", crew: 2, hours: 1.5 }],
        hours_low: 3,
        hours_high: 4,
        dollars_low: 300,
        dollars_high: 500,
        confidence: "high",
        questions: ["Is the post plumb?"],
      },
      slot: "Morning",
    });

    await signIn(page);
    await page.getByRole("link", { name: "Quote requests" }).click();
    await page.getByRole("link", { name: new RegExp(name) }).click();
    const makeQuote = page.getByRole("button", { name: "Make quote" });
    await expect(makeQuote).toBeDisabled({ timeout: 15_000 });
    await page.getByRole("button", { name: "Save as customer" }).click();
    await expect(makeQuote).toBeEnabled({ timeout: 15_000 });
    // By keyboard: "Make quote" slides under the pointer here, and a second
    // click this fast is what the double-click guard drops.
    await makeQuote.press("Enter");

    // Two people for an hour and a half is three hours of labor. The website's
    // own range sits beside the form, and stays off the customer's PDF.
    await expect(page.locator("h1.admin-title")).toContainText(
      /^TSWS-Q-\d{6}/,
      { timeout: 15_000 },
    );
    const line = page.getByRole("group", { name: "Line item 1" });
    await expect(line.getByLabel("Qty")).toHaveValue("3");
    await expect(
      line.getByLabel("Description of work / materials"),
    ).toHaveValue("Weld new hinge");
    await expect(page.getByText("Is the post plumb?")).toBeVisible();
    const text = await downloadedText(page, /^TSWS-Q-/);
    expect(text).toContain("Weld new hinge");
    expect(text).not.toContain("Is the post plumb?");
  });

  test("the card of what is owed has no blank space under its rows", async ({
    page,
  }) => {
    await signIn(page);
    const card = page.getByRole("region", { name: "What is owed" });
    await expect(card.getByRole("listitem")).toHaveCount(4);
    for (const width of [900, 1100, 1280, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      const blank = await card.evaluate((element) => {
        const last = element.querySelector("li:last-child");
        if (!last) throw new Error("no rows");
        return (
          element.getBoundingClientRect().bottom -
          Number.parseFloat(getComputedStyle(element).paddingBottom) -
          last.getBoundingClientRect().bottom
        );
      });
      expect(blank, `at ${width}px`).toBeLessThan(4);
    }
  });

  test("a refresh stays on the same screen, list or record", async ({
    page,
  }) => {
    await signIn(page);
    // The section already open is not a new screen, so Back gains no step.
    const steps = () => page.evaluate(() => window.history.length);
    const before = await steps();
    await page.getByRole("link", { name: "Overview", exact: true }).click();
    expect(await steps()).toBe(before);

    await page
      .getByRole("navigation")
      .getByRole("link", { name: "Quotes", exact: true })
      .click();
    const heading = page.locator("h1.admin-title");
    await expect(heading).toHaveText("Quotes");
    await page.reload();
    await expect(heading).toHaveText("Quotes", { timeout: 20_000 });

    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    // Two spaces: a tab name closes them up, and must not be set again forever.
    await startCompanyJob(page, uniqueName("Refresh"), "Gate  hinge");
    await page.getByRole("button", { name: "New quote" }).click();
    await expect(heading).toContainText(/^TSWS-Q-\d{6}/, { timeout: 15_000 });
    const number = await heading.innerText();
    await page.reload();
    await expect(heading).toHaveText(number, { timeout: 20_000 });
    // Back still walks the screens opened before the refresh. Next.js fetches
    // the page again for it, slowly here, as it can be on the live site.
    await page.route("**/admin?*_rsc=*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.continue();
    });
    await page.goBack();
    await expect(heading).toContainText("Gate hinge");
    // Once that is in, Next.js reads the tab's name out: this screen's, not
    // the one just left. The page's own title must not have replaced it.
    const tab = `${await heading.innerText()} | ${NAME}`;
    await expect(page.locator("#__next-route-announcer__")).toHaveText(tab, {
      timeout: 15_000,
    });
    await expect(page).toHaveTitle(tab);
    // From a record, its own section goes back to the list.
    await page.goForward();
    await expect(heading).toHaveText(number);
    await page.getByRole("link", { name: "Quotes", exact: true }).click();
    await expect(heading).toHaveText("Quotes");
  });

  test("a status going back asks why, Escape keeps the old one, and the history shows the reason", async ({
    page,
  }) => {
    await signIn(page);
    const heading = page.locator("h1.admin-title");
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, uniqueName("Undone"), "Gate hinge");
    await page.getByRole("button", { name: "New quote" }).click();
    await expect(heading).toContainText(/^TSWS-Q-\d{6}/, { timeout: 15_000 });
    const status = page.getByLabel("Status", { exact: true });
    const update = page.getByRole("button", { name: "Update status" });
    const why = page.getByRole("dialog");
    await status.selectOption("sent");
    await update.click();
    await expect(page.getByText("Status is now Sent.")).toBeVisible();

    await status.selectOption("draft");
    await update.click();
    await expect(why.getByLabel("Reason")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(why).toHaveCount(0);
    await expect(status).toHaveValue("sent");
    await expect(update).toBeFocused();

    await status.selectOption("draft");
    await update.click();
    await why.getByLabel("Reason").fill("Wrong price\nSteel went up");
    await why.getByRole("button", { name: "Set to Draft" }).click();
    await expect(page.getByText("Status is now Draft.")).toBeVisible();
    await expect(update).toBeFocused();
    const lines = page
      .getByRole("region", { name: "History", exact: true })
      .getByRole("listitem");
    await expect(lines).toHaveCount(2);
    await expect(lines.first()).toContainText("Reason: Wrong price");
    expect(await lines.first().innerText()).toContain(
      "Wrong price\nSteel went up",
    );
  });

  test("asking why a status goes back ends when another tab changes it first", async ({
    page,
    context,
  }) => {
    await signIn(page);
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, uniqueName("Raced"), "Gate hinge");
    await page.getByRole("button", { name: "New quote" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(
      /^TSWS-Q-\d{6}/,
      { timeout: 15_000 },
    );
    const set = async (tab: Page, to: string) => {
      await tab.getByLabel("Status", { exact: true }).selectOption(to);
      await tab.getByRole("button", { name: "Update status" }).click();
    };
    await set(page, "sent");
    await expect(page.getByText("Status is now Sent.")).toBeVisible();
    const other = await context.newPage();
    await signIn(other);
    await other.goto(page.url());

    await set(page, "draft");
    const why = page.getByRole("dialog");
    await why.getByLabel("Reason").fill("Wrong price");
    await set(other, "accepted");
    await expect(why).toHaveCount(0);
    await expect(
      page.getByText(
        "This was set to Accepted while you were typing. Your reason was not saved. To set it to Draft instead, press Update status.",
      ),
    ).toBeVisible();
    const update = page.getByRole("button", { name: "Update status" });
    await expect(update).toBeFocused();
    await update.click();
    await expect(why).toHaveAccessibleName(
      "Why is this quote going from Accepted to Draft?",
    );
    await expect(why.getByLabel("Reason")).toHaveValue("Wrong price");
  });

  test("a copied link opens the same record, and an archived one is off the list", async ({
    page,
    context,
  }) => {
    await signIn(page);
    const heading = page.locator("h1.admin-title");
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, uniqueName("Shared"), "Gate hinge");
    await page.getByRole("button", { name: "New quote" }).click();
    await expect(heading).toContainText(/^TSWS-Q-\d{6}/, { timeout: 15_000 });
    const number = (await heading.innerText()).match(/TSWS-Q-\d+(?:-\d+)?/)![0];
    const link = page.url();

    // Another tab, signed in on its own, starting from nothing but the link.
    const other = await context.newPage();
    await signIn(other);
    await other.goto(link);
    await expect(other.locator("h1.admin-title")).toContainText(number, {
      timeout: 20_000,
    });
    await other.close();

    await page.getByRole("button", { name: "Archive", exact: true }).click();
    const why = page.getByRole("dialog");
    await expect(why.getByLabel("Reason")).toBeFocused();
    await why.getByLabel("Reason").selectOption({ label: "Other" });
    await why.getByLabel("Note").fill("Priced the wrong gate");
    await why.getByRole("button", { name: "Archive" }).click();
    await expect(page.getByText(/This quote is archived\./)).toBeVisible();
    await expect(why).toHaveCount(0);
    const history = page.getByRole("region", { name: "History", exact: true });
    await expect(history.getByRole("listitem").first()).toContainText(
      "Reason: Priced the wrong gate",
    );
    await page.getByRole("link", { name: "Quotes", exact: true }).click();
    await expect(heading).toHaveText("Quotes");
    const row = page.getByRole("link", { name: new RegExp(number) });
    await expect(page.getByLabel("Search quotes")).toBeVisible();
    await expect(row).toHaveCount(0);

    // The switch is in the address too, so a refresh keeps it.
    await page.getByRole("switch", { name: /^Archived/ }).click();
    await expect(row).toBeVisible();
    await page.reload();
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.click();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await why.getByLabel("Reason").fill("It was the right gate");
    await why.getByRole("button", { name: "Restore" }).click();
    await expect(
      page.getByRole("button", { name: "Archive", exact: true }),
    ).toBeVisible();

    // A link to a record that does not exist says so, and the way out works.
    await page.goto(link.replace(/id=[^&]+/, "id=nothing-here"));
    await expect(
      page.getByRole("link", { name: "Quotes", exact: true }),
    ).toBeVisible({
      timeout: 20_000,
    });
  });

  test("a job is archived and restored with all that is on it, in one go", async ({
    page,
    context,
  }) => {
    await signIn(page);
    const heading = page.locator("h1.admin-title");
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, uniqueName("Twice"), "Loading ramp");
    const jobLink = page.url();
    await page.getByRole("button", { name: "New quote" }).click();
    await expect(heading).toContainText(/^TSWS-Q-\d{6}/, { timeout: 15_000 });
    const quoteLink = page.url();
    await priceLineOne(page);
    await page.getByRole("button", { name: "Make invoice" }).click();
    await expect(heading).toContainText(/^TSWS-\d{6}/, { timeout: 15_000 });
    const invoice = (await heading.innerText()).match(/TSWS-\d+(?:-\d+)?/)![0];
    const invoiceLink = page.url();

    // Money that came in is never hidden: the screen names the invoice.
    await markAs(page, "Paid");
    await page.goto(jobLink);
    const archive = page.getByRole("button", { name: "Archive", exact: true });
    await archive.click();
    const blockers = page.getByRole("region", {
      name: "Can't be archived yet",
    });
    await expect(blockers).toBeVisible({ timeout: 15_000 });
    await expect(page.getByLabel("Reason")).toHaveCount(0);
    await blockers.getByRole("link", { name: invoice }).click();
    await expect(heading).toContainText(invoice);
    await page.getByLabel("Status", { exact: true }).selectOption("sent");
    await page.getByRole("button", { name: "Update status" }).click();
    const why = page.getByRole("dialog");
    await why.getByLabel("Reason").fill("Marked the wrong one paid");
    await why.getByRole("button", { name: "Set to Sent" }).click();
    await expect(page.getByText("Status is now Sent.")).toBeVisible();

    await page.goto(jobLink);
    await archive.click();
    const goes = page.getByRole("region", { name: "What goes" });
    await expect(goes).toContainText("The job, with 1 quote and 1 invoice.", {
      timeout: 15_000,
    });
    await expect(goes).toContainText("$974.25 unpaid leaves the totals.");
    await expect(
      page
        .getByRole("region", { name: "Invoices (1)" })
        .getByRole("link", { name: new RegExp(invoice) }),
    ).toBeVisible();
    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axe.violations).toEqual([]);

    // Someone adds to the job while this list is open.
    const other = await context.newPage();
    await signIn(other);
    await other.goto(jobLink);
    await other.getByRole("button", { name: "New quote" }).click();
    await expect(other.locator("h1.admin-title")).toContainText(
      /^TSWS-Q-\d{6}/,
      { timeout: 20_000 },
    );
    await other.close();
    await expect(page.getByText(/changed since you opened the/)).toBeVisible();
    await page.getByLabel("Reason").selectOption({ label: "Duplicate" });
    await page.getByRole("button", { name: "Archive all" }).click();
    await expect(formAlert(page)).toContainText("changed");
    await page.getByRole("button", { name: "Show the new list" }).click();
    await expect(goes).toContainText("2 quotes and 1 invoice");
    await page.getByRole("button", { name: "Archive all" }).click();
    await expect(page.getByText(/This job is archived\./)).toBeVisible({
      timeout: 15_000,
    });
    await expect(heading).toBeFocused();
    await expect(
      page.getByRole("status").filter({ hasText: "with everything on it" }),
    ).toHaveCount(1);

    // One record of it does not come back alone.
    await page.goto(quoteLink);
    await expect(page.getByText(/It was archived with the job/)).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByRole("button", { name: "Restore", exact: true }),
    ).toHaveCount(0);

    await page.goto(jobLink);
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await page.getByLabel("Reason").fill("It was the right ramp");
    await page.getByRole("button", { name: "Restore all" }).click();
    await expect(
      page.getByText(/is restored, with all that was archived with it/),
    ).toBeVisible({ timeout: 15_000 });
    await expect(heading).toBeFocused();
    await page.goto(invoiceLink);
    await expect(page.getByLabel("Status", { exact: true })).toHaveValue(
      "sent",
      { timeout: 20_000 },
    );
  });

  test("Back stays in the console, and unsaved work is never lost silently", async ({
    page,
  }) => {
    await signIn(page);
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, uniqueName("Backtrack"), "Gate latch");
    // Two clicks in the same instant, before React can disable the button.
    await page
      .getByRole("button", { name: "New quote" })
      .evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
    const heading = page.locator("h1.admin-title");
    await expect(heading).toContainText(/^TSWS-Q-\d{6}/, { timeout: 15_000 });
    await expect(heading).toBeFocused();
    await expect(page).toHaveTitle(/^TSWS-Q-/);

    await priceLineOne(page);
    // Totals follow the typing, before anything is saved.
    await expect(page.getByText("$974.25").first()).toBeVisible();

    await page.goBack();
    await keepEditing(page);
    await expect(heading).toContainText(/^TSWS-Q-/);
    // Asked from a button, staying goes back to that button.
    const jobs = page.getByRole("link", { name: "Jobs", exact: true });
    await jobs.click();
    await keepEditing(page);
    await expect(jobs).toBeFocused();
    await expect(
      page.getByLabel("Description of work / materials").first(),
    ).toHaveValue("Guard rail section");

    await page.goBack();
    await page.getByRole("button", { name: "Leave without saving" }).click();
    await expect(heading).toContainText("Gate latch");
    // The double click made one quote, not two.
    await expect(page.getByRole("link", { name: /^TSWS-Q-/ })).toHaveCount(1);
  });

  test("a half-typed customer or job is not lost silently, and a saved one never asks", async ({
    page,
  }) => {
    await signIn(page);
    const heading = page.locator("h1.admin-title");

    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await page.getByLabel("Job title").fill("Trailer hitch");
    await page.getByRole("link", { name: "Customers" }).click();
    await keepEditing(page);
    await expect(page.getByLabel("Job title")).toHaveValue("Trailer hitch");
    await page.getByLabel("Job title").fill("");
    await startCompanyJob(page, uniqueName("Unsaved"), "Trailer hitch");
    await expect(heading).toContainText("Trailer hitch");
    // Saved, so leaving the new job's page is free.
    await page.getByRole("link", { name: "Customers" }).click();
    await expect(heading).toHaveText("Customers");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    await page.getByLabel("Company name").fill("Half a company");
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await keepEditing(page);
    await expect(heading).toHaveText("Customers");
  });

  test("a half-typed contact is not lost silently, and a saved one never asks", async ({
    page,
  }) => {
    await signIn(page);
    const heading = page.locator("h1.admin-title");
    const company = uniqueName("Contacts");
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, company, "Gate latch");
    await page.getByRole("link", { name: "Customers" }).click();
    await page.getByRole("link", { name: new RegExp(company) }).click();

    const name = page
      .getByRole("form", { name: "Add a contact" })
      .getByLabel("Contact name");
    await name.fill("Priya Shah");
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await keepEditing(page);
    await expect(name).toHaveValue("Priya Shah");

    await page.getByRole("button", { name: "Add contact" }).click();
    await expect(name).toHaveValue("");
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await expect(heading).toHaveText("Jobs");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });

  test("a packing slip refuses a quantity below zero", async ({ page }) => {
    await signIn(page);
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, uniqueName("Slip"), "Bollards");
    await page.getByRole("button", { name: "New packing slip" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^PS-/, {
      timeout: 15_000,
    });
    const row = page.getByRole("group", { name: /item 1/i });
    await row.getByLabel("Description").fill("Bollard");
    await row.getByLabel("Qty").fill("-4");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(row.getByLabel("Qty")).toBeFocused();
    await expect(row.getByLabel("Qty")).toHaveAttribute("aria-invalid", "true");
  });

  test("a form to start with never moves once it shows", async ({ page }) => {
    // Holds back what the server says, so a list can be caught loading.
    let held: (() => void)[] | null = null;
    await page.routeWebSocket(/\/sync$/, (socket) => {
      socket.connectToServer().onMessage((message) => {
        if (held) held.push(() => socket.send(message));
        else socket.send(message);
      });
    });
    await signIn(page);
    const form = page.locator(".adm-split__side");
    // Customers first: the forms after it load that list too.
    for (const list of [
      "Customers",
      "Jobs",
      "Invoices",
      "Packing slips",
      "People",
    ]) {
      held = [];
      await page.getByRole("link", { name: list, exact: true }).click();
      await expect(page.locator("h1.admin-title")).toHaveText(list);
      await expect(page.getByText("Loading…")).toBeAttached();
      await expect(form).toHaveCount(0);

      // Where it is on every frame, from the first one it is on.
      const tops = page.evaluate(async () => {
        const seen = new Set<number>();
        for (let frames = 0; frames < 60; ) {
          await new Promise(requestAnimationFrame);
          const form = document.querySelector(".adm-split__side");
          if (!form) continue;
          seen.add(Math.round(form.getBoundingClientRect().top));
          frames++;
        }
        return [...seen];
      });
      const late: (() => void)[] = held;
      held = null;
      for (const send of late) send();
      expect(await tops, list).toHaveLength(1);
    }
  });

  test("scrolling the page shows the invite's Work type, then its button", async ({
    page,
  }) => {
    await signIn(page);
    await page.getByRole("link", { name: "People", exact: true }).click();
    const form = page.getByRole("form", { name: "Invite someone" });
    await expect(form.getByRole("group", { name: "Work type" })).toBeVisible();
    for (const height of [900, 720]) {
      await page.setViewportSize({ width: 1280, height });
      // What comes fully into sight, uncovered, when only the page scrolls.
      const seen = await form.evaluate((form) => {
        const parts = new Map([
          ["Work type", form.querySelector("fieldset")!],
          ["Send invite", form.querySelector("[type=submit]")!],
        ]);
        const inSight = (part: Element) => {
          const { x, width, top, bottom } = part.getBoundingClientRect();
          return [top + 1, (top + bottom) / 2, bottom - 1].every((y) =>
            part.contains(document.elementFromPoint(x + width / 2, y)),
          );
        };
        const seen: string[] = [];
        const end = document.documentElement.scrollHeight;
        for (let top = 0; top <= end; top += 10) {
          window.scrollTo({ top, behavior: "instant" });
          for (const [name, part] of parts) {
            if (!seen.includes(name) && inSight(part)) seen.push(name);
          }
        }
        return seen;
      });
      expect.soft(seen, `1280x${height}`).toEqual(["Work type", "Send invite"]);
    }
  });

  test("a new person's boxes are evenly spaced in the form to start a job", async ({
    page,
  }) => {
    await signIn(page);
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await jobsLoaded(page);
    const form = page.getByRole("form", { name: "Start a job" });
    await form
      .getByLabel("Company or individual?")
      .selectOption({ label: "An individual" });
    await form
      .getByRole("combobox", { name: "Person", exact: true })
      .selectOption({ label: "Add a new person" });
    await expect(form.getByLabel("Email")).toBeVisible();

    // Person, Name, Address, Email and Phone: the space between each two.
    const gaps = await form.locator(".tsws-field").evaluateAll((fields) => {
      const boxes = fields.slice(-5).map((f) => f.getBoundingClientRect());
      return boxes
        .slice(1)
        .map((box, i) => Math.round(box.top - boxes[i]!.bottom));
    });
    expect(gaps).toEqual([16, 16, 16, 16]);
  });

  test("a half-typed date is refused in the app's own words", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("JobDates");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name);

    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await jobsLoaded(page);
    await page.getByLabel("Job title").fill("Handrail");
    await page
      .getByLabel("Company or individual?")
      .selectOption({ label: "An individual" });
    await page
      .getByRole("combobox", { name: "Person", exact: true })
      .selectOption({ label: name });
    await page.getByRole("button", { name: "Start job" }).click();
    // By keyboard: "Edit job" can land where "Start job" was, and a second
    // click this fast is what the double-click guard drops.
    await page.getByRole("button", { name: "Edit job" }).press("Enter");

    // A month and no more, then Enter. The browser's own bubble must not
    // get there first: the box says what is wrong and is marked invalid.
    const due = page.getByLabel("Due", { exact: true });
    await due.focus();
    // The month's key is still held when Enter goes down, as in quick typing.
    await page.keyboard.down("3");
    await page.keyboard.press("Enter");
    await page.keyboard.up("3");
    await expect(
      page.getByText("Enter a full date, like 03/14/2027."),
    ).toBeVisible();
    await expect(due).toHaveAttribute("aria-invalid", "true");
    await expect(due).toBeFocused();
    await expect(page.getByRole("button", { name: "Save job" })).toBeVisible();
  });

  /** Puts one task of their own in the server's answer. */
  const answerWithTask = (page: Page, task: object) =>
    page.routeWebSocket(/\/sync$/, (socket) => {
      socket.connectToServer().onMessage((message) => {
        const mine = /("clockedIn":(?:true|false),"tasks":)\[\]/;
        const tasks = `$1[${JSON.stringify(task)}]`;
        socket.send(String(message).replace(mine, tasks));
      });
    });

  test("someone with only an optional video gets to it from Profile, by keyboard on a phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await answerWithTask(page, {
      ...{ assignmentId: "made-up", kind: "video", title: "Shop tour" },
      ...{ state: "open", givenAt: Date.UTC(2026, 11, 1), required: false },
      ...{ closedAt: null, closedBy: null, misfit: null, act: null },
      ...{ seconds: 97, secondsLeft: null, askedAgain: null, sent: [] },
    });
    await signIn(page);
    await pickFromAccount(page, "Profile");
    const way = page.getByRole("link", { name: "Optional videos" });
    await expect(page.getByText("1 video.")).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations).toEqual([]);

    await way.press("Enter");
    const heading = page.getByRole("heading", { name: "Optional videos" });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: /^Shop tour/ })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\?screen=task&id=made-up$/);
    await page.goBack();
    await expect(heading).toBeFocused();
    await page.goBack();
    // Anywhere on the card, not only on its title.
    await page.getByText("1 video.").click({ force: true });
    await expect(heading).toBeFocused();
  });

  test("a required task opens from the card and the list, and Back returns to it", async ({
    page,
  }) => {
    // Nobody here has a task, so one is put in the server's answer.
    const task = {
      assignmentId: "made-up",
      kind: "video",
      title: "How do I clock in and out?",
      state: "open",
      givenAt: Date.UTC(2026, 11, 1),
      closedAt: null,
      closedBy: null,
      misfit: null,
      seconds: 97,
      secondsLeft: null,
      askedAgain: null,
      sent: [],
      act: null,
      required: true,
      dueOn: "2099-01-08",
    };
    await answerWithTask(page, task);
    await signIn(page);
    const heading = page.locator("h1.admin-title");
    // Anywhere on the card over the first screen, not only on its title.
    await page.getByText("Until Jan 8, 2099").click({ force: true });
    await expect(heading).toHaveText("Your required tasks");
    const start = page.getByRole("link", {
      name: `Start video: ${task.title}`,
    });

    // Anywhere on the card, not only on the button.
    await page.getByText("Video, 2 minutes").click({ force: true });
    await expect(heading).toHaveText(task.title);
    await expect(page).toHaveURL(/\?screen=task&id=made-up$/);
    await page.goBack();
    await expect(heading).toHaveText("Your required tasks");

    await start.press("Enter");
    await expect(heading).toHaveText(task.title);
    await expect(heading).toBeFocused();
    await page.getByRole("link", { name: "Your required tasks" }).click();
    await expect(heading).toHaveText("Your required tasks");
    await expect(start).toBeVisible();
  });

  test("a new proposal starts with the shop's terms, and prints its own copy", async ({
    page,
  }) => {
    await signIn(page);
    await pickFromAccount(page, "Settings");
    await expect(
      page.getByRole("heading", { name: "Settings", level: 1 }),
    ).toBeFocused();
    const late = page.getByLabel("Late payment");
    const first = `Work stops when a bill is late ${uniqueName("A")}.`;
    await late.fill(first, { timeout: 15_000 });
    await page.getByLabel("Days to pay").fill("21");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();

    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, uniqueName("Harbor"), "Mooring frame");
    await page.getByRole("button", { name: "New proposal" }).click();
    await expect(late).toHaveValue(first, { timeout: 15_000 });
    const proposal = page.url();
    await priceLineOne(page);
    await page.getByRole("button", { name: "Add milestone" }).click();
    await expect(page.getByLabel("Days to pay")).toHaveValue("21");
    await page.getByLabel("Name", { exact: true }).fill("All of it");
    await page.getByLabel("Share (%)").fill("100");
    await page.getByLabel("When it is due").fill("When it is done");
    await saveChanges(page);

    // The defaults change, and this proposal does not.
    await pickFromAccount(page, "Settings");
    await late.fill("Something else.", { timeout: 15_000 });
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "History", exact: true })
        .getByRole("listitem")
        .first(),
    ).toContainText("Default terms changed");

    // A full box takes no more, and the cursor stays where the person types.
    const other = page.getByLabel("Other terms");
    await other.fill("a".repeat(1000));
    await other.evaluate((box: HTMLTextAreaElement) =>
      box.setSelectionRange(3, 3),
    );
    await other.press("b");
    await expect(page.getByText(/^This box is full/)).toBeVisible();
    expect(
      await other.evaluate((box: HTMLTextAreaElement) => box.selectionStart),
    ).toBe(3);
    await other.fill("");
    await page.goto(proposal);
    await expect(late).toHaveValue(first, { timeout: 20_000 });
    const boxes = await downloadedText(page, /^TSWS-P-\d{6}(-\d+)?\.pdf$/);
    expect(boxes).toMatch(/PROPOSAL #/);
    expect(boxes).toMatch(/PAYMENT SCHEDULE[\s\S]*All of it[\s\S]*\$974\.25/);
    expect(boxes).toContain("Late payment");

    // Own terms take the place of the boxes, never of the payment schedule.
    await page.getByText("Write my own terms", { exact: true }).click();
    await page.getByLabel("Your terms").fill("We shake hands on it.");
    const own = await downloadedText(page, /^TSWS-P-/);
    expect(own).toMatch(/PAYMENT SCHEDULE[\s\S]*All of it[\s\S]*\$974\.25/);
    expect(own).toContain("We shake hands on it.");
    expect(own).not.toContain("Late payment");
  });

  test("a proposal is sent once its milestones add up, and wins the job", async ({
    page,
  }) => {
    await signIn(page);
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, uniqueName("Harbor"), "Dock rail");
    await page.getByRole("button", { name: "New proposal" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(
      /^TSWS-P-\d{6}/,
      { timeout: 15_000 },
    );
    await expect(page.getByLabel("Valid until")).toHaveValue("");
    await priceLineOne(page);

    // Two milestones, the second added and moved up with the keyboard alone.
    const milestone = (n: number) =>
      page.getByRole("group", { name: `Milestone ${n}`, exact: true });
    const add = page.getByRole("button", { name: "Add milestone" });
    await add.click();
    await milestone(1).getByLabel("Name").fill("Final");
    await milestone(1).getByLabel("Share (%)").fill("60");
    await milestone(1).getByLabel("When it is due").fill("When it is done");
    await add.focus();
    await page.keyboard.press("Enter");
    await milestone(2).getByLabel("Name").fill("Deposit");
    await milestone(2).getByLabel("Share (%)").fill("33.33");
    await milestone(2).getByLabel("When it is due").fill("On acceptance");
    await page.getByRole("button", { name: "Move milestone 2 up" }).focus();
    await page.keyboard.press("Enter");
    await expect(milestone(1).getByLabel("Name")).toHaveValue("Deposit");
    await expect(milestone(1).getByText("$324.72")).toBeVisible();

    // A draft saves as it is, but the customer does not get it like that.
    await saveChanges(page);
    const status = page.getByLabel("Status", { exact: true });
    const updateStatus = page.getByRole("button", { name: "Update status" });
    const wrong =
      "Milestones add up to 93.33%. They must add up to 100%. Add 6.67%.";
    await status.selectOption("sent");
    await updateStatus.click();
    const share = milestone(2).getByLabel("Share (%)");
    await expect(share).toBeFocused();
    await expect(share).toHaveAccessibleDescription(
      `Before you can send this: ${wrong}`,
    );

    // Put right, it saves and is sent in one press.
    await share.fill("66.67");
    await expect(milestone(2).getByText("$649.53")).toBeVisible();
    await updateStatus.click();
    await expect(page.getByText("Status is now Sent.")).toBeVisible({
      timeout: 15_000,
    });
    await status.selectOption("accepted");
    await updateStatus.click();
    await expect(page.getByText("Status is now Accepted.")).toBeVisible({
      timeout: 15_000,
    });

    await page.reload();
    await expect(milestone(2).getByLabel("Share (%)")).toHaveValue("66.67", {
      timeout: 20_000,
    });

    // Going back asks why, and the proposal's own history keeps the answer.
    await status.selectOption("sent");
    await updateStatus.click();
    const why = page.getByRole("dialog");
    await why.getByLabel("Reason").fill("They have not signed yet");
    await why.getByRole("button", { name: "Set to Sent" }).click();
    await expect(page.getByText("Status is now Sent.")).toBeVisible();
    const lines = page
      .getByRole("region", { name: "History", exact: true })
      .getByRole("listitem");
    await expect(lines).toHaveCount(3);
    await expect(lines.first()).toContainText(
      "Reason: They have not signed yet",
    );
    // So does a new price for something the customer already has.
    await page
      .getByRole("group", { name: "Line item 1" })
      .getByLabel("Rate")
      .fill("500.00");
    await saveChanges(page);
    await expect(lines.first()).toContainText(
      /^Total \$974\.25.*to \$1,082\.50/,
    );

    await page.getByRole("link", { name: "Dock rail" }).click();
    await expect(page.getByText("Won", { exact: true })).toBeVisible();
  });

  test("an accepted proposal is billed by milestone, which locks its price until that is void", async ({
    page,
  }) => {
    await signIn(page);
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, uniqueName("Quay"), "Boat lift");
    await page.getByRole("button", { name: "New proposal" }).click();
    const title = page.locator("h1.admin-title");
    await expect(title).toContainText(/^TSWS-P-\d{6}/, { timeout: 15_000 });
    const proposal = (await title.innerText()).trim();
    await priceLineOne(page);
    const milestone = (n: number) =>
      page.getByRole("group", { name: `Milestone ${n}`, exact: true });
    for (const [i, [name, share]] of [
      ["Deposit", "33.33"],
      ["Lift hung", "66.67"],
    ].entries()) {
      await page.getByRole("button", { name: "Add milestone" }).click();
      await milestone(i + 1)
        .getByLabel("Name")
        .fill(name!);
      await milestone(i + 1)
        .getByLabel("Share (%)")
        .fill(share!);
      await milestone(i + 1)
        .getByLabel("When it is due")
        .fill("On the day");
    }
    const status = page.getByLabel("Status", { exact: true });
    const setStatus = async (value: string, label: string) => {
      await status.selectOption(value);
      await page.getByRole("button", { name: "Update status" }).click();
      await expect(page.getByText(`Status is now ${label}.`)).toBeVisible({
        timeout: 15_000,
      });
    };
    const bill = page.getByRole("button", { name: "Invoice this: Deposit" });
    await expect(bill).toHaveCount(0);
    await setStatus("accepted", "Accepted");

    // An invoice for its share to the cent, with nothing on it to change.
    await bill.click();
    await expect(page.getByLabel("Due date")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/^Milestone: Deposit, from/)).toBeVisible();
    await expect(
      page.locator(".admin-total-row", { hasText: "Balance due" }),
    ).toContainText("$324.72");
    await expect(page.getByLabel("Rate")).toHaveCount(0);
    const invoice = (await title.innerText()).trim();

    // A draft takes the milestone and locks the price, but is not billed yet.
    await page.getByRole("link", { name: proposal }).click();
    const billing = page.getByRole("region", { name: "Billing" });
    const figure = (label: string) =>
      billing.locator(".admin-total-row", { hasText: label });
    await expect(figure("Billed, not paid (0%)")).toContainText("$0.00");
    await expect(figure("Left to bill")).toContainText("$974.25");
    await expect(
      billing.getByText("1 draft invoice for $324.72 not counted until sent."),
    ).toBeVisible();
    await expect(
      page.getByText(/^A milestone has an invoice, so/),
    ).toBeVisible();
    // There is no other status to pick.
    await expect(
      page.getByRole("button", { name: "Update status" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Rate")).toHaveCount(0);

    await milestone(1).getByRole("link", { name: invoice }).click();
    await setStatus("paid", "Paid");
    await page.getByRole("link", { name: proposal }).click();
    await expect(figure("Paid (33%)")).toContainText("$324.72");
    await expect(figure("Billed, not paid (0%)")).toContainText("$0.00");
    await expect(figure("Left to bill (67%)")).toContainText("$649.53");
    await expect(milestone(1).getByText("paid")).toBeVisible();
    await expect(
      page.getByText(/milestones and terms are locked/),
    ).toBeVisible();
    await expect(page.getByLabel("Rate")).toHaveCount(0);

    // Two columns become one, and what is left to press is big enough.
    await page.setViewportSize({ width: 320, height: 640 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    for (const target of [
      page.getByRole("button", { name: "Invoice this: Lift hung" }),
      milestone(1).getByRole("link", { name: invoice }),
    ]) {
      expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);

    // Voided, it frees the milestone and the price.
    await milestone(1).getByRole("link", { name: invoice }).click();
    await expect(page.getByLabel("Due date")).toBeVisible({ timeout: 15_000 });
    // The way back is one line, and big enough to press too.
    const back = page.getByRole("link", { name: proposal });
    expect((await back.boundingBox())!.height).toBe(44);
    await status.selectOption("void");
    await page.getByRole("button", { name: "Update status" }).click();
    const why = page.getByRole("dialog");
    await why.getByLabel("Reason").fill("Billed too early");
    await why.getByRole("button", { name: "Void invoice" }).click();
    await expect(page.getByText(/^This invoice is void/)).toBeVisible();
    await page.getByRole("link", { name: proposal }).click();
    await expect(page.getByLabel("Rate")).toBeEditable();
    await expect(bill).toBeVisible();
    await expect(figure("Left to bill")).toContainText("$974.25");
  });
});

test.describe("resources", () => {
  test("a video is added, shared with managers only, played in parts and deleted for good", async ({
    page,
    context,
    browser,
    request,
  }) => {
    await signIn(page);
    await page.getByRole("link", { name: "Resources", exact: true }).click();
    await page.getByRole("button", { name: "Add resource" }).click();
    const name = uniqueName("How do I weld a gate?");
    const video = Buffer.alloc(300_000, "tidwell");
    await page.getByRole("textbox", { name: "Name" }).fill(name);
    await page.getByLabel("Topic").selectOption("Jobs and quotes");
    await page.getByLabel("Video file").setInputFiles({
      name: "gate.mp4",
      mimeType: "video/mp4",
      buffer: video,
    });
    await page.getByLabel("Captions file").setInputFiles({
      name: "gate.vtt",
      mimeType: "",
      buffer: Buffer.from("WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n"),
    });
    await page.getByText("Managers", { exact: true }).click();
    await expect(
      page.getByRole("checkbox", { name: "Managers", exact: true }),
    ).toBeChecked();
    const asked = page.waitForRequest(/\/resources\/[^/]+\/file\?/);
    await page.getByRole("button", { name: "Add resource" }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible({
      timeout: 20_000,
    });
    const link = page.url();
    const address = (await asked).url();

    // A phone's player asks for a video in parts, and plays nothing without.
    const part = await page.request.get(address, {
      headers: { Range: "bytes=7-13" },
    });
    expect(part.status()).toBe(206);
    expect(part.headers()["content-range"]).toBe("bytes 7-13/300000");
    expect(await part.text()).toBe("tidwell");
    const captions = await page.request.get(
      address.replace("/file?", "/captions?"),
    );
    expect(await captions.text()).toContain("Hello");
    // The address alone opens nothing.
    expect((await request.get(address)).status()).toBe(404);

    const manager = await addStaff(context, "manager");
    const theirs = await (await browser.newContext()).newPage();
    await theirs.goto(ADMIN_URL);
    await theirs.getByLabel("Email").fill(manager.email);
    await theirs.getByLabel("Password").fill(manager.password);
    await theirs.getByRole("button", { name: "Sign in" }).click();
    await theirs.getByRole("link", { name: "Resources", exact: true }).click();
    await expect(theirs.getByRole("link", { name })).toBeVisible();
    await expect(
      theirs.getByRole("button", { name: "Add resource" }),
    ).toHaveCount(0);
    const theirAsk = theirs.waitForRequest(/\/resources\/[^/]+\/file\?/);
    await theirs.getByRole("link", { name }).click();
    await expect(theirs.getByRole("heading", { name })).toBeVisible();
    const theirAddress = (await theirAsk).url();
    expect((await theirs.request.get(theirAddress)).status()).toBe(200);

    // Taken off the managers, it closes while they look at it.
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByText("Managers", { exact: true }).click();
    await expect(
      page.getByRole("checkbox", { name: "Managers", exact: true }),
    ).not.toBeChecked();
    // The manager has no name, so the form lists a long email, and repeats it
    // in the line below once picked. Both have to wrap.
    const person = page.getByText(manager.email).first();
    await person.click();
    await expect(page.getByText(/can see this, plus/)).toContainText(
      manager.email,
    );
    const wide = page.viewportSize();
    await page.setViewportSize({ width: 320, height: 700 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    if (wide) await page.setViewportSize(wide);
    await person.click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(
      page.getByText("Only people who can manage resources", { exact: true }),
    ).toBeVisible();
    await expect(theirs.getByRole("heading", { name })).toHaveCount(0);
    await theirs.goto(link);
    await expect(
      theirs.getByRole("link", { name: "Jobs", exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(theirs.getByRole("heading", { name })).toHaveCount(0);
    expect((await theirs.request.get(theirAddress)).status()).toBe(404);
    await theirs.context().close();

    await page.getByRole("button", { name: "Delete resource" }).click();
    const gone = page.getByRole("button", { name: "Delete permanently" });
    await expect(gone).toHaveAttribute("aria-disabled", "true");
    await page
      .getByLabel("Type the resource's name to delete it")
      .fill(name.toLowerCase());
    await gone.click();
    await expect(page.getByText(`“${name}” was deleted.`)).toBeVisible();
    await expect(page.getByRole("link", { name })).toHaveCount(0);
    expect((await page.request.get(address)).status()).toBe(404);
  });
});

test.describe("a person's required tasks", () => {
  test("HR opens a person and sees an open and an ended one", async ({
    page,
    context,
  }) => {
    const hr = await addStaff(context, "hr");
    const name = uniqueName("Eli Example");
    convexRun("auth:createAdminUser", {
      email: `e2e-tasks-${Date.now()}@tidwellwelding.test`,
      role: "employee",
      name,
    });
    // No video here is ready to be given, so two are put in the server's own
    // answer.
    const open = {
      assignmentId: "open",
      taskId: "open",
      kind: "video",
      title: "How do I clock in and out?",
      state: "open",
      givenAt: Date.UTC(2026, 11, 1, 18),
      givenBy: "Hana Example",
      closedAt: null,
      closedBy: null,
      misfit: null,
      edition: null,
    };
    const ended = {
      ...open,
      assignmentId: "ended",
      title: "Shop tour",
      state: "done",
      closedAt: Date.UTC(2026, 11, 2, 14, 10),
    };
    await page.routeWebSocket(/\/sync$/, (socket) => {
      socket.connectToServer().onMessage((message) => {
        socket.send(
          String(message).replace(
            '"canGive":true,"tasks":[]',
            `"canGive":true,"tasks":${JSON.stringify([ended, open])}`,
          ),
        );
      });
    });

    await page.goto(ADMIN_URL);
    await page.getByLabel("Email").fill(hr.email);
    await page.getByLabel("Password").fill(hr.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("link", { name: "People", exact: true }).click();
    await page.getByRole("link", { name }).click();

    const card = page.getByRole("region", { name: "Required tasks" });
    await expect(card.getByText("1 of 2 closed.")).toBeVisible();
    await expect(card.getByRole("listitem")).toHaveText([
      /How do I clock in and out\?.*Given Dec 1, 2026 by Hana Example.*To do/,
      /Shop tour.*Finished Dec 2, 2026, 8:10\sAM.*Done, watched here/,
    ]);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations).toEqual([]);
  });
});

test.describe("inviting someone", () => {
  test("sends the invite, lists the person and empties the form", async ({
    page,
  }) => {
    await signIn(page);
    const invited = uniqueName("Invited");
    await page.getByRole("link", { name: "People", exact: true }).click();
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await name.fill(invited);
    await page
      .getByRole("textbox", { name: "Email", exact: true })
      .fill(`${invited.replace(" ", "-").toLowerCase()}@tidwellwelding.test`);
    await page
      .getByRole("combobox", { name: "Role", exact: true })
      .selectOption({ label: "Employee" });
    await page.getByRole("button", { name: "Send invite" }).click();
    await expect(
      page.getByRole("link", { name: new RegExp(invited) }),
    ).toBeVisible({ timeout: 15_000 });
    // The list shows them before the email is on its way.
    await expect(name).toHaveValue("", { timeout: 15_000 });
  });
});

test("a long name and email address fit in the question about an account", async ({
  page,
}) => {
  const name = `${"Longname".repeat(8)}${Date.now()}`;
  const email = `${"long-address".repeat(4)}-${Date.now()}@tidwellwelding.test`;
  const id = convexRun("auth:createAdminUser", {
    email,
    role: "employee",
    name,
  });
  await signIn(page);
  await page.goto(`${ADMIN_URL}?screen=people&id=${id}`);
  const panel = page.getByRole("complementary", { name: "Account actions" });
  const press = (button: string) =>
    panel.getByRole("button", { name: button }).click();
  await press("Deactivate");
  await expect(
    panel.getByRole("heading", { name: "Deactivate" }),
  ).toBeFocused();
  await press("Deactivate");
  await press("Reactivate");
  const question = panel.locator("form");
  await expect(question).toContainText(email);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    // Nothing is cut off at the panel's edge, nor makes the page wider.
    await expect
      .poll(() =>
        question.evaluate((form) =>
          [...form.children, document.documentElement]
            .filter((part) => part.scrollWidth > part.clientWidth)
            .map((part) => part.tagName),
        ),
      )
      .toEqual([]);
  }
});

test("what came of it is in view at the end of a long account panel", async ({
  page,
  context,
}) => {
  const name = `${"Longname".repeat(8)}${Date.now()}`;
  const { userId } = await addStaff(context, "owner", name);
  await page.setViewportSize({ width: 1280, height: 720 });
  await signIn(page);
  await page.goto(`${ADMIN_URL}?screen=people&id=${userId}`);
  const panel = page.getByRole("complementary", { name: "Account actions" });
  const press = (button: string) =>
    panel.getByRole("button", { name: button }).click();
  const confirm = async (button: string) => {
    await press(button);
    await panel.getByLabel("Your own password").fill(credentials().password);
    await press(button);
  };
  const inView = async (role: "status" | "alert", says: string) => {
    const said = panel.getByRole(role).filter({ hasText: says });
    await expect(said).toBeVisible();
    // Browsers scroll to whole pixels, so a part of one can stay hidden.
    await expect(said).toBeInViewport({ ratio: 0.98 });
  };
  // Zoomed in and on a phone, the panel is too long even without the question.
  for (const [width, height] of [
    [1280, 200],
    [1280, 320],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    // The list's update moves the message too, so it is waited for.
    await confirm("Deactivate");
    await expect(panel).toContainText("Account deactivated.");
    await inView("status", "signed out");
    await confirm("Reactivate");
    await expect(panel).toContainText("The link works until");
    await inView("status", "Account reactivated.");
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  // Turning it on just sent a link, so the server refuses another one now.
  await confirm("Send reset");
  await inView("alert", "Not sent: there is a limit");
});

test.describe("time clock", () => {
  // The site's Permissions-Policy header names geolocation. If it ever stopped
  // allowing this origin, punches would still work but lose their place.
  test("a clock in keeps its location under the site's security headers", async ({
    page,
    context,
    browser,
  }) => {
    const worker = uniqueName("Located");
    const { email, password } = await addStaff(context, "manager", worker);
    const phone = await browser.newContext({
      permissions: ["geolocation"],
      geolocation: { latitude: 32.5, longitude: -97.5, accuracy: 12 },
    });
    const theirs = await phone.newPage();
    const response = await theirs.goto(ADMIN_URL);
    expect(response?.headers()).toMatchObject({
      "permissions-policy": expect.stringContaining("geolocation=(self)"),
      "x-frame-options": "SAMEORIGIN",
    });
    await theirs.getByLabel("Email").fill(email);
    await theirs.getByLabel("Password").fill(password);
    await theirs.getByRole("button", { name: "Sign in" }).click();
    await theirs.getByRole("link", { name: "Time", exact: true }).click();
    await theirs.getByRole("button", { name: "Clock in", exact: true }).click();
    await expect(theirs.getByText(/^Clocked in since/)).toBeVisible();

    // Nobody sees their own punches on the timesheets, so the owner looks.
    await signIn(page);
    await page.getByRole("link", { name: "Time", exact: true }).click();
    await page.getByRole("button", { name: new RegExp(worker) }).click();
    await expect(
      page
        .getByRole("region", { name: "Week detail" })
        .getByRole("link", { name: /^Map \(±12 m\), clock in/ }),
    ).toHaveAttribute("href", /q=32\.50000,-97\.50000$/, { timeout: 15_000 });
    await phone.close();
  });

  test("hours are added, billed to a job and removed, each with a reason", async ({
    page,
  }) => {
    await signIn(page);
    // Its own person and job: CI's stack has no demo staff.
    const worker = uniqueName("Welder");
    const email = `${worker.replace(" ", "-").toLowerCase()}@tidwellwelding.test`;
    convexRun("auth:createAdminUser", {
      email,
      role: "employee",
      name: worker,
    });
    const title = uniqueName("Stair");
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await startCompanyJob(page, uniqueName("Hours"), title);
    // Hours go only on a job the person has been on.
    await page.getByLabel("Add to crew").selectOption({ label: worker });
    await page.getByRole("button", { name: "Assign", exact: true }).click();
    await expect(
      page
        .getByRole("region", { name: "Crew" })
        .getByText(worker, { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await page.getByRole("link", { name: "Time", exact: true }).click();
    await page.getByRole("button", { name: "Previous week" }).click();
    await page.getByRole("button", { name: "Previous week" }).click();
    await page.getByRole("button", { name: new RegExp(worker) }).click();
    const sheet = page.getByRole("region", { name: "Week detail" });
    await sheet.getByRole("button", { name: "Add hours" }).click();

    const { year, month, day } = shopWallTime(
      shopWeekStart(shopWeekStart(Date.now()) - 7.5 * 86_400_000) +
        5.5 * 86_400_000,
    );
    const two = (n: number) => String(n).padStart(2, "0");
    const saturday = `${year}-${two(month)}-${two(day)}`;
    await sheet
      .getByRole("textbox", { name: "Start", exact: true })
      .fill(`${saturday}T08:00`);
    await sheet
      .getByRole("textbox", { name: "End", exact: true })
      .fill(`${saturday}T10:30`);
    const job = sheet.getByRole("option", { name: new RegExp(title) });
    await sheet
      .getByLabel("Worked on")
      .selectOption((await job.getAttribute("value")) ?? "");
    // Its own words each run, so an earlier run's trail can't pass for this one.
    const added = `Phone was dead ${Date.now()}`;
    const removed = `Wrong person ${Date.now()}`;
    // No reason, no change.
    const save = sheet.getByRole("button", { name: "Add hours" });
    // By keyboard both times: this button opened where the last one was, and a
    // second click this fast is what the double-click guard drops.
    await save.press("Enter");
    await expect(sheet.getByText("Enter a reason.")).toBeVisible();
    await sheet.getByLabel("Reason for adding hours").fill(added);
    await save.press("Enter");
    const trail = (reason: string) =>
      sheet.getByRole("listitem").filter({ hasText: `Reason: ${reason}` });
    await expect(trail(added)).toContainText("Added Sat", { timeout: 15_000 });

    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axe.violations).toEqual([]);

    await sheet
      .getByRole("listitem")
      .filter({ hasText: "8:00 AM" })
      .getByRole("button", { name: /^Edit / })
      .click();
    await sheet.getByLabel("Reason for the change").fill(removed);
    await sheet.getByRole("button", { name: "Remove these hours" }).click();
    await expect(
      sheet.getByRole("group", { name: new RegExp(`Remove .*${worker}`) }),
    ).toBeVisible();
    await sheet.getByRole("button", { name: "Yes, remove" }).click();
    await expect(trail(removed)).toContainText("Removed Sat", {
      timeout: 15_000,
    });
  });
});

test.describe("the account menu in the sidebar", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  const card = (page: Page) => page.locator("#adm-account");
  const heading = (page: Page) => page.locator("h1.admin-title");
  const sections = (page: Page) =>
    page.getByRole("navigation", { name: "Sections" });
  const box = async (part: Locator) => {
    const { x, y, width, height } = (await part.boundingBox())!;
    return { x, y, width, height, bottom: y + height };
  };

  test("one button at the foot opens it, wherever it is pressed", async ({
    page,
  }) => {
    await signIn(page);
    const account = accountButton(page);
    const out = page.getByRole("button", { name: "Sign out" });
    // This owner was made without a name.
    await expect(account).toHaveAccessibleName("Account No name yet Owner");
    await expect(out).toHaveCount(0);
    await expect(sections(page).getByText("Admin")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
    await expect(sections(page).getByRole("link").last()).toHaveText(
      "Resources",
    );

    for (const [width, colorScheme] of [
      [1440, "light"],
      [1440, "dark"],
      [900, "light"],
      [900, "dark"],
    ] as const) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 900 });
      expect(await box(account)).toMatchObject({ width: 231, height: 44 });
      const overview = sections(page).getByRole("link", { name: "Overview" });
      expect((await box(overview)).height).toBe(40);

      for (const part of [
        ".adm-face",
        ".adm-account__name",
        ".adm-account__gear",
      ]) {
        await account.locator(part).click();
        await expect(out).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(card(page)).toHaveCount(0);
        await expect(account).toBeFocused();
      }

      // Tab goes on from the button through the rows, and skips the page.
      await account.press("Enter");
      const profile = card(page).getByRole("link", { name: "Profile" });
      const settings = card(page).getByRole("link", { name: "Settings" });
      await expect(profile).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(settings).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(out).toBeFocused();
      for (const row of await card(page).locator(".adm-nav__item").all())
        expect((await box(row)).height).toBeGreaterThanOrEqual(44);

      // The sections behind it do not show through.
      const covered = await card(page).evaluate((menu) => {
        const { left, top, width, height } = menu.getBoundingClientRect();
        return Array.from({ length: 200 }, (_, i) =>
          document.elementFromPoint(
            left + width * (((i % 10) + 0.5) / 10),
            top + height * ((Math.floor(i / 10) + 0.5) / 20),
          ),
        ).every((el) => menu.contains(el));
      });
      expect(covered).toBe(true);

      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations, `${width} ${colorScheme}`).toEqual([]);
      await account.click();
      await expect(card(page)).toHaveCount(0);
      await expect(account).toBeFocused();
    }
  });

  test("a press beside it only closes it, and a section takes one press", async ({
    page,
  }) => {
    await signIn(page);
    await sections(page).getByRole("link", { name: "People" }).click();
    await expect(heading(page)).toHaveText("People");
    const account = accountButton(page);

    // On a person in the list, on the page's very top, and on the shop's name.
    const person = page.getByRole("main").getByRole("link").first();
    await expect(person).toBeVisible({ timeout: 15_000 });
    const target = await box(person);
    const shop = await box(page.locator(".adm-ws"));
    for (const [x, y] of [
      [target.x + target.width / 2, target.y + target.height / 2],
      [700, 5],
      [shop.x + 100, shop.y + 10],
    ] as const) {
      await account.click();
      await expect(card(page)).toBeVisible();
      await page.mouse.click(x, y);
      await expect(card(page)).toHaveCount(0);
      await expect(account).toBeFocused();
      await expect(heading(page)).toHaveText("People");
    }

    await account.click();
    await sections(page).getByRole("link", { name: "Jobs" }).click();
    await expect(heading(page)).toHaveText("Jobs");
    await expect(heading(page)).toBeFocused();
    await expect(card(page)).toHaveCount(0);

    await account.click();
    await page.goBack();
    await expect(heading(page)).toHaveText("People");
    await expect(card(page)).toHaveCount(0);
    await expect(heading(page)).toBeFocused();

    // Either page is marked on the button and in the menu, and no section is.
    const mark = () =>
      account.evaluate((el) => getComputedStyle(el, "::after").width);
    expect(await mark()).toBe("auto");
    for (const name of ["Profile", "Settings"] as const) {
      await pickFromAccount(page, name);
      await expect(heading(page)).toHaveText(name);
      await expect(heading(page)).toBeFocused();
      expect(await mark()).toBe("2px");
      await expect(page.locator('nav [aria-current="page"]')).toHaveCount(0);
      await account.click();
      const row = card(page).getByRole("link", { name });
      await expect(row).toHaveAttribute("aria-current", "page");
      await expect(row).toBeFocused();
      await page.keyboard.press("Escape");
    }
  });

  test("Tab closes it on a section, from either end", async ({ page }) => {
    await signIn(page);
    const account = accountButton(page);
    const links = sections(page).getByRole("link");

    await account.press("Enter");
    await expect(card(page).getByRole("link").first()).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(account).toBeFocused();
    await expect(card(page)).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(links.last()).toBeFocused();
    await expect(card(page)).toHaveCount(0);

    // Past the last row, Tab leaves the page and comes in again at its start.
    await account.press("Enter");
    const out = card(page).getByRole("button", { name: "Sign out" });
    await out.focus();
    await expect(async () => {
      await page.keyboard.press("Tab");
      await expect(links.first()).toBeFocused({ timeout: 250 });
    }).toPass({ timeout: 5_000 });
    await expect(card(page)).toHaveCount(0);
  });

  test("the page stays where it is when it opens and closes", async ({
    page,
  }) => {
    await signIn(page);
    const account = accountButton(page);
    const { x, y, width, height } = await box(account);
    const press = () => page.mouse.click(x + width / 2, y + height / 2);
    const at = () => page.evaluate(() => window.scrollY);

    for (const from of [0, 200]) {
      for (const [how, open, close] of [
        ["mouse", press, press],
        ["mouse, beside it", press, () => page.mouse.click(700, 5)],
        ["Enter", () => page.keyboard.press("Enter"), null],
        ["Space", () => page.keyboard.press("Space"), null],
      ] as const) {
        // Nothing here may scroll by itself, as a locator's click would.
        await account.evaluate(
          (button, [top, keys]) => {
            if (keys) button.focus({ preventScroll: true });
            else button.blur();
            window.scrollTo(0, top as number);
          },
          [from, close === null] as const,
        );
        await expect.poll(at).toBe(from);
        await open();
        await expect(card(page).getByRole("link").first()).toBeFocused();
        expect(await at(), `${how}, open`).toBe(from);
        await (close ?? (() => page.keyboard.press("Escape")))();
        await expect(card(page)).toHaveCount(0);
        await expect(account).toBeFocused();
        expect(await at(), `${how}, closed`).toBe(from);
      }
    }
  });

  test("a short window keeps the button and the whole menu in view", async ({
    page,
  }) => {
    await signIn(page);
    const last = sections(page).getByRole("link", { name: "Resources" });
    for (const height of [480, 320]) {
      await page.setViewportSize({ width: 932, height });
      await last.focus();
      await expect(last).toBeInViewport({ ratio: 1 });
      expect((await box(last)).bottom).toBeLessThanOrEqual(
        (await box(accountButton(page))).y,
      );
      await expect(accountButton(page)).toBeInViewport({ ratio: 1 });
      await accountButton(page).click();
      expect((await box(card(page))).y).toBeGreaterThanOrEqual(8);
      const out = card(page).getByRole("button", { name: "Sign out" });
      await expect(out).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await expect(accountButton(page)).toBeFocused();
      // The page did not move to make room under the button.
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    }
    // With no room for that, all of the sidebar scrolls to the button.
    await page.setViewportSize({ width: 932, height: 200 });
    await last.focus();
    await accountButton(page).focus();
    await expect(accountButton(page)).toBeInViewport({ ratio: 1 });
  });

  test("a no to losing changes gives the focus back", async ({ page }) => {
    await signIn(page);
    await sections(page).getByRole("link", { name: "Customers" }).click();
    const company = page.getByLabel("Company name");
    await company.fill("Half typed");
    const jobs = sections(page).getByRole("link", { name: "Jobs" });
    for (const [part, back] of [
      [card(page).getByText("Profile"), accountButton(page)],
      [card(page).getByText("Settings"), accountButton(page)],
      [card(page).getByText("Sign out"), accountButton(page)],
      [jobs, jobs],
    ] as const) {
      await accountButton(page).click();
      await part.click();
      await keepEditing(page);
      await expect(card(page)).toHaveCount(0);
      await expect(back).toBeFocused();
      await expect(company).toHaveValue("Half typed");
    }
  });

  test("a manager has no Settings in it, and a long name gets three lines", async ({
    page,
    context,
  }) => {
    const long = `Maximiliana ${"Testerman-Longfellow ".repeat(5)}`
      .slice(0, 100)
      .trim();
    const { email, password } = await addStaff(context, "manager", long);
    await page.goto(ADMIN_URL);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    const account = accountButton(page);
    await expect(account).toHaveAccessibleName(`Account MT ${long} Manager`, {
      timeout: 20_000,
    });
    const results = await new AxeBuilder({ page })
      .options({ rules: { "label-content-name-mismatch": { enabled: true } } })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);

    // Three lines of the name, then dots, with the face and gear by the first.
    const parts = async () => {
      const button = await box(account);
      const middle = async (part: string) => {
        const { y, height } = await box(account.locator(part));
        return Math.round(y + height / 2 - button.y);
      };
      return {
        height: Math.round(button.height),
        face: await middle(".adm-face"),
        gear: await middle(".adm-account__gear"),
      };
    };
    const tall = await parts();
    expect(tall.height).toBeGreaterThan(70);
    expect(tall.height).toBeLessThanOrEqual(78);
    expect(tall).toMatchObject({ face: 22, gear: 22 });

    // All of it is in the menu.
    await account.click();
    const name = card(page).getByText(long, { exact: true });
    await expect(name).toBeInViewport({ ratio: 1 });
    expect(await name.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(
      0,
    );
    const rows = card(page).getByRole("link");
    await expect(rows).toHaveText(["Profile"]);
    await expect(rows).toBeFocused();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  /** On a phone the sections sit in a drawer behind the menu button. */
  const openSection = async (page: Page, name: string) => {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("link", { name, exact: true }).click();
  };

  test("the menu opens the sections and closes again", async ({ page }) => {
    await signIn(page);
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    const customers = page.getByRole("link", {
      name: "Customers",
      exact: true,
    });

    await expect(customers).toBeHidden();
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(customers).toBeVisible();

    // Escape closes it and hands focus back to the menu button.
    await page.keyboard.press("Escape");
    await expect(customers).toBeHidden();
    await expect(menu).toBeFocused();

    // Picking a section goes there and closes the drawer.
    await menu.click();
    await customers.click();
    await expect(
      page.getByRole("heading", { name: "Customers" }),
    ).toBeVisible();
    await expect(customers).toBeHidden();
  });

  test("the account menu has what left the bar and the drawer", async ({
    page,
  }) => {
    await signIn(page);
    const account = page.getByRole("button", { name: "Account", exact: true });
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    const card = page.locator("#adm-account");
    const out = page.getByRole("button", { name: "Sign out" });
    const profile = page.getByRole("link", { name: "Profile", exact: true });
    const settings = page.getByRole("link", { name: "Settings", exact: true });
    const heading = page.locator("h1.admin-title");

    for (const [width, colorScheme] of [
      [390, "light"],
      [390, "dark"],
      [320, "light"],
      [320, "dark"],
    ] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 844 });
      await expect(out).toHaveCount(0);
      const button = (await account.boundingBox())!;
      expect([button.width, button.height]).toEqual([44, 44]);

      await menu.click();
      await expect(page.getByRole("link", { name: "Time" })).toBeVisible();
      await expect(settings).toHaveCount(0);
      await expect(page.getByText("Admin", { exact: true })).toBeHidden();

      // One closes the other. In the menu, Tab goes through what it shows.
      await account.click();
      await expect(menu).toHaveAttribute("aria-expanded", "false");
      await expect(profile).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(settings).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(out).toBeFocused();
      const box = (await card.boundingBox())!;
      expect(box.width).toBe(288);
      expect(width - box.x - box.width).toBe(8);
      for (const row of await card.locator(".adm-nav__item").all())
        expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);

      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations, `${width} ${colorScheme}`).toEqual([]);

      // The shop's name does nothing here. Then beside the card, on the page
      // behind it, which stays where it was.
      await page.locator(".adm-ws").click();
      await expect(card).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 200));
      await page.mouse.click(10, 700);
      await expect(card).toHaveCount(0);
      await expect(account).toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(200);
    }

    await account.click();
    await settings.click();
    await expect(heading).toHaveText("Settings");
    await expect(heading).toBeFocused();
    // The drawer starts on a section it shows, although this page is in none.
    await menu.click();
    await expect(page.getByRole("link", { name: "Overview" })).toBeFocused();
    await account.click();
    await expect(settings).toBeFocused();
    await page.goBack();
    await expect(heading).toHaveText("Overview");
    await expect(card).toHaveCount(0);
    await expect(heading).toBeFocused();
  });

  test("the account menu closes when the window crosses 900, either way", async ({
    page,
  }) => {
    await signIn(page);
    const out = page.getByRole("button", { name: "Sign out" });
    const heading = page.locator("h1.admin-title");
    for (const width of [900, 899]) {
      await accountButton(page).click();
      await expect(out).toHaveCount(1);
      await page.setViewportSize({ width, height: 844 });
      await expect(page.locator("#adm-account")).toHaveCount(0);
      await expect(heading).toBeFocused();
      await expect(out).toHaveCount(0);
      await expect(accountButton(page)).toHaveCount(1);
      // The page can be used again.
      await page
        .getByRole("main")
        .getByRole("link", { name: "Quotes" })
        .click();
      await expect(heading).toHaveText("Quotes");
      await page.goBack();
      await expect(heading).toHaveText("Overview");
    }
  });

  test("a long name and a sideways phone leave Sign out in reach", async ({
    page,
    context,
  }) => {
    const name = `Maximiliana ${"Featherstonehaugh".repeat(6)}`.slice(0, 100);
    const { email, password } = await addStaff(context, "hr", name);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(ADMIN_URL, { timeout: 60_000 });
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    const account = page.getByRole("button", { name: "Account MF" });
    await account.click({ timeout: 20_000 });
    const card = page.getByRole("group", { name });
    await expect(card).toBeInViewport({ ratio: 1 });
    expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    // The settings are not theirs to change.
    await expect(card.getByRole("link")).toHaveText(["Profile"]);
    await expect(card.getByRole("link")).toBeFocused();
    // Only someone with a name has initials to check.
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 640 });
      const results = await new AxeBuilder({ page })
        .options({
          rules: { "label-content-name-mismatch": { enabled: true } },
        })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations, `${width}`).toEqual([]);
    }

    await page.setViewportSize({ width: 568, height: 230 });
    const out = card.getByRole("button", { name: "Sign out" });
    await expect(out).not.toBeInViewport({ ratio: 0.9 });
    await expect(card).toBeInViewport({ ratio: 1 });
    await out.scrollIntoViewIfNeeded();
    await expect(out).toBeInViewport({ ratio: 0.99 });
    await out.click();
    await expect(
      page.getByRole("heading", { name: "Shop admin" }),
    ).toBeVisible();
  });

  test("someone without a name gives one on Profile, and the menu shows it", async ({
    page,
    context,
  }) => {
    const { email, password } = await addStaff(context, "manager");
    await page.goto(ADMIN_URL, { timeout: 60_000 });
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    const card = page.locator("#adm-account");
    await accountButton(page).click({ timeout: 20_000 });
    await expect(card).toContainText("No name yet");
    await card.getByRole("link", { name: "Profile" }).click();
    await expect(page.locator("h1.admin-title")).toBeFocused();
    const name = page.getByLabel("Full name");
    const save = page.getByRole("button", { name: "Save changes" });
    await expect(name).toHaveAccessibleDescription(/^No name yet\./);

    await page.getByLabel("Phone").fill("316-555-0143");
    await save.click();
    await expect(name).toBeFocused();
    await expect(name).toHaveAccessibleDescription(/Enter your name\./);

    // The server's reasons are long, and all of each one can be read.
    const why = page.locator("#profile-name-error");
    for (const [typed, reason] of [
      ["Нелл", /Use letters from A to Z.* accounts to set it\./],
      ["Admin", /That name is taken.* accounts to set it\./],
    ] as const) {
      await name.fill(typed);
      await save.click();
      await expect(name).toHaveAccessibleDescription(reason);
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(why).toBeInViewport({ ratio: 1 });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
      }
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations, typed).toEqual([]);
    }

    const mine = `Nell Example ${Date.now()}`;
    await name.fill(mine);
    await save.click();
    await expect(page.getByText("Details saved.")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Account NE", exact: true }),
    ).toBeVisible();
    await accountButton(page).click();
    await expect(card).toContainText(mine);
    await page.reload();
    await expect(name).toHaveValue(mine, { timeout: 20_000 });
    await expect(page.getByLabel("Phone")).toHaveValue("(316) 555-0143");
  });

  test("the editor is usable and the balance stays visible", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("Phone");
    await openSection(page, "Customers");
    await savePerson(page, name);

    await openSection(page, "Invoices");
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();

    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Qty").fill("2");
    await row.getByLabel("Unit").selectOption("hr");
    await row.getByLabel("Description of work / materials").fill("Site work");
    await row.getByLabel("Rate").fill("175.00");
    await page.getByRole("button", { name: "Save changes" }).click();

    // The sticky footer keeps the balance on screen while editing.
    const sticky = page.locator(".admin-sticky-total");
    await expect(sticky).toBeVisible();
    await expect(sticky).toContainText("$378.88");

    // Nothing may overflow the viewport horizontally.
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth,
    );
    expect(scrollWidth).toBeLessThanOrEqual(390);

    // Nor on the narrowest phone, where a line's tax, amount and Remove wrap.
    await page.setViewportSize({ width: 320, height: 640 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(320);
  });

  test("a job, its quote and its invoice all work at arm's length", async ({
    page,
  }) => {
    await signIn(page);
    const company = uniqueName("Truck");
    const fitsAcross = async () =>
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(390);

    await openSection(page, "Jobs");
    await fitsAcross();
    await startCompanyJob(page, company, "Trailer hitch");
    await fitsAcross();
    await page.getByRole("button", { name: "New quote" }).click();
    await expect(page.getByLabel("Valid until")).toBeVisible({
      timeout: 15_000,
    });
    await priceLineOne(page);
    await fitsAcross();
    await page.getByRole("button", { name: "Make invoice" }).click();
    await expect(page.getByLabel("Due date")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".admin-sticky-total")).toContainText("$974.25");
    await fitsAcross();
  });

  test("a proposal's milestones fit the narrowest phone", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await signIn(page);
    await openSection(page, "Jobs");
    await startCompanyJob(page, uniqueName("Truck"), "Pipe fence");
    await page.getByRole("button", { name: "New proposal" }).click();
    const add = page.getByRole("button", { name: "Add milestone" });
    await add.click({ timeout: 15_000 });
    await add.click();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    const second = page.getByRole("group", { name: "Milestone 2" });
    for (const name of ["Move milestone 2 up", "Remove milestone 2"]) {
      const box = await second.getByRole("button", { name }).boundingBox();
      expect(box?.height, name).toBeGreaterThanOrEqual(44);
      expect(box?.width, name).toBeGreaterThanOrEqual(44);
    }

    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("the default lists, beside each other and one at a time", async ({
    page,
  }) => {
    await signIn(page);
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("link", { name: "Onboarding", exact: true }).click();
    const heading = page.locator("h1.admin-title");
    await expect(heading).toHaveText("Onboarding");
    await page.getByRole("link", { name: /^Default lists/ }).click();
    await expect(heading).toHaveText("Default lists");
    const open = page.getByRole("heading", { name: "HR, on payroll" });

    for (const width of [1280, 1100, 1099, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/admin?screen=onboarding-lists&id=hr.employee");
      // Beside the lists, or as the page itself.
      await expect(open).toBeVisible({ timeout: 15_000 });
      await expect(heading).toHaveText(
        width < 1100 ? "HR, on payroll" : "Default lists",
      );
      if (width >= 1100) {
        const first = page.getByRole("heading", {
          name: "On payroll",
          exact: true,
        });
        const beside = (await open.boundingBox())!.x;
        expect(beside).toBeGreaterThan((await first.boundingBox())!.x + 300);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations, String(width)).toEqual([]);
    }
  });

  test("HR goes from the first screen to who still has tasks, and to a person", async ({
    page,
    context,
  }) => {
    const hr = await addStaff(context, "hr");
    const name = uniqueName("Luis Example");
    const userId = convexRun("auth:createAdminUser", {
      email: `e2e-progress-${Date.now()}@tidwellwelding.test`,
      role: "employee",
      name,
    });
    const task = { title: "How do I clock in and out?", kind: "video" };
    const undated = {
      ...{ role: "employee", workType: "contractor", invited: false },
      ...{ left: 5, done: 0, tasks: [task, task, task] },
    };
    const dueOn = "2020-01-08";
    const people = [
      { ...undated, userId, name, left: 1, dueOn, tasks: [{ ...task, dueOn }] },
      ...Array.from({ length: 6 }, (_, i) => ({
        ...undated,
        userId: `made-up-${i}`,
        // One word that is wider than the narrowest phone.
        name: i ? `Person ${i}` : `Jo ${"Examplename".repeat(5)}`,
      })),
    ];
    // No video here is ready to be given, so these are put in the server's answer.
    await page.routeWebSocket(/\/sync$/, (socket) => {
      const server = socket.connectToServer();
      const asked = new Set<number>();
      socket.onMessage((message) => {
        for (const query of JSON.parse(String(message)).modifications ?? []) {
          if (query.udfPath === "onboardingProgress:list")
            asked.add(query.queryId);
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const said = JSON.parse(String(message));
        for (const answer of said.modifications ?? []) {
          if (asked.has(answer.queryId)) answer.value = people;
        }
        socket.send(JSON.stringify(said));
      });
    });

    await page.goto(ADMIN_URL);
    await page.getByLabel("Email").fill(hr.email);
    await page.getByLabel("Password").fill(hr.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page
      .getByRole("link", { name: "7 people aren't finished, 1 is late" })
      .click();
    const heading = page.locator("h1.admin-title");
    await expect(heading).toHaveText("Onboarding");

    const progress = page.getByRole("region", { name: "Progress" });
    const names = progress.locator(".admin-row__title");
    await expect(names).toHaveCount(5);
    await expect(progress.getByText("Was due Jan 8, 2020")).toBeVisible();
    await progress.getByRole("button", { name: "Show all 7" }).press("Enter");
    await expect(names).toHaveCount(7);
    const brought = progress.locator("li:focus-visible");
    await expect(brought).toContainText("Person 4");
    // The list would cut off a ring outside the row.
    await expect(brought).toHaveCSS("box-shadow", "none");
    for (const width of [390, 320, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations, String(width)).toEqual([]);
    }

    await progress.getByRole("link", { name }).click();
    await expect(heading).toHaveText(name);
  });

  test("the terms in Settings fit the narrowest phone", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await signIn(page);
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    const own = page.locator("label", { hasText: "Write my own terms" });
    await expect(own).toBeVisible({ timeout: 15_000 });
    expect((await own.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);

    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("tabbing down the filter sheet keeps the choice in view", async ({
    page,
  }) => {
    await signIn(page);
    await openSection(page, "Invoices");
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    const sheet = page.getByRole("dialog");
    const shut = sheet.locator('[aria-expanded="false"]');
    while (await shut.count()) await shut.first().click();
    const rows = sheet.locator(".adm-option, .adm-radio");
    await expect(rows.last()).not.toBeInViewport();

    const show = sheet.getByRole("button", { name: /^Show \d+ invoices/ });
    // Where the edge falls on a row depends on the height.
    for (const height of [844, 780, 667, 568]) {
      await page.setViewportSize({ width: 390, height });
      await rows.first().locator("input").focus();
      const seen = new Set<string>();
      // Every choice, as one half under the bottom edge hides its name too.
      while (!(await show.evaluate((el) => el === document.activeElement))) {
        const row = sheet.locator(":is(.adm-option, .adm-radio):focus-within");
        if ((await row.count()) === 1) {
          await expect(row).toBeInViewport({ ratio: 0.99 });
          seen.add(await row.innerText());
        }
        await page.keyboard.press("Tab");
      }
      expect(seen.size).toBeGreaterThan(10);
      expect(seen).toContain("Any time");
    }
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`the red controls in the filter sheet show the focus, ${colorScheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await signIn(page);
      await openSection(page, "Invoices");
      await page.getByRole("button", { name: "Filters", exact: true }).click();
      const sheet = page.getByRole("dialog");
      const shut = sheet.locator('[aria-expanded="false"]');
      while (await shut.count()) await shut.first().click();
      const radio = sheet.getByRole("radio", { checked: true }).first();
      await expect(radio).toBeAttached();
      const show = sheet.getByRole("button", { name: /^Show \d+ invoices/ });
      await expect(show).toBeVisible();

      /** Pixels in and around a control that change by 3:1 or more. */
      const ring = async (control: Locator) => {
        // A key press first, so the browser shows the focus as it does for one.
        await page.keyboard.press("Tab");
        await control.focus();
        await expect(control).toBeFocused();
        const box = (await control.boundingBox())!;
        const clip = {
          x: Math.floor(box.x) - 6,
          y: Math.floor(box.y) - 6,
          width: Math.ceil(box.width) + 12,
          height: Math.ceil(box.height) + 12,
        };
        const shot = async () =>
          (await page.screenshot({ clip })).toString("base64");
        const on = await shot();
        await control.evaluate((el) => (el as HTMLElement).blur());
        const off = await shot();
        return page.evaluate(
          async ([a, b]) => {
            /** How light each pixel is, as WCAG counts contrast. */
            const lightness = async (picture: string) => {
              const image = new Image();
              image.src = `data:image/png;base64,${picture}`;
              await image.decode();
              const { width, height } = image;
              const context = new OffscreenCanvas(width, height).getContext(
                "2d",
              )!;
              context.drawImage(image, 0, 0);
              const { data } = context.getImageData(0, 0, width, height);
              const channel = (at: number) => {
                const c = data[at]! / 255;
                return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
              };
              return Array.from(
                { length: width * height },
                (_, n) =>
                  0.2126 * channel(n * 4) +
                  0.7152 * channel(n * 4 + 1) +
                  0.0722 * channel(n * 4 + 2) +
                  0.05,
              );
            };
            const [before, after] = [await lightness(a), await lightness(b)];
            return before.filter((one, n) => {
              const two = after[n]!;
              return Math.max(one, two) / Math.min(one, two) >= 3;
            }).length;
          },
          [on, off] as const,
        );
      };

      expect(await ring(radio)).toBeGreaterThan(100);
      expect(await ring(show)).toBeGreaterThan(100);
    });
  }

  test("touch targets are big enough to hit", async ({ page }) => {
    await signIn(page);
    // 44px is the WCAG 2.2 target-size guidance; below that is a miss on a
    // phone held in a work glove.
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    expect((await menu.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await menu.click();
    const section = page.getByRole("link", {
      name: "Customers",
      exact: true,
    });
    await expect(section).toBeVisible();
    expect((await section.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test.describe("with a touch screen", () => {
    test.use({ hasTouch: true, isMobile: true });

    test("no field zooms the page when it is tapped", async ({ page }) => {
      await signIn(page);
      const main = page.locator("main");
      for (const section of ["Jobs", "People", "Customers"]) {
        await openSection(page, section);
        await expect(
          page.getByRole("heading", { name: section, level: 1 }),
        ).toBeVisible();
        await expectNoFocusZoom(main);
      }

      // The document editor: line items, dates, notes and status.
      const name = uniqueName("Touch");
      await savePerson(page, name);
      await openSection(page, "Invoices");
      await pickCustomer(page, name);
      await page.getByRole("button", { name: "Create invoice" }).click();
      await expect(page.getByLabel("Due date")).toBeVisible();
      await expectNoFocusZoom(main);
    });
  });
});

test.describe("accessibility", () => {
  test("the sign-in screen has no axe violations", async ({ page }) => {
    await page.goto(ADMIN_URL, { timeout: 60_000 });
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("the set-password screen has no axe violations", async ({ page }) => {
    await page.goto("/admin/set-password?token=example", { timeout: 60_000 });
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test("the console, invoice editor and archive question have no axe violations", async ({
    page,
  }) => {
    await signIn(page);
    await expect(
      page.getByRole("heading", { name: "What is owed" }),
    ).toBeVisible({ timeout: 15_000 });

    const overviewResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(overviewResults.violations).toEqual([]);

    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await expect(page.getByLabel("Search invoices")).toBeVisible();
    const listResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(listResults.violations).toEqual([]);

    const name = uniqueName("Axe");
    await page.getByRole("link", { name: "Customers" }).click();
    await savePerson(page, name);

    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await pickCustomer(page, name);
    await page.getByRole("button", { name: "Create invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-\d{6}/, {
      timeout: 15_000,
    });

    const editorResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(editorResults.violations).toEqual([]);

    await page.getByRole("button", { name: "Archive", exact: true }).click();
    const question = page.getByRole("dialog");
    const askResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(askResults.violations).toEqual([]);
    // Axe passes over words in the very color of what is behind them.
    const color = await question.evaluate((el) => getComputedStyle(el).color);
    await expect(question.getByRole("heading")).toHaveCSS("color", color);
  });
});

/**
 * Runs last on purpose: signing out destroys the shared session token, and a
 * fresh login costs one of the ten attempts the rate limiter allows per window.
 */
test.describe("signing out", () => {
  test("returns to the gate and does not survive a reload", async ({
    page,
  }) => {
    await signIn(page);
    await pickFromAccount(page, "Sign out");

    await expect(
      page.getByRole("heading", { name: "Shop admin" }),
    ).toBeVisible();
    // The tab lets go before the server does, and a reload cuts off a call that
    // is still on its way. So wait until the server itself has ended it.
    await expect
      .poll(() => convexRun("people:me", { token: cachedSessionToken }))
      .toBeNull();

    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Shop admin" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Overview" })).toHaveCount(
      0,
    );

    // A copy of the old session no longer opens the console: the server ended
    // it, and the console drops it.
    await page.evaluate(
      ([key, token]) => window.sessionStorage.setItem(key, token),
      ["tsws_admin_session", cachedSessionToken ?? ""] as const,
    );
    cachedSessionToken = null;
    await page.reload();
    await expect
      .poll(() =>
        page.evaluate(
          () => window.sessionStorage.getItem("tsws_admin_session") !== null,
        ),
      )
      .toBe(false);
    await expect(
      page.getByRole("heading", { name: "Shop admin" }),
    ).toBeVisible();
  });

  test("the next person on the tab opens on their own screen", async ({
    page,
    context,
  }) => {
    const { email, password } = await addStaff(context, "manager");

    // The owner leaves two screens behind that a manager may also open.
    await signIn(page);
    const heading = page.locator("h1.admin-title");
    await page.getByRole("link", { name: "Time", exact: true }).click();
    await expect(heading).toHaveText("Time clock");
    await page.getByRole("link", { name: "Customers" }).click();
    await expect(heading).toHaveText("Customers");
    await pickFromAccount(page, "Sign out");
    cachedSessionToken = null;

    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(heading).toHaveText("Jobs", { timeout: 20_000 });
    await page.goBack();
    await expect(accountButton(page)).toBeVisible();
    await expect(heading).toHaveText("Jobs");
  });
});

function importRows(table: string, ...rows: object[]) {
  const file = test.info().outputPath(`${table}.jsonl`);
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n"));
  expect(
    convexLocal("import", "--table", table, "--append", file),
  ).toBeDefined();
}

// @live: imports its task to skip a video upload; only the local stack allows it.
test("a video is stopped and brought back", { tag: "@live" }, async ({
  page,
}) => {
  const title = uniqueName("Ladder safety");
  const createdBy = convexRun("auth:createAdminUser", {
    email: `e2e-tasks-${Date.now()}@tidwellwelding.test`,
  });
  const task = { kind: "video", title, active: true, createdBy, updatedAt: 1 };
  importRows("onboardingTasks", task);

  await signIn(page);
  await page.getByRole("link", { name: "Onboarding", exact: true }).click();
  await page.getByRole("link", { name: /^Videos/ }).click();
  const heading = page.locator("h1.admin-title");
  await expect(heading).toHaveText("Videos");
  const row = page.getByRole("listitem").filter({ hasText: title });
  const summary = row.locator("summary");
  const question = page.getByRole("alertdialog");
  const unused = page.locator("summary", { hasText: "No longer in use" });

  await expect(summary).toContainText("The file hasn't been checked yet.");
  await summary.click();
  await expect(row).toContainText("It isn't on any of your default lists.");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations, String(width)).toEqual([]);
  }

  await row.getByRole("button", { name: "Stop using it" }).click();
  await expect(question).toContainText(`Stop using "${title}"?`);
  await question.getByRole("button", { name: "Stop using it" }).click();
  await expect(unused).toBeFocused();
  await expect(row).toBeHidden();

  await unused.press("Enter");
  await row.getByRole("button", { name: "Bring it back" }).click();
  await expect(question).toContainText(`Use "${title}" again?`);
  await question.getByRole("button", { name: "Bring it back" }).click();
  await expect(summary).toBeFocused();
  await expect(summary).toContainText("It is in use again.");
  await page.reload();
  await expect(summary).toBeVisible();
});

// @live: imports a video and a page to read, as the test above does its task.
test("HR invites somebody, reads what they got and gives what is missing", {
  tag: "@live",
}, async ({ page, context }) => {
  const hr = await addStaff(context, "hr");
  const add = (table: string, row: object) => {
    const file = test.info().outputPath(`${table}.jsonl`);
    writeFileSync(file, JSON.stringify(row));
    expect(
      convexLocal("import", "--table", table, "--append", file),
    ).toBeDefined();
  };
  const taskNamed = (name: string) =>
    localRows<Doc<"onboardingTasks">>("onboardingTasks").find(
      ({ title }) => title === name,
    )?._id;
  const made = { createdBy: hr.userId, updatedAt: 1 };
  const clip = uniqueName("Shop tour");
  add("resources", {
    ...{ kind: "video", name: clip, topic: "Other", file: `made-up/${clip}` },
    ...{ roles: [], people: [], ...made },
  });
  convexRun("resourceTasks:makeMissing", {});
  const video = taskNamed(clip);
  const addPageToRead = (title: string, number: number) => {
    // Imported rows can't point at each other, so the page borrows the video.
    const file = { key: title, sha256: "0".repeat(64), bytes: 1 };
    add("onboardingVersions", {
      ...{ taskId: video, number, title, bucket: "signing", file },
      ...{ createdBy: hr.userId, createdAt: 1 },
    });
    const version = localRows<Doc<"onboardingVersions">>(
      "onboardingVersions",
    ).find((row) => row.title === title);
    add("onboardingTasks", {
      ...{ kind: "acknowledge", title, audience: "both", active: true },
      ...{ currentVersion: version?._id, ...made },
    });
    return taskNamed(title);
  };
  const text = addPageToRead(uniqueName("House rules"), 2);

  await page.goto(ADMIN_URL);
  await page.getByLabel("Email").fill(hr.email);
  await page.getByLabel("Password").fill(hr.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("link", { name: "People", exact: true }).click();
  const token = await page.evaluate(() =>
    window.sessionStorage.getItem("tsws_admin_session"),
  );
  const list = { role: "employee", workType: "employee" };
  const before = localRows<Doc<"onboardingDefaults">>(
    "onboardingDefaults",
  ).find((row) => row.role === list.role && row.workType === list.workType);
  const saveList = (taskIds: unknown[], were: unknown[]) => {
    const entries = taskIds.map((taskId) => ({ taskId }));
    convexRun("onboardingLists:saveLists", {
      token,
      lists: [{ ...list, entries, were }],
    });
  };
  saveList([text, video], before?.taskIds ?? []);

  const field = (role: "textbox" | "combobox", name: string) =>
    page.getByRole(role, { name, exact: true });
  const name = uniqueName("Invited");
  await field("textbox", "Name").fill(name);
  await field("textbox", "Email").fill(
    `e2e-invited-${Date.now()}@tidwellwelding.test`,
  );
  await field("combobox", "Role").selectOption({ label: "Employee" });
  await page.getByRole("radio", { name: "On payroll" }).check();
  await page.getByRole("button", { name: "Send invite" }).click();
  const said = page
    .getByRole("status")
    .filter({ hasText: "Invite sent. They got 1 task." });
  await expect(said).toContainText(`${clip} couldn't be given yet, because`, {
    timeout: 15_000,
  });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await said.getByRole("link", { name: "See it in Onboarding" }).click();
  await expect(page.locator("h1.admin-title")).toHaveText("Onboarding");

  const section = page.getByRole("region", { name: "Not given yet" });
  const title = section.getByRole("heading", { name: "Not given yet" });
  await expect(title).toBeFocused();
  // In a window low enough to scroll, its whole focus ring still shows.
  await page.setViewportSize({ width: 1280, height: 240 });
  await page.reload();
  await expect(title).toBeFocused();
  const { y } = (await title.boundingBox())!;
  expect(y).toBeGreaterThanOrEqual(4);
  expect(y).toBeLessThan(40);
  const person = section.locator(".admin-list > li").filter({ hasText: name });
  await expect(person).toContainText(`${clip} This video isn't ready yet.`);
  await expect(person.getByRole("button")).toHaveCount(0);

  // Put on the list after they got it, so nothing stops this one.
  const late = uniqueName("Late rules");
  saveList([text, video, addPageToRead(late, 3)], [text, video]);
  const give = person.getByRole("button", {
    name: `Give it now: ${late} to ${name}`,
  });
  await expect(give).toBeVisible({ timeout: 15_000 });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations, String(width)).toEqual([]);
  }
  expect((await give.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await give.press("Enter");
  const worked = page.getByRole("status").filter({ hasText: late });
  await expect(worked).toContainText(`${name} has it now.`);
  await expect(worked).toBeFocused();
  await expect(person).not.toContainText(late);
  await expect(person).toContainText(clip);
});

// @live: imports its videos, as the test above does its task.
test("a default list is changed, saved and read back", {
  tag: "@live",
}, async ({ page }) => {
  const createdBy = convexRun("auth:createAdminUser", {
    email: `e2e-lists-${Date.now()}@tidwellwelding.test`,
  });
  const first = uniqueName("Eye protection");
  const second = uniqueName("Crane signals");
  const titles = [first, second];
  const file = test.info().outputPath("videos.jsonl");
  const videos = titles.map((name) => ({
    ...{ kind: "video", name, topic: "Other", file: `made-up/${name}` },
    ...{ roles: [], people: [], createdBy, updatedAt: 1 },
  }));
  writeFileSync(file, videos.map((one) => JSON.stringify(one)).join("\n"));
  expect(
    convexLocal("import", "--table", "resources", "--append", file),
  ).toBeDefined();
  convexRun("resourceTasks:makeMissing", {});

  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.goto("/admin?screen=onboarding-lists&id=manager.employee");
  const sheet = page.getByRole("dialog", { name: "Add a task" });
  const fits = async (what: string) => {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations, what).toEqual([]);
  };
  for (const title of titles) {
    await page.getByRole("button", { name: "Add a task" }).click();
    await sheet.getByRole("radio", { name: title }).check();
    await sheet.getByText("Manager, contractor").click();
    await fits("the sheet");
    await sheet.getByRole("button", { name: "Add to 2 lists" }).click();
    await expect(sheet).toBeHidden();
  }
  await expect(page.getByText("Added to 2 lists.").first()).toBeVisible();

  const mine = page.locator("main ol > li").filter({
    hasText: new RegExp(titles.join("|")),
  });
  await expect(mine).toContainText([first, second]);
  const up = page.getByRole("button", { name: `Move ${second} up` });
  await up.click();
  await expect(up).toBeFocused();
  const off = page.getByRole("button", { name: `Take ${first} off` });
  for (const button of [up, off]) {
    const box = (await button.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  await fits("the list");
  await page.getByRole("button", { name: "Save this list" }).click();
  await expect(
    page.getByText("Saved. Used from the next invite.").first(),
  ).toBeVisible();

  await page.reload();
  await expect(mine).toContainText([second, first]);
  // The other list got them in the order they were added.
  await page.goto("/admin?screen=onboarding-lists&id=manager.contractor");
  await expect(mine).toContainText([first, second]);
});

// @live: imports its tasks, and a session of the local owner who runs signing.
test("a document to sign is brought back by who runs signing", {
  tag: "@live",
}, async ({ page }) => {
  const now = Date.now();
  const paper = uniqueName("Shop rules");
  const video = uniqueName("Grinder safety");
  // admin.setup.ts makes this account. The one the specs sign in with is another
  // owner, who doesn't run signing.
  const userId = convexLocal("env", "get", "ADMIN_OWNER_ID");
  const token = randomUUID();
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAt = now + 3_600_000;
  importRows("adminSessions", { tokenHash, userId, createdAt: now, expiresAt });
  const stopped = { active: false, createdBy: userId, updatedAt: now };
  importRows(
    "onboardingTasks",
    { kind: "sign", title: paper, audience: "both", ...stopped },
    { kind: "video", title: video, ...stopped },
  );

  const list = `${ADMIN_URL}?screen=task-list`;
  const unused = page.locator("summary", { hasText: "No longer in use" });
  const rowOf = (title: string) =>
    page.getByRole("listitem").filter({ hasText: title });
  const button = (title: string) =>
    rowOf(title).getByRole("button", { name: "Bring it back" });
  const only =
    "Only an account that runs signing can bring this document back.";

  await signIn(page);
  await page.goto(list);
  await unused.click();
  await expect(rowOf(paper)).toContainText(only);
  await expect(button(paper)).toHaveCount(0);
  await expect(button(video)).toBeVisible();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }

  await page.evaluate(
    ([key, value]) => window.sessionStorage.setItem(key, value),
    ["tsws_admin_session", token] as const,
  );
  // The list's history entry is the first account's, and a visit to the same
  // address keeps it: that would open the Overview.
  await page.goto(ADMIN_URL);
  await page.goto(list);
  await unused.click();
  await expect(button(video)).toBeVisible();
  await expect(rowOf(paper)).not.toContainText(only);
  await button(paper).click();
  const question = page.getByRole("alertdialog");
  await expect(question).toContainText(`Use "${paper}" again?`);
  await question.getByRole("button", { name: "Bring it back" }).click();
  const summary = rowOf(paper).locator("summary");
  await expect(summary).toBeFocused();
  await expect(summary).toContainText("It is in use again.");
});

// @live: imports its tasks. Neither a video nor the W-9 can be given yet, and
// no screen makes another kind.
test("two people get two tasks until one day", { tag: "@live" }, async ({
  page,
}) => {
  const now = Date.now();
  const person = (name: string) => ({
    name: uniqueName(`${name} Example`),
    email: `e2e-give-${name.toLowerCase()}-${now}@tidwellwelding.test`,
    role: "employee",
  });
  const [dana, lee] = [person("Dana"), person("Lee")];
  const ids = [dana, lee].map((one) => convexRun("auth:createAdminUser", one));
  const titles = [uniqueName("Shop rules"), uniqueName("Tool list")];

  const add = (table: string, rows: object[]) => {
    const file = test.info().outputPath(`${table}-${rows.length}.jsonl`);
    writeFileSync(file, rows.map((one) => JSON.stringify(one)).join("\n"));
    expect(
      convexLocal("import", "--table", table, "--append", file),
    ).toBeDefined();
  };
  const taskOf = (title: string) =>
    localRows<{ _id: string; title: string }>("onboardingTasks").find(
      (one) => one.title === title,
    )?._id;
  const task = {
    ...{ kind: "acknowledge", audience: "both", active: true },
    ...{ createdBy: ids[0], updatedAt: 1 },
  };
  // A version names its task and a task its version. An import can't save both
  // at once, so the versions are of a third task, which nobody can be given.
  const spare = uniqueName("Spare");
  add("onboardingTasks", [{ ...task, title: spare, active: false }]);
  const taskId = taskOf(spare);
  add(
    "onboardingVersions",
    titles.map((title, i) => ({
      ...{ taskId, number: i + 1, title, bucket: "signing" },
      ...{ file: { key: `made-up/${title}` }, createdBy: ids[0], createdAt: 1 },
    })),
  );
  const versions = localRows<{ _id: string; taskId: string; title: string }>(
    "onboardingVersions",
  ).filter((one) => one.taskId === taskId);
  add(
    "onboardingTasks",
    titles.map((title) => ({
      ...{ ...task, title },
      currentVersion: versions.find((one) => one.title === title)?._id,
    })),
  );

  const fits = async (what: string) => {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations, what).toEqual([]);
  };
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.goto("/admin?screen=onboarding");
  const heading = page.locator("h1.admin-title");
  const open = page.getByRole("button", { name: "Give tasks" });
  await open.click();
  await expect(heading).toHaveText("Give tasks");
  // Opened by its address, it still gives the focus to the page after it.
  await page.reload();
  await expect(heading).toHaveText("Give tasks");

  // Nothing is chosen yet.
  await open.click();
  await expect(page.getByText("Tick at least one person.")).toBeFocused();
  await fits("what is missing");

  for (const name of [dana.name, lee.name, ...titles]) {
    // The whole row is for a finger, not only the box.
    const row = page.locator("label").filter({ hasText: name });
    const { height } = (await row.boundingBox())!;
    expect(height).toBeGreaterThanOrEqual(44);
    await row.click();
    await expect(page.getByRole("checkbox", { name })).toBeChecked();
  }
  await page.getByRole("radio", { name: "Until a day" }).check();
  const day = dayOf(now + 7 * 24 * 60 * 60_000);
  await page.getByRole("textbox", { name: "Day" }).fill(day);
  await fits("everything chosen");
  await page.getByRole("button", { name: "Give 2 tasks to 2 people" }).click();
  await expect(heading).toHaveText("Onboarding");
  await expect(heading).toBeFocused();
  await expect(page.locator(".ob-note")).toContainText(
    "Given to 2 people, until ",
  );
  await fits("what was given");

  // Ticked in Progress, they are chosen already.
  const all = page
    .getByRole("region", { name: "Progress" })
    .getByRole("button", { name: /^Show all/ });
  // There are more people than fit when other tests gave somebody tasks.
  if (await all.isVisible()) await all.click();
  const bar = page.getByRole("region", { name: "People ticked" });
  for (const { name } of [dana, lee]) {
    const tick = page.getByRole("checkbox", { name: `Tick ${name}` });
    await tick.focus();
    await page.keyboard.press("Space");
    await expect(tick).toBeChecked();
    // The bar doesn't cover the one that has the focus.
    await expect
      .poll(async () => {
        const [row, over] = [await tick.boundingBox(), await bar.boundingBox()];
        return row!.y + row!.height <= over!.y && row!.y >= 0;
      })
      .toBe(true);
    expect((await tick.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    expect((await tick.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await expect(bar.getByRole("status")).toHaveText("2 people ticked");
  await fits("two people ticked");
  await bar.getByRole("button", { name: "Give 2 people tasks" }).click();
  await expect(heading).toHaveText("Give tasks");
  await expect(page.locator(".gv-chosen li")).toContainText([
    dana.name,
    lee.name,
  ]);
  await fits("people chosen in Progress");

  const given = localRows<{ userId: string; taskId: string; dueOn?: string }>(
    "onboardingAssignments",
  ).filter(({ userId }) => ids.includes(userId));
  const told = given.map((one) => [one.userId, one.taskId, one.dueOn].join());
  expect(told.sort()).toEqual(
    ids
      .flatMap((id) => titles.map((title) => [id, taskOf(title), day].join()))
      .sort(),
  );
});

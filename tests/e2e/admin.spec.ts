import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

test.describe.configure({ timeout: 180_000 });

/**
 * These specs drive the local Convex backend. A disposable owner account and its
 * password are created by tests/e2e/admin.setup.ts before the suite runs, which
 * writes the credentials to tests/e2e/.admin-credentials.json.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractText } from "../../convex/pdfText";
import { ADMIN_URL } from "./admin-url";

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

async function signIn(page: Page) {
  const { email, password } = credentials();

  if (cachedSessionToken) {
    await page.goto(ADMIN_URL, { timeout: 60_000 });
    await page.evaluate(
      ([key, token]) => window.sessionStorage.setItem(key, token),
      ["tsws_admin_session", cachedSessionToken] as const,
    );
    await page.reload();
    await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible({
      timeout: 20_000,
    });
    return;
  }

  await page.goto(ADMIN_URL, { timeout: 60_000 });
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible({
    timeout: 20_000,
  });
  cachedSessionToken = await page.evaluate(() =>
    window.sessionStorage.getItem("tsws_admin_session"),
  );
}

/** Next.js injects its own role="alert" route announcer, so scope to ours. */
function formAlert(page: Page) {
  return page.locator("p[role='alert']");
}

/** A unique customer name per run so repeated runs never collide. */
function uniqueName(prefix: string) {
  return `${prefix} ${Date.now().toString().slice(-7)}`;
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
    await expect(page.getByRole("heading", { name: "Invoices" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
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
    await expect(page.getByRole("heading", { name: "Invoices" })).toHaveCount(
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
    await expect(page.getByRole("heading", { name: "Invoices" })).toHaveCount(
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
    const html = await (
      await request.get(`/admin/set-password?token=${usedSetupToken}`)
    ).text();
    expect(html).toMatch(/used up/i);
    expect(html).not.toMatch(/New password/i);

    await page.goto(`/admin/set-password?token=${usedSetupToken}`, {
      timeout: 60_000,
    });
    await expect(page.getByRole("heading", { name: /used up/i })).toBeVisible();
    await expect(page.getByLabel("New password")).toHaveCount(0);
  });

  test("a made-up token is refused as unrecognized, not as spent", async ({
    page,
    request,
  }) => {
    // A token that never existed gets its own screen: telling someone their
    // link is "used up" when it was only mistyped sends them hunting for the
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
    await page.goto(`/admin/set-password?token=${liveSetupToken}`, {
      timeout: 60_000,
    });
    await page.getByLabel("New password").fill("a-long-enough-password");
    await page.getByLabel("Confirm password").fill("a-different-password-x");
    await page.getByRole("button", { name: "Save password" }).click();

    await expect(formAlert(page)).toContainText(/do not match/i);
  });
});

test.describe("invoicing, end to end", () => {
  test("build the reference invoice and get the balance right", async ({
    page,
  }) => {
    await signIn(page);

    // A customer to bill.
    const name = uniqueName("Bishop");
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByLabel("Phone").fill("(972) 999-7505");
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    // Start an invoice for them.
    await page.getByRole("button", { name: "Invoices" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
    await page.getByRole("button", { name: "Create invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-\d{6}/, {
      timeout: 15_000,
    });

    // The seven lines from the owner's real invoice, fuel split onto its own
    // row. Totals must land on $9,518.08.
    const lines: [string, string, string, string][] = [
      ["1", "ea", "LiftMaster LA400UL dual-swing operator", "2999.00"],
      [
        "25",
        "hr",
        "Fabrication, installation and mobilization labor",
        "175.00",
      ],
      ["1", "lot", "Fuel — mobilization surcharge", "44.08"],
      ["1", "ea", "Steel tubing and fabrication consumables", "1124.60"],
      ["1", "ea", "Paint and finishing supplies", "150.00"],
      ["1", "ea", "Concrete", "50.00"],
      ["1", "ea", "Plasma-cutting consumables", "50.00"],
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
    await expect(page.getByText("$9,518.08").first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("$8,792.68")).toBeVisible();
    await expect(page.getByText("$725.40")).toBeVisible();
  });

  test("job/po and due date default sensibly and survive a reload", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("JobPo");
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Invoices" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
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

    // Eric fills the job reference and can move the due date out. The date is
    // counted from today because a due date before the invoice date is refused.
    const [y, m, d] = today.split("-").map(Number) as [number, number, number];
    const later = new Date(Date.UTC(y, m - 1, d + 30))
      .toISOString()
      .slice(0, 10);
    await page.getByLabel("Job / PO #").fill("Dual Swing Gate");
    await page.getByLabel("Due date").fill(later);

    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Qty").fill("1");
    await row.getByLabel("Description of work / materials").fill("Gate work");
    await row.getByLabel("Rate").fill("100.00");
    await page.getByRole("button", { name: "Save changes" }).click();

    // Both survive a round trip through the database. A reload returns to the
    // invoice list, so reopen the invoice before checking the fields.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole("button", { name: /TSWS-/ }).first().click();
    await expect(page.getByLabel("Job / PO #")).toHaveValue("Dual Swing Gate", {
      timeout: 20_000,
    });
    await expect(page.getByLabel("Due date")).toHaveValue(later);
  });

  test("status chips filter the invoice list", async ({ page }) => {
    await signIn(page);

    // Two invoices for the same customer, one moved to paid.
    const name = uniqueName("Filter");
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Invoices" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
    await page.getByRole("button", { name: "Create invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-/, {
      timeout: 15_000,
    });
    const paidNumber = await page.locator("h1.admin-title").textContent();
    await page.getByLabel("Status", { exact: true }).selectOption("paid");

    await page.getByRole("button", { name: "All invoices" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
    await page.getByRole("button", { name: "Create invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-/, {
      timeout: 15_000,
    });
    const draftNumber = await page.locator("h1.admin-title").textContent();
    await page.getByRole("button", { name: "All invoices" }).click();

    const filters = page.getByRole("group", {
      name: "Filter invoices by status",
    });
    await expect(filters).toBeVisible({ timeout: 15_000 });

    // Paid shows the paid one and hides the draft.
    await filters.getByRole("button", { name: /^Paid/ }).click();
    await expect(
      page.getByRole("button", { name: new RegExp(paidNumber!.trim()) }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: new RegExp(draftNumber!.trim()) }),
    ).toHaveCount(0);

    // Draft is the mirror image.
    await filters.getByRole("button", { name: /^Draft/ }).click();
    await expect(
      page.getByRole("button", { name: new RegExp(draftNumber!.trim()) }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: new RegExp(paidNumber!.trim()) }),
    ).toHaveCount(0);

    // All brings both back.
    await filters.getByRole("button", { name: /^All/ }).click();
    await expect(
      page.getByRole("button", { name: new RegExp(paidNumber!.trim()) }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: new RegExp(draftNumber!.trim()) }),
    ).toBeVisible();
  });

  test("downloading produces a real PDF and blocks repeat clicks", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("Download");
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByLabel("Phone").fill("8175550142");
    await page.getByLabel("Email").fill("billing@example.com");
    await page.getByLabel("Address").fill("1200 Test Road, Granbury TX 76048");
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Invoices" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
    await page.getByRole("button", { name: "Create invoice" }).click();

    await page.getByLabel("Job / PO #").fill("PO-7731");
    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Qty").fill("4");
    await row.getByLabel("Unit").selectOption("hr");
    await row.getByLabel("Description of work / materials").fill("Gate repair");
    await row.getByLabel("Rate").fill("175.00");
    await page.getByRole("button", { name: "Save changes" }).click();

    // A draft is a quote, so the summary asks how long the price holds. It
    // starts a week after the Issued date; Eric moves it before he
    // downloads.
    const validUntil = page.getByLabel("Quote valid until");
    await expect(validUntil).not.toHaveValue("");
    // A draft is a quote, so the strip up top shows how long the price holds
    // and has no due date in it.
    const strip = page.locator('dl[aria-label="Invoice particulars"]');
    await expect(strip.getByText("Valid until")).toBeVisible();
    await expect(strip.getByText("Due", { exact: true })).toHaveCount(0);
    const button = page.getByRole("button", { name: /Download PDF/ });

    // A quote cannot expire in the past, and a year typed as "5" is not a
    // date. Either way the box says so, takes the focus, and nothing downloads.
    let downloads = 0;
    page.on("download", () => {
      downloads += 1;
    });
    for (const [typed, said] of [
      ["2020-01-06", "A quote cannot expire in the past."],
      ["0005-03-14", "Enter a year from 2000 to 2100."],
    ] as const) {
      await validUntil.fill(typed);
      await button.click();
      await expect(page.getByText(said)).toBeVisible();
      await expect(validUntil).toBeFocused();
      await expect(validUntil).toHaveAttribute("aria-invalid", "true");
    }
    expect(downloads).toBe(0);

    await validUntil.fill("2031-03-14");
    await expect(validUntil).not.toHaveAttribute("aria-invalid", "true");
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
    // header, the customer's email and address, JOB / PO #, and a date in
    // place of the payment terms (#65): VALID UNTIL on this draft, which
    // prints as a quote, and DUE DATE once it is sent.
    const text = await extractText(new Uint8Array(bytes));
    for (const expected of [
      "4889 Glen Rose Highway, Ste 400",
      "EMAIL",
      "billing@example.com",
      "ADDRESS",
      "1200 Test Road, Granbury TX 76048",
      "JOB / PO #",
      "PO-7731",
      "VALID UNTIL",
      "Mar 14, 2031",
    ]) {
      expect(text, `missing from PDF: ${expected}`).toContain(expected);
    }
    expect(text).not.toContain("TERMS");

    // A new invoice is a draft, so the customer has not been sent it yet and
    // the page calls itself a quote.
    expect(text).toContain("QUOTE #");
    expect(text).not.toContain("INVOICE");
    expect(text).not.toContain("DUE DATE");

    // And it recovers: the button comes back for a second download.
    await expect(button).toBeEnabled({ timeout: 30_000 });

    // Marked as sent, the same record exports as an invoice.
    await page.getByLabel("Status").selectOption("sent");
    await expect(page.getByLabel("Status")).toHaveValue("sent");
    // An invoice has a due date, not a quote date, so the box is gone.
    await expect(validUntil).toHaveCount(0);
    const sentPromise = page.waitForEvent("download", { timeout: 60_000 });
    await button.click();
    const sentChunks: Buffer[] = [];
    for await (const chunk of await (await sentPromise).createReadStream())
      sentChunks.push(chunk as Buffer);
    const sentText = await extractText(
      new Uint8Array(Buffer.concat(sentChunks)),
    );
    expect(sentText).toContain("INVOICE #");
    expect(sentText).toContain("DUE DATE");
    expect(sentText).not.toContain("Mar 14, 2031");
    expect(sentText).not.toContain("QUOTE");
  });

  test("a customer's invoices and billed total appear on their page", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("Ledger");
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Invoices" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
    await page.getByRole("button", { name: "Create invoice" }).click();

    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Qty").fill("1");
    await row.getByLabel("Description of work / materials").fill("Gate");
    await row.getByLabel("Rate").fill("1000.00");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("$1,082.50").first()).toBeVisible({
      timeout: 20_000,
    });

    // The customer page rolls it up.
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByRole("button", { name: new RegExp(name) }).click();
    await expect(page.getByText("$1,082.50 billed")).toBeVisible({
      timeout: 15_000,
    });
  });

  test("status is the owner's to set by hand", async ({ page }) => {
    await signIn(page);

    const name = uniqueName("Status");
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Invoices" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
    await page.getByRole("button", { name: "Create invoice" }).click();

    await page.getByLabel("Status", { exact: true }).selectOption("paid");
    await page.getByRole("button", { name: "All invoices" }).click();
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

    const name = uniqueName("Ryerson");
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByLabel("Address").fill("1200 Test Road, Granbury TX 76048");
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Packing slips" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
    await page.getByRole("button", { name: "Create packing slip" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^PS-\d{6}/, {
      timeout: 15_000,
    });

    // Ship-to starts as the customer and can be changed.
    await expect(page.getByLabel("Ship to", { exact: true })).toHaveValue(name);
    await page.getByLabel("Ship to", { exact: true }).fill("Voltagrid");
    await page.getByLabel("PO #").fill("4701230782");
    await page.getByLabel("Shipped via").fill("Truck");
    await page.getByLabel("Total packages").fill("15");
    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Part / stock #").fill("1512-2914");
    await row.getByLabel("Qty").fill("84");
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
      "Voltagrid",
      "1200 Test Road, Granbury TX 76048",
      "4701230782",
      "Truck",
      "15",
      "1512-2914",
      "84",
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
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Invoices" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
    await page.getByRole("button", { name: "Create invoice" }).click();
    await page.getByLabel("Job / PO #").fill("PO-5521");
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
    await expect(page.getByText(/Invoice TSWS-/)).toBeVisible();
    await expect(page.getByLabel("PO #")).toHaveValue("PO-5521");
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

  test("a packing slip makes an invoice of what shipped", async ({ page }) => {
    await signIn(page);

    const name = uniqueName("InvoiceFromSlip");
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Packing slips" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
    await page.getByRole("button", { name: "Create packing slip" }).click();
    await page.getByLabel("PO #").fill("PO-8812");
    const row = page.getByRole("group", { name: "Line item 1" });
    await row.getByLabel("Part / stock #").fill("1512-2914");
    await row.getByLabel("Description").fill("skid frame");
    await row.getByLabel("Qty").fill("84");

    await page.getByRole("button", { name: "Make invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-\d{6}/, {
      timeout: 15_000,
    });
    await expect(page.getByLabel("Job / PO #")).toHaveValue("PO-8812");
    const invoiceRow = page.getByRole("group", { name: "Line item 1" });
    await expect(
      invoiceRow.getByLabel("Description of work / materials"),
    ).toHaveValue("1512-2914 skid frame");
    await expect(invoiceRow.getByLabel("Qty")).toHaveValue("84");
  });
});

test.describe("jobs", () => {
  test("a half-typed date is refused in the app's own words", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("JobDates");
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Jobs" }).click();
    await page.getByLabel("Business").selectOption({ label: name });
    await page.getByLabel("Title").fill("Handrail");
    await page.getByRole("button", { name: "Start job" }).click();
    await page.getByRole("button", { name: "Edit job" }).click();

    // Month and day but no year, then Enter. The browser's own bubble must not
    // get there first: the box says what is wrong and is marked invalid.
    const due = page.getByLabel("Due", { exact: true });
    await due.focus();
    await page.keyboard.type("0314");
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("Enter a full date, like 03/14/2027."),
    ).toBeVisible();
    await expect(due).toHaveAttribute("aria-invalid", "true");
    await expect(due).toBeFocused();
    await expect(page.getByRole("button", { name: "Save job" })).toBeVisible();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  /** On a phone the sections sit in a drawer behind the menu button. */
  const openSection = async (page: Page, name: string) => {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name, exact: true }).click();
  };

  test("the menu opens the sections and closes again", async ({ page }) => {
    await signIn(page);
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    const customers = page.getByRole("button", {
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

  test("the editor is usable and the balance stays visible", async ({
    page,
  }) => {
    await signIn(page);

    const name = uniqueName("Phone");
    await openSection(page, "Customers");
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await openSection(page, "Invoices");
    await page.getByLabel("Customer").selectOption({ label: name });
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
  });

  test("touch targets are big enough to hit", async ({ page }) => {
    await signIn(page);
    // 44px is the WCAG 2.2 target-size guidance; below that is a miss on a
    // phone held in a work glove.
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    expect((await menu.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await menu.click();
    const section = page.getByRole("button", {
      name: "Customers",
      exact: true,
    });
    await expect(section).toBeVisible();
    expect((await section.boundingBox())!.height).toBeGreaterThanOrEqual(44);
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

  test("the console and invoice editor have no axe violations", async ({
    page,
  }) => {
    await signIn(page);

    const listResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(listResults.violations).toEqual([]);

    const name = uniqueName("Axe");
    await page.getByRole("button", { name: "Customers" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText(name)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: "Invoices" }).click();
    await page.getByLabel("Customer").selectOption({ label: name });
    await page.getByRole("button", { name: "Create invoice" }).click();
    await expect(page.locator("h1.admin-title")).toContainText(/^TSWS-\d{6}/, {
      timeout: 15_000,
    });

    const editorResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(editorResults.violations).toEqual([]);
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
    await page.getByRole("button", { name: "Sign out" }).click();

    await expect(
      page.getByRole("heading", { name: "Shop admin" }),
    ).toBeVisible();

    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Shop admin" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Invoices" })).toHaveCount(
      0,
    );

    cachedSessionToken = null;
  });
});

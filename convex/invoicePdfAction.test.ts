import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

import { BUILT_IN_DEFAULTS } from "./lib/proposalTerms";
import { extractText } from "./pdfText";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
]);

/** auth.login is rate limited, so the component must be registered or every
 * sign-in in these tests throws before it reaches the credential check. */
function convexTestWithLimiter() {
  const t = convexTest(schema, modules);
  rateLimiterComponent.register(t);
  return t;
}

const PASSWORD = "a-long-enough-password";

async function signedIn(t: ReturnType<typeof convexTest>) {
  const userId = await t.mutation(internal.auth.createAdminUser, {
    email: "eric@tidwellwelding.com",
  });
  const setupToken = await t.mutation(internal.auth.issueSetupToken, {
    userId,
  });
  await t.mutation(api.auth.setPassword, {
    token: setupToken,
    password: PASSWORD,
  });
  const result = await t.mutation(api.auth.login, {
    email: "eric@tidwellwelding.com",
    password: PASSWORD,
  });
  if (!result.ok || !result.token)
    throw new Error("login failed in test setup");
  return result.token;
}

/** The reference invoice, so the generated file is the real thing end to end. */
async function seedReferenceInvoice(
  t: ReturnType<typeof convexTest>,
  token: string,
) {
  const customerId = await t.mutation(api.customers.create, {
    token,
    customer: { kind: "individual", name: "Ferris", phone: "(972) 555-0142" },
  });
  const id = await t.mutation(api.invoices.create, {
    token,
    for: { customerId },
    issuedAt: Date.UTC(2026, 8, 14, 17, 0, 0),
  });
  await t.mutation(api.invoices.update, {
    token,
    id,
    customerPo: "PO 4471",
    lineItems: [
      {
        qty: 1,
        unit: "ea",
        description: "Cantilever gate opener, single-arm unit",
        rateCents: 264500,
        taxable: true,
      },
      {
        qty: 32,
        unit: "hr",
        description: "Shop fabrication, on-site fitting and delivery labor",
        rateCents: 16500,
        taxable: true,
      },
      {
        qty: 1,
        unit: "lot",
        description: "Fuel — delivery surcharge",
        rateCents: 3815,
        taxable: true,
      },
      {
        qty: 1,
        unit: "ea",
        description: "Steel channel, plate and welding consumables",
        rateCents: 98735,
        taxable: true,
      },
      {
        qty: 1,
        unit: "ea",
        description: "Primer and finish paint",
        rateCents: 12500,
        taxable: true,
      },
      {
        qty: 1,
        unit: "ea",
        description: "Grout",
        rateCents: 6000,
        taxable: true,
      },
      {
        qty: 1,
        unit: "ea",
        description: "Grinding and cutting discs",
        rateCents: 4000,
        taxable: true,
      },
    ],
  });
  return id;
}

describe("invoice PDF generation", () => {
  test("hands back a real PDF and stores nothing", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const id = await seedReferenceInvoice(t, token);

    const pdf = await t.action(api.invoicePdfAction.generate, { token, id });
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    // A one-page invoice is comfortably over 1KB; an empty or truncated file
    // would not be.
    expect(pdf.byteLength).toBeGreaterThan(1000);
    const stored = await t.run((ctx) =>
      ctx.db.system.query("_storage").collect(),
    );
    expect(stored).toEqual([]);
  });

  test("a quote prints as a quote and an invoice as an invoice, draft or sent", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const invoiceId = await seedReferenceInvoice(t, token);
    const customerId = await t.run(
      async (ctx) => (await ctx.db.get(invoiceId))?.customerId,
    );
    if (!customerId) throw new Error("no customer on the reference invoice");
    const jobId = await t.mutation(api.jobs.create, {
      token,
      customerId,
      title: "Cantilever gate",
    });
    const quoteId = await t.mutation(api.shopQuotes.create, { token, jobId });
    await t.mutation(api.shopQuotes.update, {
      token,
      id: quoteId,
      validUntil: Date.UTC(2031, 2, 14, 18),
    });

    const quote = await extractText(
      new Uint8Array(
        await t.action(api.invoicePdfAction.generateQuote, {
          token,
          id: quoteId,
        }),
      ),
    );
    expect(quote).toContain("QUOTE #");
    expect(quote).toContain("VALID UNTIL");
    expect(quote).toContain("Mar 14, 2031");
    expect(quote).toContain("Cantilever gate");
    expect(quote).not.toContain("DUE DATE");
    expect(quote).not.toContain("INVOICE");

    for (const status of ["draft", "sent", "void"] as const) {
      await t.mutation(api.invoices.setStatus, {
        token,
        id: invoiceId,
        status,
        reason: status === "void" ? "Billed the wrong job" : undefined,
      });
      const invoice = await extractText(
        new Uint8Array(
          await t.action(api.invoicePdfAction.generate, {
            token,
            id: invoiceId,
          }),
        ),
      );
      expect(invoice.includes("VOID INVOICE")).toBe(status === "void");
      expect(invoice).toContain("INVOICE #");
      expect(invoice).toContain("DUE DATE");
      expect(invoice).toContain("PO 4471");
      expect(invoice).not.toContain("VALID UNTIL");
      expect(invoice).not.toContain("QUOTE");
    }
  });

  test("a proposal prints its own terms, never what the shop's defaults say now", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Wade Ferris" },
    });
    const jobId = await t.mutation(api.jobs.create, {
      token,
      customerId,
      title: "Mezzanine",
    });
    const start = () =>
      t.mutation(api.shopQuotes.createProposal, { token, jobId });
    const print = async (id: Id<"shopQuotes">) =>
      extractText(
        new Uint8Array(
          await t.action(api.invoicePdfAction.generateQuote, { token, id }),
        ),
      );
    const setLate = (was: string, suspend: string) =>
      t.mutation(api.settings.setProposalDefaults, {
        token,
        terms: { suspend },
        termsWere: { suspend: was },
      });
    const before = await start();
    await t.run((ctx) =>
      ctx.db.patch(before, {
        proposal: { splitBy: "percent", milestones: [] },
      }),
    );
    await setLate(BUILT_IN_DEFAULTS.terms.suspend, "Old wording.");
    const copied = await start();
    await setLate("Old wording.", "New wording.");

    expect(await print(before)).toContain("If a payment is late, work may");
    const text = await print(copied);
    expect(text).toContain("PROPOSAL #");
    expect(text).toContain("Old wording.");
  });

  test("a billed proposal still prints its own terms, and its invoice prints none", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Wade Ferris" },
    });
    const jobId = await t.mutation(api.jobs.create, {
      token,
      customerId,
      title: "Mezzanine",
    });
    const id = await t.mutation(api.shopQuotes.createProposal, {
      token,
      jobId,
    });
    const share = { share: 5_000, due: "On acceptance", daysToPay: 7 };
    await t.mutation(api.shopQuotes.update, {
      token,
      id,
      lineItems: [
        {
          qty: 1,
          unit: "lot",
          description: "Mezzanine frame",
          rateCents: 500_000,
          taxable: true,
        },
      ],
      proposalWas: { splitBy: "percent", milestones: [] },
      proposal: {
        splitBy: "percent",
        milestones: [
          { id: "a", name: "Deposit", ...share },
          { id: "b", name: "Finish", ...share },
        ],
      },
      terms: { suspend: "Work stops after ten days." },
      termsWere: { suspend: BUILT_IN_DEFAULTS.terms.suspend },
    });
    for (const status of ["sent", "accepted"] as const) {
      await t.mutation(api.shopQuotes.setStatus, { token, id, status });
    }
    const invoiceId = await t.mutation(api.invoices.createFromMilestone, {
      token,
      id,
      milestoneId: "a",
      cents: 270_625,
    });
    await t.mutation(api.settings.setProposalDefaults, {
      token,
      terms: { suspend: "New wording." },
      termsWere: { suspend: BUILT_IN_DEFAULTS.terms.suspend },
    });

    const proposal = await extractText(
      new Uint8Array(
        await t.action(api.invoicePdfAction.generateQuote, { token, id }),
      ),
    );
    expect(proposal).toContain("PAYMENT SCHEDULE");
    expect(proposal).toContain("Work stops after ten days.");
    const invoice = await extractText(
      new Uint8Array(
        await t.action(api.invoicePdfAction.generate, {
          token,
          id: invoiceId,
        }),
      ),
    );
    expect(invoice).toContain("INVOICE #");
    expect(invoice).toContain("$2,706.25");
    expect(invoice).not.toContain("PAYMENT SCHEDULE");
    expect(invoice).not.toContain("Work stops");
  });

  test("refuses to generate for a caller without a session", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const id = await seedReferenceInvoice(t, token);

    await expect(
      t.action(api.invoicePdfAction.generate, { token: "not-a-token", id }),
    ).rejects.toThrow();
  });

  test("an invoice with no line items still generates rather than crashing", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Empty Job" },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });

    const pdf = await t.action(api.invoicePdfAction.generate, { token, id });
    expect(pdf.byteLength).toBeGreaterThan(1000);
  });

  test("fails clearly when the invoice does not exist", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "X" },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });
    await t.run((ctx) => ctx.db.delete(id));

    await expect(
      t.action(api.invoicePdfAction.generate, { token, id }),
    ).rejects.toThrow(/invoice/i);
  });
});

import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
]);

const ISSUED = Date.UTC(2026, 7, 26, 17);

/** An invoice row. Rows written before #66 stored terms; later ones do not. */
function invoiceRow(customerId: Id<"customers">, n: number, terms?: string) {
  return {
    number: `TSWS-TEST${n}`,
    status: "sent" as const,
    customerId,
    issuedAt: ISSUED,
    dueAt: ISSUED + n,
    ...(terms === undefined ? {} : { terms }),
    lineItems: [],
    discountCents: n,
    taxRateBasisPoints: 825,
    paymentsCents: 0,
    createdAt: ISSUED,
    updatedAt: ISSUED,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

test("removes stored payment terms from every invoice, across batches", async () => {
  // The follow-up batches run through the scheduler, which needs fake timers.
  vi.useFakeTimers();
  const t = convexTest(schema, modules);
  // More rows than one batch holds, so the follow-up batches must run too.
  const count = 7;
  const expected = await t.run(async (ctx) => {
    const customerId = await ctx.db.insert("customers", {
      name: "Bishop Fabrication",
      createdAt: ISSUED,
      updatedAt: ISSUED,
    });
    const rows = [];
    for (let n = 1; n <= count; n++) {
      // Every third row has no terms, like an invoice written after #66.
      const terms = n % 3 === 0 ? undefined : "Due upon receipt";
      await ctx.db.insert("invoices", invoiceRow(customerId, n, terms));
      rows.push(invoiceRow(customerId, n));
    }
    return rows;
  });

  const run = async () => {
    await t.mutation(internal.migrations.dropInvoiceTerms, { batchSize: 3 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return t.run((ctx) => ctx.db.query("invoices").collect());
  };
  // Each row is what it was, minus terms: nothing else is touched.
  const strip = ({
    _id,
    _creationTime,
    ...row
  }: {
    _id: unknown;
    _creationTime: number;
  }) => row;

  const once = await run();
  expect(once.map(strip)).toEqual(expected);

  // Running it again is harmless.
  const twice = await run();
  expect(twice).toEqual(once);
});

test("refuses a batch size that could never finish", async () => {
  const t = convexTest(schema, modules);
  for (const batchSize of [0, -1, 2.5]) {
    await expect(
      t.mutation(internal.migrations.dropInvoiceTerms, { batchSize }),
    ).rejects.toThrow(/batchSize/);
  }
});

import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { Permission } from "./lib/permissions";
import schema from "./schema";
import { person } from "./testing.setup";

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
]);

function setup() {
  const t = convexTest(schema, modules);
  rateLimiterComponent.register(t);
  return t;
}

async function signedIn(t: ReturnType<typeof convexTest>) {
  const userId = await t.mutation(internal.auth.createAdminUser, {
    email: "eric@tidwellwelding.com",
  });
  const setupToken = await t.mutation(internal.auth.issueSetupToken, {
    userId,
  });
  await t.mutation(api.auth.setPassword, {
    token: setupToken,
    password: "a-long-enough-password",
  });
  const result = await t.mutation(api.auth.login, {
    email: "eric@tidwellwelding.com",
    password: "a-long-enough-password",
  });
  if (!result.ok || !result.token)
    throw new Error("login failed in test setup");
  return result.token;
}

async function customer(t: ReturnType<typeof convexTest>, token: string) {
  return await t.mutation(api.customers.create, {
    token,
    customer: {
      kind: "company",
      name: "Ashmoor Inc",
      address: "1200 Example Hwy, Granbury TX 76048",
    },
  });
}

describe("packing slips", () => {
  test("a new slip ships to the customer's company and address", async () => {
    const t = setup();
    const token = await signedIn(t);
    const id = await t.mutation(api.packingSlips.create, {
      token,
      for: { customerId: await customer(t, token) },
    });
    const slip = await t.query(api.packingSlips.get, { token, id });
    expect(slip?.number).toMatch(/^PS-\d{6}$/);
    expect(slip?.shipToName).toBe("Ashmoor Inc");
    expect(slip?.shipToAddress).toBe("1200 Example Hwy, Granbury TX 76048");
  });

  test("a second slip the same day gets -2", async () => {
    const t = setup();
    const token = await signedIn(t);
    const customerId = await customer(t, token);
    const first = await t.mutation(api.packingSlips.create, {
      token,
      for: { customerId },
    });
    const second = await t.mutation(api.packingSlips.create, {
      token,
      for: { customerId },
    });
    const a = await t.query(api.packingSlips.get, { token, id: first });
    const b = await t.query(api.packingSlips.get, { token, id: second });
    expect(b?.number).toBe(`${a?.number}-2`);
  });

  test("copying an invoice brings the PO and goods, not the labour", async () => {
    const t = setup();
    const token = await signedIn(t);
    const invoiceId = await t.mutation(api.invoices.create, {
      token,
      for: { customerId: await customer(t, token) },
    });
    await t.mutation(api.invoices.update, {
      token,
      id: invoiceId,
      customerPo: "4500001234",
      lineItems: [
        {
          qty: 36,
          unit: "ea",
          description: "Welded frame",
          rateCents: 4500,
          taxable: true,
        },
        {
          qty: 6,
          unit: "hr",
          description: "Welding labor",
          rateCents: 17500,
          taxable: true,
        },
      ],
    });

    const id = await t.mutation(api.packingSlips.createFromInvoice, {
      token,
      invoiceId,
    });
    const slip = await t.query(api.packingSlips.get, { token, id });
    expect(slip?.customerPo).toBe("4500001234");
    expect(slip?.invoice?._id).toBe(invoiceId);
    expect(slip?.lineItems).toEqual([
      { partNumber: "", description: "Welded frame", qty: 36, unit: "ea" },
    ]);
  });

  test("notes longer than the slip's printed lines are refused", async () => {
    const t = setup();
    const token = await signedIn(t);
    const id = await t.mutation(api.packingSlips.create, {
      token,
      for: { customerId: await customer(t, token) },
    });

    await expect(
      t.mutation(api.packingSlips.update, {
        token,
        id,
        notes: "one\ntwo\nthree\nfour",
      }),
    ).rejects.toThrow("Notes must fit");

    await t.mutation(api.packingSlips.update, {
      token,
      id,
      notes: "one\ntwo\nthree",
    });
    expect((await t.query(api.packingSlips.get, { token, id }))?.notes).toBe(
      "one\ntwo\nthree",
    );
  });

  test("edits are saved and a negative quantity is refused", async () => {
    const t = setup();
    const token = await signedIn(t);
    const id = await t.mutation(api.packingSlips.create, {
      token,
      for: { customerId: await customer(t, token) },
    });
    await t.mutation(api.packingSlips.update, {
      token,
      id,
      shipToName: "Gridmoor",
      shippedVia: "Truck",
      packages: "9",
      lineItems: [
        { partNumber: "2040-1001", description: "", qty: 36, unit: "ea" },
      ],
    });
    const slip = await t.query(api.packingSlips.get, { token, id });
    expect(slip?.shipToName).toBe("Gridmoor");
    expect(slip?.packages).toBe("9");
    expect(slip?.lineItems[0]?.partNumber).toBe("2040-1001");

    await expect(
      t.mutation(api.packingSlips.update, {
        token,
        id,
        lineItems: [{ partNumber: "x", description: "", qty: -1, unit: "ea" }],
      }),
    ).rejects.toThrow(/Line quantity must be/);
  });

  test("billing a slip makes an invoice of what shipped, once", async () => {
    const t = setup();
    const token = await signedIn(t);
    const id = await t.mutation(api.packingSlips.create, {
      token,
      for: { customerId: await customer(t, token) },
    });
    await t.mutation(api.packingSlips.update, {
      token,
      id,
      customerPo: "4500001234",
      lineItems: [
        {
          partNumber: "2040-1001",
          description: "skid frame",
          qty: 36,
          unit: "EA",
        },
        { partNumber: "2040-1002", description: "", qty: 12, unit: "pcs" },
      ],
    });

    const invoiceId = await t.mutation(api.invoices.createFromPackingSlip, {
      token,
      packingSlipId: id,
    });
    const invoice = await t.query(api.invoices.get, { token, id: invoiceId });
    expect(invoice?.customerPo).toBe("4500001234");
    expect(invoice?.lineItems).toEqual([
      {
        qty: 36,
        unit: "ea",
        description: "2040-1001 skid frame",
        rateCents: 0,
        taxable: true,
      },
      {
        qty: 12,
        unit: "ea",
        description: "2040-1002",
        rateCents: 0,
        taxable: true,
      },
    ]);
    const slip = await t.query(api.packingSlips.get, { token, id });
    expect(slip?.invoice?._id).toBe(invoiceId);

    await expect(
      t.mutation(api.invoices.createFromPackingSlip, {
        token,
        packingSlipId: id,
      }),
    ).rejects.toThrow(/already bills this packing slip/);
  });

  test("nothing is readable without a session", async () => {
    const t = setup();
    await expect(
      t.query(api.packingSlips.list, { token: "not-a-session" }),
    ).rejects.toThrow(/Not signed in/);
  });
});

describe("packing slip dates are held to the shared rules", () => {
  test("a ship date in a year nobody could mean is refused", async () => {
    const t = setup();
    const token = await signedIn(t);
    const id = await t.mutation(api.packingSlips.create, {
      token,
      for: { customerId: await customer(t, token) },
    });
    const before = (await t.query(api.packingSlips.get, { token, id }))
      ?.shippedAt;
    // Year 5: what a date box sends when someone types "0005".
    const yearFive = new Date(Date.UTC(2000, 2, 14, 18)).setUTCFullYear(5);
    for (const [shippedAt, said] of [
      [yearFive, "Ship date needs a year from 2000 to 2100."],
      [1e300, "Ship date is not a date."],
    ] as const) {
      const error = await t
        .mutation(api.packingSlips.update, { token, id, shippedAt })
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(ConvexError);
      expect((error as ConvexError<string>).data).toBe(said);
    }
    expect(
      (await t.query(api.packingSlips.get, { token, id }))?.shippedAt,
    ).toBe(before);

    const shippedAt = Date.UTC(2027, 2, 14, 18);
    await t.mutation(api.packingSlips.update, { token, id, shippedAt });
    expect(
      (await t.query(api.packingSlips.get, { token, id }))?.shippedAt,
    ).toBe(shippedAt);
  });
});

describe("billing a packing slip with a quantity from before the limits", () => {
  const REFUSED =
    "Invoice not made. The quantity on line 2 can't be used. It must be 0, or from 0.0001 to 1,000,000. Someone who can edit this packing slip has to correct it first.";
  /** Lines as they were stored then: without ids, and not checked. */
  const lines = (...quantities: number[]) =>
    quantities.map((qty) => ({
      partNumber: "P-1",
      description: "Washer",
      qty,
      unit: "ea",
    }));

  async function shop() {
    const t = setup();
    const owner = await person(t, "owner");
    const manager = await person(t, "manager");
    const override = (permission: Permission, effect: "grant" | "deny") =>
      t.run((ctx) =>
        ctx.db.insert("permissionOverrides", {
          userId: manager.id,
          permission,
          effect,
          reason: "test",
          grantedBy: owner.id,
          createdAt: 1,
        }),
      );
    // Makes invoices, but edits no packing slip.
    await override("financials.write", "grant");
    await override("jobs.write", "deny");
    const slip = await t.mutation(api.packingSlips.create, {
      token: owner.token,
      for: { customerId: await customer(t, owner.token) },
    });
    const store = (over: Partial<Doc<"packingSlips">>) =>
      t.run((ctx) => ctx.db.patch(slip, over));
    const bill = (token: string) =>
      t.mutation(api.invoices.createFromPackingSlip, {
        token,
        packingSlipId: slip,
      });
    /** What it said to the person at the screen, or null when it went through. */
    const refusal = (token: string) =>
      bill(token).then(
        () => null,
        (err: unknown) => {
          expect(err).toBeInstanceOf(ConvexError);
          return (err as ConvexError<string>).data;
        },
      );
    const written = () =>
      t.run(async (ctx) => [
        await ctx.db.query("invoices").collect(),
        await ctx.db.query("packingSlips").collect(),
        await ctx.db.query("auditLog").collect(),
      ]);
    const setStatus = (id: Id<"invoices">, status: "void") =>
      t.mutation(api.invoices.setStatus, {
        token: owner.token,
        id,
        status,
        reason: "Billed the wrong job",
      });
    return {
      t,
      owner,
      manager,
      override,
      store,
      bill,
      refusal,
      written,
      setStatus,
    };
  }

  test.each([2_000_000, 1_000_000.5, 0.00001, -1])(
    "%d is refused in words, and nothing is written, billed before or not",
    async (qty) => {
      const { owner, store, bill, refusal, written, setStatus } = await shop();
      const refused = async () => {
        await store({ lineItems: lines(1, qty) });
        const before = await written();
        expect(await refusal(owner.token)).toBe(REFUSED);
        expect(await written()).toEqual(before);
      };
      await refused();
      await store({ lineItems: lines(1) });
      await setStatus(await bill(owner.token), "void");
      await refused();
    },
  );

  test.each(["owner", "manager"] as const)(
    "a %s bills it once corrected, up to the very limits, and again after a void one",
    async (who) => {
      const { t, store, bill, refusal, setStatus, override, ...people } =
        await shop();
      const { token } = people[who];
      await override("jobs.read.all", "grant");
      // Two wrong lines: the first is named.
      await store({ lineItems: lines(1, 2_000_000, -1) });
      expect(await refusal(token)).toBe(REFUSED);

      await store({ lineItems: lines(0, 0.0001, 1_000_000) });
      const first = await bill(token);
      await setStatus(first, "void");
      const again = await bill(token);
      expect(again).not.toBe(first);
      const made = await t.run((ctx) => ctx.db.get(again));
      expect(made?.lineItems.map(({ qty }) => qty)).toEqual([
        0, 0.0001, 1_000_000,
      ]);
    },
  );

  test("says nothing of its lines before every other reason to refuse", async () => {
    const { owner, manager, override, store, bill, refusal, setStatus } =
      await shop();
    const first = await bill(owner.token);
    await store({ lineItems: lines(1, 2_000_000), archivedAt: 1 });
    expect(await refusal(manager.token)).toMatch(/access/);
    await override("jobs.read.all", "grant");
    expect(await refusal(manager.token)).toMatch(/archived/);
    await store({ archivedAt: undefined });
    expect(await refusal(manager.token)).toMatch(/already bills this/);
    await store({ invoiceId: undefined });
    expect(await refusal(manager.token)).toMatch(/already bills the same/);
    await setStatus(first, "void");
    expect(await refusal(manager.token)).toBe(REFUSED);
  });
});

describe("a packing slip from an invoice with a quantity from before the limits", () => {
  const refused = (line: number) =>
    `Packing slip not made. The quantity on line ${line} can't be used. It must be 0, or from 0.0001 to 1,000,000. Someone who can edit this invoice has to correct it first.`;
  type Line = Doc<"invoices">["lineItems"][number];
  /** As they were stored then: without ids, and not checked. */
  const line = (qty: number, unit: Line["unit"] = "ea"): Line => ({
    qty,
    unit,
    description: "Bracket",
    rateCents: 100,
    taxable: true,
  });

  const RIGHTS = ["jobs.write", "jobs.read.all", "financials.read"] as const;

  async function shop(rights: readonly Permission[] = RIGHTS) {
    const t = setup();
    const owner = await person(t, "owner");
    // Makes packing slips, but edits no invoice.
    const manager = await person(t, "manager");
    const grant = (permission: Permission) =>
      t.run((ctx) =>
        ctx.db.insert("permissionOverrides", {
          userId: manager.id,
          permission,
          effect: "grant",
          reason: "test",
          grantedBy: owner.id,
          createdAt: 1,
        }),
      );
    for (const right of rights) await grant(right);
    const customerId = await customer(t, owner.token);
    const invoice = await t.mutation(api.invoices.create, {
      token: owner.token,
      for: { customerId },
    });
    const store = (over: Partial<Doc<"invoices">>) =>
      t.run((ctx) => ctx.db.patch(invoice, over));
    const pack = () =>
      t.mutation(api.packingSlips.createFromInvoice, {
        token: manager.token,
        invoiceId: invoice,
      });
    /** What it said to the person at the screen, or null when it went through. */
    const refusal = () =>
      pack().then(
        () => null,
        (err: unknown) =>
          err instanceof ConvexError ? err.data : `Not for people: ${err}`,
      );
    return { t, owner, grant, customerId, invoice, store, pack, refusal };
  }

  test.each([2_000_000, 1_000_000.5, 0.00001, -1])(
    "%d is refused in words, and nothing is written, with a slip already or not",
    async (qty) => {
      const { t, store, pack, refusal } = await shop();
      const written = () =>
        t.run(async (ctx) => [
          await ctx.db.query("packingSlips").collect(),
          await ctx.db.query("invoices").collect(),
          await ctx.db.query("auditLog").collect(),
        ]);
      const isRefused = async () => {
        await store({ lineItems: [line(1), line(qty)] });
        const before = await written();
        expect(await refusal()).toBe(refused(2));
        expect(await written()).toEqual(before);
      };
      await isRefused();
      await store({ lineItems: [line(1)] });
      await pack();
      await isRefused();
    },
  );

  test("goes through once corrected, up to the very limits, whatever an hour line says", async () => {
    const { t, invoice, store, pack, refusal } = await shop();
    // The hour line stays behind, but the page numbers it. Of the two wrong
    // lines that would be copied, the first is named.
    const labor = line(2_000_000, "hr");
    await store({ lineItems: [line(1), labor, line(-1), line(0.00001)] });
    expect(await refusal()).toBe(refused(3));

    await store({
      lineItems: [line(0), labor, line(0.0001), line(1_000_000, "ft")],
    });
    const slip = await pack();
    const made = await t.run(async (ctx) => ({
      slip: await ctx.db.get(slip),
      invoice: await ctx.db.get(invoice),
    }));
    expect(made.slip?.number).toMatch(/^PS-\d{6}$/);
    expect(made.slip?.lineItems.map(({ qty, unit }) => [qty, unit])).toEqual([
      [0, "ea"],
      [0.0001, "ea"],
      [1_000_000, "ft"],
    ]);
    expect(made.invoice?.packingSlipIds).toEqual([slip]);
  });

  test("says nothing of its lines before every other reason to refuse", async () => {
    const { t, owner, grant, customerId, store, refusal } = await shop([]);
    const jobId = await t.mutation(api.jobs.create, {
      token: owner.token,
      customerId,
      title: "Dock rail",
    });
    const elsewhere = await t.mutation(api.customers.create, {
      token: owner.token,
      customer: { kind: "company", name: "Hollis Farms" },
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(jobId, { archivedAt: 1, customerId: elsewhere });
      await ctx.db.delete(customerId);
    });
    // Everything is wrong at once, then put right in the order it is told.
    await store({
      lineItems: [line(1), line(2_000_000)],
      jobId,
      archivedAt: 1,
      status: "void",
      milestone: { id: "deposit", taxCents: 0 },
    });

    for (const right of RIGHTS) {
      expect(await refusal()).toMatch(/access/);
      await grant(right);
    }
    expect(await refusal()).toMatch(/That invoice is archived/);
    await store({ archivedAt: undefined });
    expect(await refusal()).toMatch(/That invoice is void/);
    await store({ status: "sent" });
    expect(await refusal()).toMatch(/bills a proposal milestone/);
    await store({ milestone: undefined });
    expect(await refusal()).toMatch(/That customer no longer exists/);
    await store({ customerId: elsewhere });
    expect(await refusal()).toMatch(/That job is archived/);
    await t.run((ctx) => ctx.db.patch(jobId, { archivedAt: undefined }));
    expect(await refusal()).toBe(refused(2));
  });
});

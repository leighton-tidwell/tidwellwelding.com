import type { FunctionArgs } from "convex/server";
import { beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { archiveAll, person, setup, type T } from "./testing.setup";

const LINE = {
  qty: 2,
  unit: "ea" as const,
  description: "Guard rail section",
  rateCents: 45000,
  taxable: false,
};

let t: T;
let token: string;
let customerId: Id<"customers">;
let jobId: Id<"jobs">;

beforeEach(async () => {
  t = setup();
  token = (await person(t, "owner")).token;
  customerId = await t.mutation(api.customers.create, {
    token,
    customer: { kind: "company", name: "Carvell Grocers" },
  });
  jobId = await t.mutation(api.jobs.create, {
    token,
    customerId,
    title: "Dock rail",
  });
});

const WHY = "Billed the wrong job";
type Ref = FunctionArgs<typeof api.archive.set>["record"];
const archive = (record: Ref) =>
  t.mutation(api.archive.set, {
    token,
    record,
    archived: true,
    reason: { kind: "mistake" },
  });
const restore = (record: Ref) =>
  t.mutation(api.archive.set, { token, record, archived: false, reason: WHY });

const archiveJob = () =>
  archiveAll(t, { token, root: { kind: "job", id: jobId } });
/** As jobs were archived before everything on them went too. */
const archiveJobAlone = () =>
  t.run((ctx) => ctx.db.patch(jobId, { archivedAt: 1 }));

/** A priced quote, invoice and packing slip on the job. */
async function paperwork() {
  const quote = await t.mutation(api.shopQuotes.create, { token, jobId });
  await t.mutation(api.shopQuotes.update, {
    token,
    id: quote,
    lineItems: [LINE],
  });
  const invoice = await t.mutation(api.invoices.createFromQuote, {
    token,
    quoteId: quote,
  });
  const slip = await t.mutation(api.packingSlips.create, {
    token,
    for: { jobId },
  });
  return { quote, invoice, slip };
}

const jobPage = async () => {
  const page = await t.query(api.jobs.get, { token, id: jobId });
  return {
    quotes: page?.quotes?.length,
    invoices: page?.invoices?.length,
    slips: page?.packingSlips.length,
  };
};
const customerPage = async () => {
  const page = await t.query(api.customers.get, { token, id: customerId });
  return {
    jobs: page?.jobs?.length,
    quotes: page?.quotes?.length,
    invoices: page?.invoices?.length,
    slips: page?.packingSlips?.length,
    billedCents: page?.billedCents,
  };
};

const request = (fields: { jobId?: Id<"jobs"> } = {}) =>
  t.run((ctx) =>
    ctx.db.insert("quoteRequests", {
      requestId: "Q-26-1001",
      name: "Dana Whitfield",
      phone: "555-0101",
      job: { type: "Repair", desc: "Dock rail" },
      slot: "Morning",
      status: "new",
      customerId,
      createdAt: 1,
      ...fields,
    }),
  );

describe("archiving", () => {
  test("takes paperwork off the job and customer pages and out of the total, and restoring brings it back", async () => {
    const { quote, invoice, slip } = await paperwork();
    await t.mutation(api.invoices.setStatus, {
      token,
      id: invoice,
      status: "sent",
    });
    const before = [await jobPage(), await customerPage()];
    expect(before[1]).toMatchObject({ invoices: 1, billedCents: 90000 });

    // Only a billed invoice is in the total, and archiving one is refused, so
    // this one is put away behind that check.
    await t.run((ctx) => ctx.db.patch(invoice, { archivedAt: Date.now() }));
    await archive({ kind: "quote", id: quote });
    await archive({ kind: "slip", id: slip });
    expect(await jobPage()).toEqual({ quotes: 0, invoices: 0, slips: 0 });
    expect(await customerPage()).toEqual({
      jobs: 1,
      quotes: 0,
      invoices: 0,
      slips: 0,
      billedCents: 0,
    });

    await restore({ kind: "slip", id: slip });
    await restore({ kind: "quote", id: quote });
    await restore({ kind: "invoice", id: invoice });
    expect([await jobPage(), await customerPage()]).toEqual(before);
  });

  test("a void invoice leaves the job and customer pages too", async () => {
    const { invoice } = await paperwork();
    await t.mutation(api.invoices.setStatus, {
      token,
      id: invoice,
      status: "void",
      reason: WHY,
    });
    expect((await jobPage()).invoices).toBe(0);
    expect((await customerPage()).invoices).toBe(0);
  });

  test("an archived record is marked in its own list and its number is not used again", async () => {
    const { slip } = await paperwork();
    await archive({ kind: "slip", id: slip });
    const next = await t.mutation(api.packingSlips.create, {
      token,
      for: { jobId },
    });
    const rows = await t.query(api.packingSlips.list, { token });
    expect(rows.map((r) => [r._id, r.archived])).toEqual([
      [next, false],
      [slip, true],
    ]);
    expect(rows[0]?.number).not.toBe(rows[1]?.number);
  });

  test("an archived record takes no changes until it is restored", async () => {
    const quote = await t.mutation(api.shopQuotes.create, { token, jobId });
    await archive({ kind: "quote", id: quote });
    const refused = "That quote is archived. Restore it first.";
    await expect(
      t.mutation(api.shopQuotes.update, { token, id: quote, notes: "x" }),
    ).rejects.toThrow(refused);
    await expect(
      t.mutation(api.shopQuotes.setStatus, {
        token,
        id: quote,
        status: "sent",
      }),
    ).rejects.toThrow(refused);
    await expect(
      t.mutation(api.invoices.createFromQuote, { token, quoteId: quote }),
    ).rejects.toThrow(refused);
  });

  test("it takes the permission that changes the record", async () => {
    const { slip, quote } = await paperwork();
    const manager = await person(t, "manager");
    await expect(
      t.mutation(api.archive.set, {
        token: manager.token,
        record: { kind: "quote", id: quote },
        archived: true,
      }),
    ).rejects.toThrow("You do not have access to that.");
    const worker = await person(t, "employee");
    await expect(
      t.mutation(api.archive.set, {
        token: worker.token,
        record: { kind: "slip", id: slip },
        archived: true,
      }),
    ).rejects.toThrow("You do not have access to that.");
  });
});

describe("who finds archived records in a list", () => {
  /** One archived record of each kind. The job is archived last: nothing can be
   * made for it after. */
  beforeEach(async () => {
    const { quote, invoice, slip } = await paperwork();
    await archive({ kind: "invoice", id: invoice });
    await archive({ kind: "quote", id: quote });
    await archive({ kind: "slip", id: slip });
    await archiveJob();
    await t.run((ctx) => ctx.db.patch(customerId, { status: "archived" }));
  });

  const LISTS = {
    job: api.jobs.list,
    quote: api.shopQuotes.list,
    invoice: api.invoices.list,
    slip: api.packingSlips.list,
    customer: api.customers.list,
  };
  /** How many rows each list gives this person. */
  const counts = async (who: string, kinds: (keyof typeof LISTS)[]) =>
    Object.fromEntries(
      await Promise.all(
        kinds.map(async (kind) => [
          kind,
          (await t.query(LISTS[kind], { token: who })).length,
        ]),
      ),
    );

  test("an owner does, and HR, who only reads jobs, slips and customers, does not", async () => {
    expect(
      await counts(token, ["job", "quote", "invoice", "slip", "customer"]),
    ).toEqual({ job: 1, quote: 1, invoice: 1, slip: 1, customer: 1 });
    const hr = await person(t, "hr");
    expect(await counts(hr.token, ["job", "slip", "customer"])).toEqual({
      job: 0,
      slip: 0,
      customer: 0,
    });
  });

  test("each of them comes with when, by whom and why it was put away", async () => {
    const putAway = {
      at: expect.any(Number),
      by: expect.stringMatching(/./),
      reason: { kind: "mistake" },
    };
    await archive({ kind: "request", id: await request() });
    for (const [kind, list] of Object.entries({
      ...LISTS,
      request: api.adminQuotes.list,
    })) {
      if (kind === "customer") continue;
      expect(await t.query(list, { token }), kind).toEqual([
        expect.objectContaining({ putAway }),
      ]);
    }
  });

  test("a customer does too, once that is written down", async () => {
    const line = async () =>
      (await t.query(api.customers.list, { token }))[0]?.putAway;
    expect(await line()).toEqual({ at: null, by: null, reason: null });

    const root = { kind: "customer", id: customerId } as const;
    await archiveAll(t, { token, root, archived: false });
    expect(await line()).toBeUndefined();
    await archiveAll(t, { token, root, reason: { kind: "duplicate" } });
    expect(await line()).toEqual({
      at: expect.any(Number),
      by: expect.stringMatching(/./),
      reason: { kind: "duplicate" },
    });
  });

  test("being on the job is not enough, for a manager or a worker", async () => {
    for (const role of ["manager", "employee"] as const) {
      const who = await person(t, role);
      await t.run((ctx) =>
        ctx.db.insert("jobAssignments", {
          jobId,
          userId: who.id,
          from: 1,
          assignedBy: who.id,
        }),
      );
      expect(await counts(who.token, ["job"])).toEqual({ job: 0 });
    }
  });

  test("the permission decides, not the role", async () => {
    const hr = await person(t, "hr");
    await t.run(async (ctx) => {
      for (const permission of ["financials.read", "jobs.write"] as const) {
        await ctx.db.insert("permissionOverrides", {
          userId: hr.id,
          permission,
          effect: "grant",
          reason: "test",
          grantedBy: hr.id,
          createdAt: 1,
        });
      }
    });
    expect(await counts(hr.token, ["job", "quote", "invoice", "slip"])).toEqual(
      { job: 1, quote: 0, invoice: 0, slip: 1 },
    );
  });
});

describe("archiving money records", () => {
  const setInvoice = (
    id: Id<"invoices">,
    status: "sent" | "paid" | "void" | "draft",
    reason?: string,
  ) => t.mutation(api.invoices.setStatus, { token, id, status, reason });

  test("an unpaid invoice goes, sent or not, and one that was paid stays", async () => {
    const { invoice } = await paperwork();
    await setInvoice(invoice, "paid");
    const put = () => archive({ kind: "invoice", id: invoice });
    await expect(put()).rejects.toThrow("has a payment on it");
    await setInvoice(invoice, "sent", WHY);
    await put();
    expect((await customerPage()).billedCents).toBe(0);
    await restore({ kind: "invoice", id: invoice });
    expect((await customerPage()).billedCents).toBe(90_000);
  });

  test("a deposit keeps an invoice in sight, even a void one", async () => {
    const { invoice } = await paperwork();
    await t.mutation(api.invoices.update, {
      token,
      id: invoice,
      paymentsCents: 100,
    });
    await setInvoice(invoice, "void", WHY);
    await expect(archive({ kind: "invoice", id: invoice })).rejects.toThrow(
      "has a payment on it",
    );
  });

  test("a billed quote stays until its invoice goes", async () => {
    const { quote, invoice } = await paperwork();
    await expect(archive({ kind: "quote", id: quote })).rejects.toThrow(
      "bills this quote",
    );
    await archive({ kind: "invoice", id: invoice });
    await archive({ kind: "quote", id: quote });
    expect((await jobPage()).quotes).toBe(0);
  });

  test("a quote never ends up with two live invoices", async () => {
    const { quote, invoice } = await paperwork();
    await archive({ kind: "invoice", id: invoice });
    const second = await t.mutation(api.invoices.createFromQuote, {
      token,
      quoteId: quote,
    });
    expect(second).not.toBe(invoice);
    await expect(restore({ kind: "invoice", id: invoice })).rejects.toThrow(
      "already bills the same quote",
    );

    await t.mutation(api.invoices.setStatus, {
      token,
      id: second,
      status: "void",
      reason: WHY,
    });
    await restore({ kind: "invoice", id: invoice });
    await expect(
      t.mutation(api.invoices.setStatus, {
        token,
        id: second,
        status: "draft",
        reason: WHY,
      }),
    ).rejects.toThrow("already bills the same quote");
  });

  test("a packing slip can be billed again once its invoice is archived", async () => {
    const slip = await t.mutation(api.packingSlips.create, {
      token,
      for: { jobId },
    });
    const bill = () =>
      t.mutation(api.invoices.createFromPackingSlip, {
        token,
        packingSlipId: slip,
      });
    const first = await bill();
    await expect(bill()).rejects.toThrow("already bills this packing slip");
    await archive({ kind: "invoice", id: first });
    const page = await t.query(api.packingSlips.get, { token, id: slip });
    expect(page?.invoice).toBeNull();
    expect(await bill()).not.toBe(first);
  });
});

describe("one job of work is billed once", () => {
  const setStatus = (id: Id<"invoices">, status: "draft" | "void") =>
    t.mutation(api.invoices.setStatus, { token, id, status, reason: WHY });

  test("two invoices for the same packing slip are never both live", async () => {
    const slip = await t.mutation(api.packingSlips.create, {
      token,
      for: { jobId },
    });
    const bill = () =>
      t.mutation(api.invoices.createFromPackingSlip, {
        token,
        packingSlipId: slip,
      });
    const first = await bill();
    await archive({ kind: "invoice", id: first });
    const second = await bill();
    const refused = "already bills the same packing slip";
    await expect(restore({ kind: "invoice", id: first })).rejects.toThrow(
      refused,
    );
    await setStatus(second, "void");
    await restore({ kind: "invoice", id: first });
    await expect(setStatus(second, "draft")).rejects.toThrow(refused);
  });

  test("a quote billed again through its packing slip can't be billed a third time", async () => {
    const { quote, invoice } = await paperwork();
    const slip = await t.mutation(api.packingSlips.createFromInvoice, {
      token,
      invoiceId: invoice,
    });
    await setStatus(invoice, "void");
    const second = await t.mutation(api.invoices.createFromPackingSlip, {
      token,
      packingSlipId: slip,
    });
    // It has the slip's lines and no prices, so it is not the quote's invoice.
    const { number } = await t.run(
      async (ctx) => (await ctx.db.get(second)) as Doc<"invoices">,
    );
    await expect(
      t.mutation(api.invoices.createFromQuote, { token, quoteId: quote }),
    ).rejects.toThrow(`Invoice ${number} bills what shipped on this quote`);
    expect(
      (await t.query(api.shopQuotes.get, { token, id: quote }))?.invoice,
    ).toBeNull();
    await expect(setStatus(invoice, "draft")).rejects.toThrow("already bills");
  });

  // Slips made from an invoice are parts of it, so they must not make two
  // invoices for the whole quote look like bills for different goods.
  for (const how of ["void", "archive"] as const) {
    const putAway = (id: Id<"invoices">) =>
      how === "void" ? setStatus(id, "void") : archive({ kind: "invoice", id });

    test(`a quote's first invoice stays put away (${how}) while a second bills it, slips or not`, async () => {
      const { quote, invoice: first } = await paperwork();
      const ship = (invoiceId: Id<"invoices">) =>
        t.mutation(api.packingSlips.createFromInvoice, { token, invoiceId });
      const slip = await ship(first);
      await putAway(first);
      const second = await t.mutation(api.invoices.createFromQuote, {
        token,
        quoteId: quote,
      });
      expect(second).not.toBe(first);
      await ship(second);

      const refused = "already bills the same quote";
      await expect(
        how === "void"
          ? setStatus(first, "draft")
          : restore({ kind: "invoice", id: first }),
      ).rejects.toThrow(refused);
      await expect(
        t.mutation(api.invoices.createFromPackingSlip, {
          token,
          packingSlipId: slip,
        }),
      ).rejects.toThrow(refused);
    });
  }

  test("a slip and the slip made from its invoice are not both billed", async () => {
    const slip = await t.mutation(api.packingSlips.create, {
      token,
      for: { jobId },
    });
    const bill = (packingSlipId: Id<"packingSlips">) =>
      t.mutation(api.invoices.createFromPackingSlip, { token, packingSlipId });
    const first = await bill(slip);
    const copy = await t.mutation(api.packingSlips.createFromInvoice, {
      token,
      invoiceId: first,
    });
    await setStatus(first, "void");
    await bill(copy);
    await expect(bill(slip)).rejects.toThrow(
      "already bills the same packing slip",
    );
  });

  test.each(["copy first", "original first"])(
    "nor when their invoice is from before it kept its slip: %s",
    async (order) => {
      const slip = await t.mutation(api.packingSlips.create, {
        token,
        for: { jobId },
      });
      const bill = (packingSlipId: Id<"packingSlips">) =>
        t.mutation(api.invoices.createFromPackingSlip, {
          token,
          packingSlipId,
        });
      const old = await bill(slip);
      await t.run((ctx) =>
        ctx.db.patch(old, {
          fromPackingSlipId: undefined,
          packingSlipIds: undefined,
        }),
      );
      const copy = await t.mutation(api.packingSlips.createFromInvoice, {
        token,
        invoiceId: old,
      });
      await setStatus(old, "void");
      const [one, other] = order === "copy first" ? [copy, slip] : [slip, copy];
      await bill(one);
      await expect(bill(other)).rejects.toThrow(
        "already bills the same packing slip",
      );
    },
  );

  test("a voided invoice that shipped in parts can be billed part by part", async () => {
    const { invoice } = await paperwork();
    const ship = () =>
      t.mutation(api.packingSlips.createFromInvoice, {
        token,
        invoiceId: invoice,
      });
    const slips = [await ship(), await ship()];
    await setStatus(invoice, "void");
    for (const packingSlipId of slips) {
      await t.mutation(api.invoices.createFromPackingSlip, {
        token,
        packingSlipId,
      });
    }
    await expect(setStatus(invoice, "draft")).rejects.toThrow(
      "already bills the same packing slip",
    );
  });
});

test("a void invoice can't be changed or shipped until it is a draft again", async () => {
  const { invoice } = await paperwork();
  await t.mutation(api.invoices.setStatus, {
    token,
    id: invoice,
    status: "void",
    reason: WHY,
  });
  const edit = () =>
    t.mutation(api.invoices.update, { token, id: invoice, customerPo: "PO 9" });
  await expect(edit()).rejects.toThrow("That invoice is void.");
  await expect(
    t.mutation(api.packingSlips.createFromInvoice, {
      token,
      invoiceId: invoice,
    }),
  ).rejects.toThrow("That invoice is void.");
  await t.mutation(api.invoices.setStatus, {
    token,
    id: invoice,
    status: "draft",
    reason: WHY,
  });
  await edit();
});

test("archiving, restoring and a document's status are on the audit log", async () => {
  const { quote, slip, invoice } = await paperwork();
  await archive({ kind: "slip", id: slip });
  await restore({ kind: "slip", id: slip });
  await t.mutation(api.invoices.setStatus, {
    token,
    id: invoice,
    status: "sent",
  });
  const rows = await t.run((ctx) => ctx.db.query("auditLog").collect());
  expect(
    rows.filter((r) => r.recordId).map((r) => [r.action, r.recordId]),
  ).toEqual([
    ["invoice.create", invoice],
    // Billing it accepted it.
    ["quote.status", quote],
    ["slip.archive", slip],
    ["slip.restore", slip],
    ["invoice.status", invoice],
  ]);
  expect(rows.at(-1)).toMatchObject({ before: "draft", after: "sent" });
});

test("an archived document can't be turned into a PDF", async () => {
  const { quote, invoice, slip } = await paperwork();
  await archive({ kind: "invoice", id: invoice });
  await archive({ kind: "quote", id: quote });
  await archive({ kind: "slip", id: slip });
  for (const made of [
    () => t.action(api.invoicePdfAction.generate, { token, id: invoice }),
    () => t.action(api.invoicePdfAction.generateQuote, { token, id: quote }),
    () => t.action(api.packingSlipPdfAction.generate, { token, id: slip }),
  ]) {
    await expect(made()).rejects.toThrow("is archived. Restore it first.");
  }
});

test("an archived customer gets no new job, invoice or packing slip", async () => {
  const id = await request();
  const other = await t.mutation(api.customers.create, {
    token,
    customer: { kind: "company", name: "Orchard Tool" },
  });
  await archiveAll(t, { token, root: { kind: "customer", id: other } });
  await archiveAll(t, { token, root: { kind: "customer", id: customerId } });
  await t.run((ctx) =>
    ctx.db.patch(id, { archivedAt: undefined, customerId: undefined }),
  );
  for (const made of [
    () => t.mutation(api.jobs.create, { token, customerId, title: "Gate" }),
    () => t.mutation(api.invoices.create, { token, for: { customerId } }),
    () => t.mutation(api.packingSlips.create, { token, for: { customerId } }),
    () =>
      t.mutation(api.adminQuotes.createCustomerFromQuote, {
        token,
        id,
        linkTo: other,
      }),
  ]) {
    await expect(made()).rejects.toThrow("That customer is archived.");
  }
});

test("someone who can't see every packing slip can't write one", async () => {
  const { slip } = await paperwork();
  const worker = await person(t, "employee");
  await t.mutation(api.people.setOverride, {
    token,
    userId: worker.id,
    permission: "jobs.write",
    effect: "grant",
    reason: "Keeps job notes.",
  });
  for (const written of [
    () =>
      t.mutation(api.packingSlips.create, {
        token: worker.token,
        for: { jobId },
      }),
    () =>
      t.mutation(api.packingSlips.update, {
        token: worker.token,
        id: slip,
        shipToName: "Yard",
      }),
    () =>
      t.mutation(api.archive.set, {
        token: worker.token,
        record: { kind: "slip", id: slip },
        archived: true,
      }),
  ]) {
    await expect(written()).rejects.toThrow("do not have access");
  }
});

describe("archiving a job", () => {
  test("takes no new work", async () => {
    await archiveJob();
    const refused = "That job is archived. Restore it first.";
    await expect(
      t.mutation(api.shopQuotes.create, { token, jobId }),
    ).rejects.toThrow(refused);
    await expect(
      t.mutation(api.jobs.update, { token, id: jobId, title: "New" }),
    ).rejects.toThrow(refused);
  });

  test("keeps its status and its crew", async () => {
    const quote = await t.mutation(api.shopQuotes.create, { token, jobId });
    const worker = await person(t, "employee");
    await t.mutation(api.jobs.assign, { token, jobId, userId: worker.id });
    await archiveJobAlone();
    await t.mutation(api.shopQuotes.setStatus, {
      token,
      id: quote,
      status: "accepted",
    });
    const [row] = await t.run((ctx) =>
      ctx.db.query("jobAssignments").collect(),
    );
    if (!row) throw new Error("nobody on the job");
    await expect(
      t.mutation(api.jobs.unassign, { token, assignmentId: row._id }),
    ).rejects.toThrow("That job is archived.");
    const job = await t.run((ctx) => ctx.db.get(jobId));
    expect(job?.status).toBe("quoted");
  });

  test("takes no added time, and time already on it can still be corrected", async () => {
    const worker = await person(t, "employee");
    await t.mutation(api.jobs.assign, { token, jobId, userId: worker.id });
    const startedAt = Date.now() - 3 * 3_600_000;
    const span = { startedAt, endedAt: startedAt + 3_600_000 };
    const work = { kind: "job" as const, jobId };
    const add = (fields: { startedAt: number; endedAt: number }) =>
      t.mutation(api.timeClock.addEntry, {
        token,
        userId: worker.id,
        ...fields,
        work,
        reason: "Missed punch.",
      });
    const entryId = await add(span);
    await archiveJob();
    expect(
      await t.query(api.timeClock.jobsOf, { token, userId: worker.id }),
    ).toEqual([]);
    await expect(
      add({ startedAt: span.endedAt, endedAt: span.endedAt + 60_000 }),
    ).rejects.toThrow("archived");
    await t.mutation(api.timeClock.editEntry, {
      token,
      entryId,
      seen: { ...span, jobId },
      startedAt,
      endedAt: span.endedAt - 60_000,
      work,
      reason: "Left early.",
    });
  });

  test("leaves the job picker, and nobody can clock in to it", async () => {
    const worker = await person(t, "employee");
    await t.mutation(api.jobs.assign, { token, jobId, userId: worker.id });
    const mine = { token: worker.token };
    expect(await t.query(api.timeClock.myJobs, mine)).toHaveLength(1);
    await archiveJob();
    expect(await t.query(api.timeClock.myJobs, mine)).toEqual([]);
    await expect(
      t.mutation(api.timeClock.clockIn, { ...mine, jobId }),
    ).rejects.toThrow("That job is no longer taking time.");
  });
});

describe("archiving around a website request", () => {
  test("an archived quote frees its request for a new one, and cannot come back beside it", async () => {
    const id = await request({ jobId });
    const first = await t.mutation(api.adminQuotes.createQuote, { token, id });
    await archive({ kind: "quote", id: first });
    expect(await t.query(api.adminQuotes.get, { token, id })).toMatchObject({
      quote: null,
      status: "new",
    });
    const [row] = await t.query(api.adminQuotes.list, { token });
    expect(row?.quoteNumber).toBeUndefined();
    expect(row?.status).toBe("new");

    const second = await t.mutation(api.adminQuotes.createQuote, { token, id });
    expect(second).not.toBe(first);
    await expect(restore({ kind: "quote", id: first })).rejects.toThrow(
      "already answers the same request",
    );
  });

  test("an archived request is marked and leaves its job page", async () => {
    const id = await request({ jobId });
    await archive({ kind: "request", id });
    const [row] = await t.query(api.adminQuotes.list, { token });
    expect(row?.archived).toBe(true);
    const page = await t.query(api.jobs.get, { token, id: jobId });
    expect(page?.request).toBeNull();
    await expect(
      t.mutation(api.adminQuotes.createQuote, { token, id }),
    ).rejects.toThrow("That quote request is archived. Restore it first.");
  });

  test("a new quote does not land on an archived job", async () => {
    const id = await request({ jobId });
    await archiveJobAlone();
    const quote = await t.mutation(api.adminQuotes.createQuote, { token, id });
    const page = await t.query(api.shopQuotes.get, { token, id: quote });
    expect(page?.job?._id).not.toBe(jobId);
  });
});

test("a link that is cut short finds nothing, and is no server error", async () => {
  const id = jobId.slice(0, -4);
  for (const { get } of [
    api.jobs,
    api.shopQuotes,
    api.invoices,
    api.packingSlips,
    api.customers,
    api.adminQuotes,
  ])
    expect(await t.query(get, { token, id })).toBeNull();
});

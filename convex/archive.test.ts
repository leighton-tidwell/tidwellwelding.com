import type { FunctionArgs } from "convex/server";
import { beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { person, setup, type T } from "./testing.setup";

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

type Ref = FunctionArgs<typeof api.archive.set>["record"];
const archive = (record: Ref) =>
  t.mutation(api.archive.set, { token, record, archived: true });
const restore = (record: Ref) =>
  t.mutation(api.archive.set, { token, record, archived: false });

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
    const before = [await jobPage(), await customerPage()];
    expect(before[1]).toMatchObject({ invoices: 1, billedCents: 90000 });

    await archive({ kind: "invoice", id: invoice });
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

describe("archiving money records", () => {
  test.each(["sent", "paid"] as const)(
    "a %s invoice is voided instead",
    async (status) => {
      const { invoice } = await paperwork();
      await t.mutation(api.invoices.setStatus, { token, id: invoice, status });
      await expect(archive({ kind: "invoice", id: invoice })).rejects.toThrow(
        "Set its status to Void instead",
      );
    },
  );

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
    });
    await restore({ kind: "invoice", id: invoice });
    await expect(
      t.mutation(api.invoices.setStatus, {
        token,
        id: second,
        status: "draft",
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
    await expect(bill()).rejects.toThrow("already billed");
    await archive({ kind: "invoice", id: first });
    const page = await t.query(api.packingSlips.get, { token, id: slip });
    expect(page?.invoice).toBeNull();
    expect(await bill()).not.toBe(first);
  });
});

describe("archiving a job", () => {
  test("leaves the customer page, takes no new work, and its paperwork stays", async () => {
    await paperwork();
    await archive({ kind: "job", id: jobId });
    expect(await customerPage()).toMatchObject({ jobs: 0, invoices: 1 });
    const refused = "That job is archived. Restore it first.";
    await expect(
      t.mutation(api.shopQuotes.create, { token, jobId }),
    ).rejects.toThrow(refused);
    await expect(
      t.mutation(api.jobs.update, { token, id: jobId, title: "New" }),
    ).rejects.toThrow(refused);
  });

  test("waits for a running clock, then leaves the job picker", async () => {
    const worker = await person(t, "employee");
    await t.mutation(api.jobs.assign, { token, jobId, userId: worker.id });
    const mine = { token: worker.token };
    await t.mutation(api.timeClock.clockIn, { ...mine, jobId });
    await expect(archive({ kind: "job", id: jobId })).rejects.toThrow(
      "Someone is clocked in to this job",
    );
    await t.mutation(api.timeClock.clockOut, mine);
    expect(await t.query(api.timeClock.myJobs, mine)).toHaveLength(1);
    await archive({ kind: "job", id: jobId });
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
    expect(
      (await t.query(api.adminQuotes.get, { token, id }))?.quote,
    ).toBeNull();
    expect(
      (await t.query(api.adminQuotes.list, { token }))[0]?.quoteNumber,
    ).toBeUndefined();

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
    await archive({ kind: "job", id: jobId });
    const quote = await t.mutation(api.adminQuotes.createQuote, { token, id });
    const page = await t.query(api.shopQuotes.get, { token, id: quote });
    expect(page?.job?._id).not.toBe(jobId);
  });
});

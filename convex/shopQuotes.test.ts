import type { FunctionArgs } from "convex/server";
import { ConvexError } from "convex/values";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type QuoteStatus, quoteStanding } from "./lib/documentStatus";
import type { Permission } from "./lib/permissions";
import { person, setup, type T } from "./testing.setup";

const LINES = [
  {
    qty: 2,
    unit: "ea" as const,
    description: "Guard rail section",
    rateCents: 45000,
    taxable: true,
  },
];
const DAY = 24 * 60 * 60 * 1000;

/** A priced quote on a new job. */
async function quoted(t: T, token: string) {
  const customerId = await t.mutation(api.customers.create, {
    token,
    customer: {
      kind: "company",
      name: "Carvell Grocers",
      contact: { name: "Dana Whitfield" },
    },
  });
  const jobId = await t.mutation(api.jobs.create, {
    token,
    customerId,
    title: "Dock rail",
  });
  const id = await t.mutation(api.shopQuotes.create, { token, jobId });
  await t.mutation(api.shopQuotes.update, {
    token,
    id,
    customerPo: "PO 4471",
    lineItems: LINES,
    discountCents: 5000,
    taxRateBasisPoints: 700,
    notes: "Price holds a week",
  });
  return { customerId, jobId, id };
}

const jobStatus = (t: T, id: Id<"jobs">) =>
  t.run(async (ctx) => (await ctx.db.get(id))?.status);
const get = (t: T, token: string, id: Id<"shopQuotes">) =>
  t.query(api.shopQuotes.get, { token, id });

/** A second customer's job, with their own contact and site address. */
const strangersJob = (t: ReturnType<typeof setup>) =>
  t.run(async (ctx) => {
    const other = await ctx.db.insert("customers", {
      kind: "company",
      name: "Someone Else",
      status: "active",
      createdAt: 0,
      updatedAt: 0,
    });
    const contact = await ctx.db.insert("contacts", {
      customerId: other,
      name: "Their Buyer",
      active: true,
      createdAt: 0,
      updatedAt: 0,
    });
    const job = (await ctx.db.query("jobs").first())!;
    const { _id, _creationTime, ...copy } = job;
    return await ctx.db.insert("jobs", {
      ...copy,
      number: "TSWS-J-010126",
      customerId: other,
      primaryContactId: contact,
      siteAddress: "77 Stranger Lane",
    });
  });

describe("a shop quote", () => {
  test("starts on its job as a draft good for a week, and makes a lead a quoted job", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id, jobId } = await quoted(t, token);
    const quote = await get(t, token, id);
    expect(quote).toMatchObject({
      status: "draft",
      customerName: "Carvell Grocers",
      job: { _id: jobId, title: "Dock rail" },
      sendTo: { contact: "Dana Whitfield" },
      request: null,
      invoice: null,
    });
    expect(quote?.number).toMatch(/^TSWS-Q-\d{6}$/);
    const days = ((quote?.validUntil ?? 0) - (quote?.issuedAt ?? 0)) / DAY;
    expect(Math.round(days)).toBe(7);
    expect(await jobStatus(t, jobId)).toBe("quoted");
  });

  test("cannot expire before it is dated, whichever date moves", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await quoted(t, token);
    const quote = await get(t, token, id);
    if (!quote) throw new Error("no quote");
    for (const dates of [
      { validUntil: quote.issuedAt - DAY },
      { issuedAt: (quote.validUntil ?? 0) + DAY },
    ]) {
      await expect(
        t.mutation(api.shopQuotes.update, { token, id, ...dates }),
      ).rejects.toThrow("cannot expire before its quote date");
    }
    // Good for the day it is written is fine.
    await t.mutation(api.shopQuotes.update, {
      token,
      id,
      validUntil: quote.issuedAt,
    });
  });

  test("can go without a last day, and be given one again", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await quoted(t, token);
    const save = (args: { validUntil?: number | null; issuedAt?: number }) =>
      t.mutation(api.shopQuotes.update, { token, id, ...args });
    const saved = async () => (await get(t, token, id))?.validUntil;
    const first = (await saved()) ?? 0;

    await save({ validUntil: null });
    expect(await saved()).toBeUndefined();
    // With no last day, the quote date is free to move past the old one.
    await save({ issuedAt: first + DAY });
    expect(await saved()).toBeUndefined();
    await expect(save({ validUntil: first })).rejects.toThrow(
      "cannot expire before its quote date",
    );
    await save({ validUntil: first + 2 * DAY });
    expect(await saved()).toBe(first + 2 * DAY);
  });

  test("a last day cleared or set by somebody else meanwhile is not undone unseen", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await quoted(t, token);
    const save = (validUntil: number | null, was: number | null | undefined) =>
      t.mutation(api.shopQuotes.update, {
        token,
        id,
        validUntil,
        were: { validUntil: was },
      });
    const saved = async () => (await get(t, token, id))?.validUntil;
    const first = (await saved()) ?? 0;

    await save(null, first);
    await expect(save(first + DAY, first)).rejects.toThrow("Not saved.");
    expect(await saved()).toBeUndefined();

    // A page says it saw no date with nothing or with null.
    await save(first + DAY, undefined);
    for (const none of [undefined, null]) {
      await expect(save(first + 2 * DAY, none)).rejects.toThrow("Not saved.");
    }
    await expect(save(null, first)).rejects.toThrow("Not saved.");
    expect(await saved()).toBe(first + DAY);
  });

  test("is marked expired by hand only once sent, and only without a last day", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await quoted(t, token);
    const set = (status: QuoteStatus, reason?: string) =>
      t.mutation(api.shopQuotes.setStatus, { token, id, status, reason });
    const why = "They called back";
    const saved = async () => (await get(t, token, id))?.status;
    const refused = "Only a sent quote with no Valid until date";

    await set("sent");
    await expect(set("expired")).rejects.toThrow(refused);
    await t.mutation(api.shopQuotes.update, { token, id, validUntil: null });
    for (const [status, reason] of [
      ["draft", why],
      ["accepted", undefined],
      ["declined", why],
    ] as const) {
      await set(status, reason);
      await expect(set("expired")).rejects.toThrow(refused);
      expect(await saved()).toBe(status);
    }
    await set("sent", why);
    await set("expired");
    expect(await saved()).toBe("expired");
    await set("accepted", why);
    expect(await saved()).toBe("accepted");
  });

  test("marked expired by hand, goes by its last day once it has one", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await quoted(t, token);
    const save = (args: { validUntil?: number | null; notes?: string }) =>
      t.mutation(api.shopQuotes.update, { token, id, ...args });
    const issuedAt = (await get(t, token, id))?.issuedAt ?? 0;
    await save({ validUntil: null });
    for (const status of ["sent", "expired"] as const) {
      await t.mutation(api.shopQuotes.setStatus, { token, id, status });
    }

    await save({ notes: "Steel went up" });
    expect((await get(t, token, id))?.status).toBe("expired");

    await save({ validUntil: issuedAt });
    const quote = await get(t, token, id);
    expect(quote).toMatchObject({ status: "sent", validUntil: issuedAt });
    if (!quote) throw new Error("no quote");
    expect(quoteStanding(quote, issuedAt)).toBe("sent");
    expect(quoteStanding(quote, issuedAt + 2 * DAY)).toBe("expired");
  });

  test("a date saved from a page that had not seen it marked expired is refused", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await quoted(t, token);
    const save = (args: {
      validUntil?: number | null;
      notes?: string;
      was?: QuoteStatus;
    }) => t.mutation(api.shopQuotes.update, { token, id, ...args });
    const saved = async () => (await get(t, token, id))?.status;
    const issuedAt = (await get(t, token, id))?.issuedAt ?? 0;
    await save({ validUntil: null });
    const expire = async () => {
      for (const status of ["sent", "expired"] as const) {
        await t.mutation(api.shopQuotes.setStatus, { token, id, status });
      }
    };
    await expire();

    await expect(save({ validUntil: issuedAt, was: "sent" })).rejects.toThrow(
      "Someone else has just set this quote to Expired.",
    );
    expect(await saved()).toBe("expired");
    // Nothing else a save does touches the status.
    await save({ notes: "Steel went up", was: "sent" });
    await save({ validUntil: null, was: "sent" });
    expect(await saved()).toBe("expired");

    await save({ validUntil: issuedAt, was: "expired" });
    expect(await saved()).toBe("sent");

    // A tab from before pages said what they showed.
    await save({ validUntil: null });
    await expire();
    await save({ validUntil: issuedAt });
    expect(await saved()).toBe("sent");
  });

  test("the customer's yes wins the job, and never pulls a further one back", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id, jobId } = await quoted(t, token);
    const accept = () =>
      t.mutation(api.shopQuotes.setStatus, { token, id, status: "accepted" });
    await accept();
    expect(await jobStatus(t, jobId)).toBe("won");
    await t.mutation(api.jobs.update, {
      token,
      id: jobId,
      status: "in_progress",
    });
    await t.mutation(api.shopQuotes.setStatus, {
      token,
      id,
      status: "sent",
      reason: "They want to think again",
    });
    await accept();
    expect(await jobStatus(t, jobId)).toBe("in_progress");
  });

  test("a status picked before somebody else's change can't replace it unseen", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id, jobId } = await quoted(t, token);
    const set = (status: "sent" | "accepted", was: "draft" | "sent") =>
      t.mutation(api.shopQuotes.setStatus, { token, id, status, was });
    await set("sent", "draft");
    await expect(set("accepted", "draft")).rejects.toThrow(
      "Someone else has just set it to Sent.",
    );
    expect(await jobStatus(t, jobId)).not.toBe("won");
    await set("accepted", "sent");
    expect(await jobStatus(t, jobId)).toBe("won");
  });

  test.each(["quote", "proposal"] as const)(
    "a %s is accepted only at the total the page showed",
    async (noun) => {
      const t = setup();
      const { token } = await person(t, "owner");
      const { id: quoteId, jobId } = await quoted(t, token);
      let id = quoteId;
      if (noun === "proposal") {
        id = await t.mutation(api.shopQuotes.createProposal, { token, jobId });
        await t.mutation(api.shopQuotes.update, {
          token,
          id,
          lineItems: LINES,
          proposalWas: { splitBy: "percent", milestones: [] },
          proposal: {
            splitBy: "percent",
            milestones: [
              {
                id: "a",
                name: "All of it",
                share: 10_000,
                due: "On delivery",
                daysToPay: 7,
              },
            ],
          },
        });
      }
      const set = (status: QuoteStatus, totalCents?: number, reason?: string) =>
        t.mutation(api.shopQuotes.setStatus, {
          token,
          id,
          status,
          totalCents,
          reason,
        });
      const state = async () => ({
        quote: await t.run((ctx) => ctx.db.get(id)),
        history: await t.run((ctx) => ctx.db.query("auditLog").collect()),
        job: await jobStatus(t, jobId),
      });
      const total = async () =>
        (await get(t, token, id))?.totals.totalCents ?? 0;

      const shown = await total();
      // Somebody else changes the price after the page was drawn.
      await t.mutation(api.shopQuotes.update, {
        token,
        id,
        lineItems: LINES.map((line) => ({ ...line, rateCents: 50000 })),
        discountCents: 0,
        taxRateBasisPoints: 0,
      });
      // Only the customer's yes is to a price.
      await set("sent", shown);

      const before = await state();
      expect(before).toMatchObject({
        quote: { status: "sent" },
        job: "quoted",
      });
      await expect(set("accepted", shown)).rejects.toThrow(
        "Status not changed. The saved total is $1,000.00, not the one your page showed.",
      );
      expect(await state()).toEqual(before);

      await set("accepted", await total());
      expect(await state()).toMatchObject({
        quote: { status: "accepted" },
        job: "won",
      });

      // A tab from before the total was sent.
      await set("sent", undefined, "Picked the wrong one");
      await set("accepted");
      expect((await state()).quote?.status).toBe("accepted");
    },
  );

  test.each(["quote", "proposal"] as const)(
    "a %s somebody else has just accepted takes no new price or terms unseen",
    async (noun) => {
      const t = setup();
      const { token } = await person(t, "owner");
      const { id: quoteId, jobId } = await quoted(t, token);
      const schedule = (due: string) => ({
        splitBy: "percent" as const,
        milestones: [
          { id: "a", name: "All of it", share: 10_000, due, daysToPay: 7 },
        ],
      });
      let id = quoteId;
      type Boxes = Omit<
        FunctionArgs<typeof api.shopQuotes.update>,
        "token" | "id"
      >;
      const save = (boxes: Boxes) =>
        t.mutation(api.shopQuotes.update, { token, id, ...boxes });
      const set = (status: QuoteStatus, reason?: string) =>
        t.mutation(api.shopQuotes.setStatus, { token, id, status, reason });
      if (noun === "proposal") {
        id = await t.mutation(api.shopQuotes.createProposal, { token, jobId });
        await save({
          lineItems: LINES,
          proposalWas: { splitBy: "percent", milestones: [] },
          proposal: schedule("On delivery"),
        });
      }
      const state = async () => ({
        quote: await t.run((ctx) => ctx.db.get(id)),
        history: await t.run((ctx) => ctx.db.query("auditLog").collect()),
      });
      const priced = (rateCents: number) => ({
        lineItems: LINES.map((line) => ({ ...line, rateCents })),
      });
      const agreed: Boxes[] = [
        priced(50_000),
        { discountCents: 100 },
        { taxRateBasisPoints: 800 },
        // What came with it is not saved either.
        { ...priced(50_000), notes: "Steel went up" },
      ];
      if (noun === "proposal") {
        agreed.push(
          {
            proposal: schedule("On pickup"),
            proposalWas: schedule("On delivery"),
          },
          { terms: { exclusions: "Paint" }, termsWere: { exclusions: "" } },
        );
      }

      await set("sent");
      // Nothing is agreed yet.
      await save({ ...priced(47_500), was: "draft" });
      await set("accepted");

      const before = await state();
      for (const boxes of agreed) {
        await expect(save({ ...boxes, was: "sent" })).rejects.toThrow(
          `Not saved. Someone else has just set this ${noun} to Accepted, so your changes would replace what the customer agreed to. If you still want to make them, save again.`,
        );
        expect(await state()).toEqual(before);
      }

      // The customer's yes was not to these.
      const open = {
        customerPo: "PO 9000",
        notes: "Call before delivery",
        issuedAt: (before.quote?.issuedAt ?? 0) - DAY,
        validUntil: (before.quote?.issuedAt ?? 0) + DAY,
      };
      await save({ ...open, was: "sent" });
      expect((await state()).quote).toMatchObject(open);

      // A page that shows Accepted, and a tab from before pages said.
      await save({ ...priced(50_000), was: "accepted" });
      await save(priced(52_500));
      expect((await state()).quote).toMatchObject({
        status: "accepted",
        ...priced(52_500),
      });
    },
  );

  test("only the money roles can read or write one", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const { id, jobId } = await quoted(t, owner.token);
    for (const role of ["hr", "manager", "employee"] as const) {
      const { token } = await person(t, role);
      const attempts = [
        get(t, token, id),
        t.query(api.shopQuotes.list, { token }),
        t.mutation(api.shopQuotes.create, { token, jobId }),
        t.mutation(api.shopQuotes.update, { token, id, notes: "x" }),
        t.mutation(api.shopQuotes.setStatus, {
          token,
          id,
          status: "accepted",
        }),
        t.mutation(api.invoices.createFromQuote, { token, quoteId: id }),
        t.action(api.invoicePdfAction.generateQuote, { token, id }),
      ];
      for (const attempt of attempts) await expect(attempt).rejects.toThrow();
    }
  });
});

describe("billing a quote", () => {
  test("copies the price and PO onto an invoice on the same job", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id, jobId, customerId } = await quoted(t, token);
    const invoiceId = await t.mutation(api.invoices.createFromQuote, {
      token,
      quoteId: id,
    });
    const invoice = await t.query(api.invoices.get, { token, id: invoiceId });
    expect(invoice).toMatchObject({
      customerId,
      jobId,
      status: "draft",
      customerPo: "PO 4471",
      lineItems: LINES,
      discountCents: 5000,
      taxRateBasisPoints: 700,
      quote: { _id: id },
    });
    expect(invoice?.notes).toBeUndefined();
    expect((await get(t, token, id))?.status).toBe("accepted");
    expect(await jobStatus(t, jobId)).toBe("won");

    // A copy, so repricing the bill leaves the offer as it was made.
    await t.mutation(api.invoices.update, {
      token,
      id: invoiceId,
      lineItems: [],
    });
    expect((await get(t, token, id))?.lineItems).toMatchObject(LINES);
  });

  test("one live invoice per quote, and voiding it makes room for another", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await quoted(t, token);
    const bill = () =>
      t.mutation(api.invoices.createFromQuote, { token, quoteId: id });
    const first = await bill();
    expect(await bill()).toBe(first);
    await t.mutation(api.invoices.setStatus, {
      token,
      id: first,
      status: "void",
      reason: "Billed the wrong job",
    });
    const second = await bill();
    expect(second).not.toBe(first);
    expect((await get(t, token, id))?.invoice?._id).toBe(second);
  });

  test.each(["sent", "accepted"] as const)(
    "a %s quote is billed only at the total the page showed",
    async (status) => {
      const t = setup();
      const { token } = await person(t, "owner");
      const { id, jobId } = await quoted(t, token);
      await t.mutation(api.shopQuotes.setStatus, { token, id, status });
      const bill = (totalCents?: number) =>
        t.mutation(api.invoices.createFromQuote, {
          token,
          quoteId: id,
          totalCents,
        });
      const state = async () => ({
        quote: await t.run((ctx) => ctx.db.get(id)),
        invoices: await t.run((ctx) => ctx.db.query("invoices").collect()),
        history: await t.run((ctx) => ctx.db.query("auditLog").collect()),
        job: await jobStatus(t, jobId),
      });

      const shown = (await get(t, token, id))?.totals.totalCents;
      // Somebody else changes the price after the page was drawn.
      await t.mutation(api.shopQuotes.update, {
        token,
        id,
        lineItems: LINES.map((line) => ({ ...line, rateCents: 50000 })),
        discountCents: 0,
        taxRateBasisPoints: 0,
      });
      const before = await state();
      expect(before).toMatchObject({ quote: { status }, invoices: [] });
      await expect(bill(shown)).rejects.toThrow(
        "Invoice not made. The saved total is $1,000.00, not the one your page showed. Check the total, then press Make invoice again.",
      );
      expect(await state()).toEqual(before);

      const invoiceId = await bill(100_000);
      const invoice = await t.query(api.invoices.get, { token, id: invoiceId });
      expect(invoice?.totals.totalCents).toBe(100_000);
      expect(await state()).toMatchObject({
        quote: { status: "accepted" },
        job: "won",
      });

      // The invoice there is opens, whatever total the page showed.
      expect(await bill(shown)).toBe(invoiceId);

      // A tab from before the total was sent.
      await t.mutation(api.invoices.setStatus, {
        token,
        id: invoiceId,
        status: "void",
        reason: "Billed the wrong job",
      });
      expect(await bill()).not.toBe(invoiceId);
    },
  );

  test("a declined quote is not billed", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await quoted(t, token);
    await t.mutation(api.shopQuotes.setStatus, {
      token,
      id,
      status: "declined",
    });
    await expect(
      t.mutation(api.invoices.createFromQuote, { token, quoteId: id }),
    ).rejects.toThrow("declined this quote");
  });

  test("a packing slip takes the PO off the invoice", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id, jobId } = await quoted(t, token);
    const invoiceId = await t.mutation(api.invoices.createFromQuote, {
      token,
      quoteId: id,
    });
    const slipId = await t.mutation(api.packingSlips.createFromInvoice, {
      token,
      invoiceId,
    });
    const slip = await t.query(api.packingSlips.get, { token, id: slipId });
    expect(slip).toMatchObject({ customerPo: "PO 4471", jobId });
  });

  test("a packing slip ships to the job site, not to the billing address", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id, jobId, customerId } = await quoted(t, token);
    await t.mutation(api.customers.update, {
      token,
      id: customerId,
      address: "1 Office Park",
    });
    const slipFor = async () => {
      const slipId = await t.mutation(api.packingSlips.createFromInvoice, {
        token,
        invoiceId,
      });
      return await t.query(api.packingSlips.get, { token, id: slipId });
    };
    const invoiceId = await t.mutation(api.invoices.createFromQuote, {
      token,
      quoteId: id,
    });
    expect((await slipFor())?.shipToAddress).toBe("1 Office Park");
    await t.mutation(api.jobs.update, {
      token,
      id: jobId,
      siteAddress: "9 Dock Road",
    });
    expect((await slipFor())?.shipToAddress).toBe("9 Dock Road");
  });

  test("never names a contact from another customer's job", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await quoted(t, token);
    const otherJob = await strangersJob(t);
    await t.run((ctx) => ctx.db.patch(id, { jobId: otherJob }));
    const quote = await get(t, token, id);
    expect(quote?.sendTo.contact).toBe("Dana Whitfield");
    expect(quote?.job).toBeNull();
    const rows = await t.query(api.shopQuotes.list, { token });
    expect(JSON.stringify(rows)).not.toContain("TSWS-J-010126");
  });

  test("a packing slip never ships to another customer's job site", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await quoted(t, token);
    const invoiceId = await t.mutation(api.invoices.createFromQuote, {
      token,
      quoteId: id,
    });
    const otherJob = await strangersJob(t);
    await t.run((ctx) => ctx.db.patch(invoiceId, { jobId: otherJob }));
    const slipId = await t.mutation(api.packingSlips.createFromInvoice, {
      token,
      invoiceId,
    });
    const slip = await t.query(api.packingSlips.get, { token, id: slipId });
    expect(slip?.jobId).toBeUndefined();
    expect(slip?.shipToAddress).not.toBe("77 Stranger Lane");
  });
});

describe("billing a quote with a quantity from before the limits", () => {
  const REFUSED =
    "Invoice not made. The quantity on line 2 can't be used. It must be 0, or from 0.0001 to 1,000,000. Someone who can edit this quote has to correct it first.";
  const lines = (...quantities: number[]) =>
    quantities.map((qty) => ({ ...LINES[0]!, qty }));

  async function shop() {
    const t = setup();
    const owner = await person(t, "owner");
    const { id, jobId, customerId } = await quoted(t, owner.token);
    /** As it was stored then: not checked. */
    const store = (over: Partial<Doc<"shopQuotes">>) =>
      t.run((ctx) => ctx.db.patch(id, over));
    const bill = (totalCents?: number, token = owner.token) =>
      t.mutation(api.invoices.createFromQuote, {
        token,
        quoteId: id,
        totalCents,
      });
    /** What it said to the person at the screen, or null when it went through. */
    const refusal = (...args: Parameters<typeof bill>) =>
      bill(...args).then(
        () => null,
        (err: unknown) =>
          err instanceof ConvexError ? err.data : `Not for people: ${err}`,
      );
    return { t, owner, id, jobId, customerId, store, bill, refusal };
  }

  test.each([2_000_000, 1_000_000.5, 0.00001, -1])(
    "%d is refused in words, and nothing is written",
    async (qty) => {
      const { t, owner, id, store, refusal } = await shop();
      await store({ status: "sent", lineItems: lines(1, qty) });
      const written = () =>
        t.run(async (ctx) => [
          await ctx.db.query("invoices").collect(),
          await ctx.db.query("shopQuotes").collect(),
          await ctx.db.query("jobs").collect(),
          await ctx.db.query("auditLog").collect(),
        ]);
      const before = await written();
      expect(await refusal()).toBe(REFUSED);
      // With a line below 0 there is no total, so no page shows one to send.
      if (qty > 0) {
        const shown = (await get(t, owner.token, id))?.totals.totalCents;
        expect(await refusal(shown)).toBe(REFUSED);
      }
      expect(await written()).toEqual(before);
      expect(before).toMatchObject([
        [],
        [{ status: "sent" }],
        [{ status: "quoted" }],
        {},
      ]);
    },
  );

  test("is billed once corrected, up to the very limits, under the first number of the day", async () => {
    const { t, owner, id, jobId, store, bill, refusal } = await shop();
    // Two wrong lines: the first is named. An hour line is billed too.
    await store({
      lineItems: lines(1, 2_000_000, -1).map((line, i) =>
        i === 1 ? { ...line, unit: "hr" as const } : line,
      ),
    });
    expect(await refusal()).toBe(REFUSED);

    await store({ lineItems: lines(0, 0.0001, 1_000_000) });
    const invoiceId = await bill();
    const made = await t.query(api.invoices.get, {
      token: owner.token,
      id: invoiceId,
    });
    expect(made?.lineItems.map(({ qty }) => qty)).toEqual([
      0, 0.0001, 1_000_000,
    ]);
    expect(made?.number).toMatch(/-\d{6}$/);
    expect((await get(t, owner.token, id))?.status).toBe("accepted");
    expect(await jobStatus(t, jobId)).toBe("won");
  });

  test("says nothing of its lines before every other reason to refuse, and opens the invoice there is", async () => {
    const { t, owner, jobId, customerId, store, bill, refusal } = await shop();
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
    const said = (totalCents?: number) => refusal(totalCents, manager.token);
    const live = await bill();
    const slip = await t.mutation(api.packingSlips.create, {
      token: owner.token,
      for: { customerId },
    });
    const invoice = (over: Partial<Doc<"invoices">>) =>
      t.run((ctx) => ctx.db.patch(live, over));

    // Everything is wrong at once, then put right in the order it is told.
    await store({
      lineItems: lines(1, 2_000_000),
      status: "declined",
      archivedAt: 1,
      proposal: { splitBy: "percent", milestones: [] },
    });
    await invoice({ fromPackingSlipId: slip });
    await t.run(async (ctx) => {
      await ctx.db.patch(jobId, { archivedAt: 1 });
      await ctx.db.delete(customerId);
    });

    expect(await said(1)).toMatch(/access/);
    await grant("financials.write");
    expect(await said(1)).toMatch(/access/);
    await grant("jobs.read.all");
    expect(await said(1)).toMatch(/That proposal is archived/);
    await store({ archivedAt: undefined });
    expect(await said(1)).toMatch(/This is a proposal/);
    await store({ proposal: undefined });
    expect(await said(1)).toMatch(/bills what shipped/);
    await invoice({ fromPackingSlipId: undefined });
    expect(await bill(1, manager.token)).toBe(live);
    await invoice({ status: "void" });
    expect(await said(1)).toMatch(/That job is archived/);
    await t.run((ctx) => ctx.db.patch(jobId, { archivedAt: undefined }));
    expect(await said(1)).toMatch(/declined this quote/);
    await store({ status: "sent" });
    expect(await said(1)).toMatch(/access/);
    await grant("financials.read");
    expect(await said(1)).toMatch(/The saved total is/);
    expect(await said()).toMatch(/That customer no longer exists/);
    await store({
      customerId: await t.mutation(api.customers.create, {
        token: owner.token,
        customer: { kind: "company", name: "Hollis Farms" },
      }),
    });
    expect(await said()).toBe(REFUSED);
  });
});

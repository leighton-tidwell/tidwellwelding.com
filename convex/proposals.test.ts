import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QuoteStatus } from "./lib/documentStatus";
import { extractText } from "./pdfText";
import type { Milestone, Schedule } from "./proposalMath";
import { archiveAll, person, setup, type T } from "./testing.setup";

const DAY = 24 * 60 * 60 * 1000;

/** $5,000.00, and with 8.25% tax $5,412.50. */
const line = {
  id: "line-1",
  qty: 1,
  unit: "lot" as const,
  description: "Mezzanine frame",
  rateCents: 500_000,
  taxable: true,
};
const milestone = (id: string, share: number): Milestone => ({
  id,
  name: `Part ${id}`,
  share,
  due: "On delivery",
  daysToPay: 7,
});
const HALVES: Schedule = {
  splitBy: "percent",
  milestones: [milestone("a", 5000), milestone("b", 5000)],
};
const DOLLARS: Schedule = {
  splitBy: "amount",
  milestones: [milestone("a", 241_250), milestone("b", 300_000)],
};

async function newJob(t: T, token: string) {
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
    title: "Mezzanine",
  });
  return { customerId, jobId };
}

/** The owner, with a priced proposal on a new job. */
async function proposed(proposal?: Schedule) {
  const t = setup();
  const { token } = await person(t, "owner");
  const { customerId, jobId } = await newJob(t, token);
  const id = await t.mutation(api.shopQuotes.createProposal, { token, jobId });
  type Boxes = Omit<
    Parameters<typeof t.mutation<typeof api.shopQuotes.update>>[1],
    "token" | "id"
  >;
  /** As the page does: milestones go with the ones they were typed over. */
  const save = async (boxes: Boxes) => {
    const quote = await t.query(api.shopQuotes.get, { token, id });
    return await t.mutation(api.shopQuotes.update, {
      token,
      id,
      ...(boxes.proposal && { proposalWas: quote?.proposal }),
      ...boxes,
    });
  };
  await save({ lineItems: [line], proposal });
  return {
    t,
    token,
    customerId,
    jobId,
    id,
    save,
    set: (status: QuoteStatus, reason?: string) =>
      t.mutation(api.shopQuotes.setStatus, { token, id, status, reason }),
    get: async () => {
      const quote = await t.query(api.shopQuotes.get, { token, id });
      if (!quote) throw new Error("no proposal");
      return quote;
    },
  };
}
const jobStatus = (t: T, id: Id<"jobs">) =>
  t.run(async (ctx) => (await ctx.db.get(id))?.status);

describe("a proposal", () => {
  test("starts as an open-ended draft with its own numbers, and quotes the job", async () => {
    const { t, token, jobId, get } = await proposed();
    const quote = await get();
    expect(quote).toMatchObject({
      status: "draft",
      proposal: { splitBy: "percent", milestones: [] },
      totals: { totalCents: 541_250 },
    });
    expect(quote.validUntil).toBeUndefined();
    expect(quote.number).toMatch(/^TSWS-P-\d{6}$/);
    expect(await jobStatus(t, jobId)).toBe("quoted");

    // A quote the same day does not use up a proposal's number.
    const made = [];
    for (const start of [
      api.shopQuotes.create,
      api.shopQuotes.createProposal,
    ]) {
      const id = await t.mutation(start, { token, jobId });
      made.push((await t.query(api.shopQuotes.get, { token, id }))?.number);
    }
    expect(made).toEqual([
      quote.number.replace("-P-", "-Q-"),
      `${quote.number}-2`,
    ]);
  });

  test("is not started on an archived job", async () => {
    const { t, token, jobId } = await proposed();
    await archiveAll(t, { token, root: { kind: "job", id: jobId } });
    await expect(
      t.mutation(api.shopQuotes.createProposal, { token, jobId }),
    ).rejects.toThrow("That job is archived.");
  });

  test("is listed as one everywhere, and never among the quotes", async () => {
    const { t, token, jobId, customerId, id } = await proposed();
    const quoteId = await t.mutation(api.shopQuotes.create, { token, jobId });
    const pages = [
      {
        quotes: await t.query(api.shopQuotes.list, { token }),
        proposals: await t.query(api.shopQuotes.listProposals, { token }),
      },
      await t.query(api.jobs.get, { token, id: jobId }),
      await t.query(api.customers.get, { token, id: customerId }),
    ];
    for (const page of pages) {
      expect(page?.quotes?.map((row) => row._id)).toEqual([quoteId]);
      expect(page?.proposals?.map((row) => row._id)).toEqual([id]);
    }
  });

  test("is not billed or printed as a quote", async () => {
    const { t, token, id, get } = await proposed(HALVES);
    await expect(
      t.mutation(api.invoices.createFromQuote, { token, quoteId: id }),
    ).rejects.toThrow("Bill it one milestone at a time.");
    expect((await get()).status).toBe("draft");
    const { input } = await t.mutation(internal.invoicePdfData.loadQuote, {
      token,
      id,
    });
    expect(input).toMatchObject({ kind: "proposal", proposal: HALVES });
  });

  test("only the money roles can read or write one", async () => {
    const { t, id, jobId, customerId } = await proposed(HALVES);
    const { token: hr } = await person(t, "hr");
    const { token: manager } = await person(t, "manager");
    const { token: employee } = await person(t, "employee");
    for (const token of [hr, manager, employee]) {
      for (const attempt of [
        () => t.query(api.shopQuotes.get, { token, id }),
        () => t.query(api.shopQuotes.listProposals, { token }),
        () => t.mutation(api.shopQuotes.createProposal, { token, jobId }),
        () =>
          t.mutation(api.shopQuotes.update, { token, id, proposal: DOLLARS }),
      ]) {
        await expect(attempt()).rejects.toThrow("do not have access");
      }
    }
    expect(await t.query(api.jobs.get, { token: hr, id: jobId })).toMatchObject(
      { quotes: null, proposals: null },
    );
    expect(
      await t.query(api.customers.get, { token: hr, id: customerId }),
    ).toMatchObject({ quotes: null, proposals: null });
  });
});

test("a price is not told to someone who may not see money", async () => {
  const { t, token: owner, id, jobId } = await proposed(DOLLARS);
  const quoteId = await t.mutation(api.shopQuotes.create, {
    token: owner,
    jobId,
  });
  const invoiceId = await t.mutation(api.invoices.create, {
    token: owner,
    for: { jobId },
  });
  const { id: userId, token } = await person(t, "manager");
  for (const permission of ["financials.write", "jobs.read.all"] as const) {
    await t.mutation(api.people.setOverride, {
      token: owner,
      userId,
      permission,
      effect: "grant",
      reason: "Writes the quotes",
    });
  }
  for (const attempt of [
    () => t.mutation(api.shopQuotes.setStatus, { token, id, status: "sent" }),
    () => t.mutation(api.shopQuotes.update, { token, id, lineItems: [] }),
    () =>
      t.mutation(api.shopQuotes.setStatus, {
        token,
        id: quoteId,
        status: "sent",
      }),
    () =>
      t.mutation(api.shopQuotes.update, { token, id: quoteId, lineItems: [] }),
    () =>
      t.mutation(api.invoices.setStatus, {
        token,
        id: invoiceId,
        status: "sent",
      }),
    () =>
      t.mutation(api.invoices.update, {
        token,
        id: invoiceId,
        paymentsCents: 1,
      }),
  ]) {
    await expect(attempt()).rejects.toThrow("You do not have access");
  }
});

describe("sending a proposal", () => {
  test("waits until its milestones come to exactly the price", async () => {
    const { t, jobId, save, set, get } = await proposed({
      ...HALVES,
      milestones: HALVES.milestones.slice(0, 1),
    });
    for (const status of ["sent", "accepted"] as const) {
      await expect(set(status)).rejects.toThrow(
        "Status not changed. Milestones add up to 50%. They must add up to 100%.",
      );
    }
    expect((await get()).status).toBe("draft");
    expect(await jobStatus(t, jobId)).toBe("quoted");
    // Turning it down needs no schedule.
    await set("declined");

    await save({ proposal: HALVES });
    await set("sent", "They asked again");
    await set("accepted");
    expect(await jobStatus(t, jobId)).toBe("won");
  });

  test("going back says why, and its history keeps it", async () => {
    const { t, token, id, set } = await proposed(HALVES);
    await set("sent");
    await set("accepted");
    await expect(set("draft")).rejects.toThrow("needs a reason");
    await set("draft", "They changed the drawings");
    const { rows } = await t.query(api.history.list, {
      token,
      record: { kind: "quote", id },
    });
    expect(rows[0]).toMatchObject({
      change: { kind: "status", from: "accepted", to: "draft" },
      reason: "They changed the drawings",
    });
  });

  test("an archived one says who put it away and why", async () => {
    const { t, token, id } = await proposed();
    const reason = { kind: "mistake" as const, note: "Entered twice" };
    const put = (archived: boolean, why: typeof reason | string) =>
      t.mutation(api.archive.set, {
        token,
        record: { kind: "quote", id },
        archived,
        reason: why,
      });
    const row = async () =>
      (await t.query(api.shopQuotes.listProposals, { token }))[0];
    await put(true, reason);
    expect(await row()).toMatchObject({ archived: true, putAway: { reason } });
    await put(false, "It was the right one");
    expect((await row())?.putAway).toBeUndefined();
  });

  test("a new price needs new dollar shares, saved with it", async () => {
    const { save, set, get } = await proposed(DOLLARS);
    await set("sent");
    const lineItems = [{ ...line, rateCents: 600_000 }];
    await expect(save({ lineItems })).rejects.toThrow(
      "Not saved. Milestones come to $5,412.50. The proposal is $6,495.00. Add $1,082.50.",
    );
    expect((await get()).totals.totalCents).toBe(541_250);
    await save({
      lineItems,
      proposal: {
        ...DOLLARS,
        milestones: [milestone("a", 349_500), milestone("b", 300_000)],
      },
    });
    expect((await get()).totals.totalCents).toBe(649_500);
  });

  test("percent shares follow a new price by themselves", async () => {
    const { save, set, get } = await proposed(HALVES);
    await set("sent");
    await save({ lineItems: [{ ...line, rateCents: 600_000 }] });
    expect((await get()).totals.totalCents).toBe(649_500);
    await expect(save({ lineItems: [] })).rejects.toThrow("no price yet");
  });

  test("a date that turns an expired one back to Sent checks it too", async () => {
    const { save, set, get } = await proposed(DOLLARS);
    await set("sent");
    await set("expired");
    await save({ taxRateBasisPoints: 0 });
    const { issuedAt } = await get();
    await expect(save({ validUntil: issuedAt + DAY })).rejects.toThrow(
      "Take off $412.50.",
    );
    expect((await get()).status).toBe("expired");
  });
});

test("a sent proposal's History says which part changed, and keeps what it said", async () => {
  const { t, token, id, save, set, get } = await proposed(HALVES);
  const changes = async () => {
    const { rows } = await t.query(api.history.list, {
      token,
      record: { kind: "quote", id },
    });
    return rows.map((row) => row.change).filter((c) => c.kind !== "status");
  };
  const thirds = {
    ...HALVES,
    milestones: [milestone("a", 3333), milestone("b", 6667)],
  };
  const { other: said } = (await get()).proposal?.terms ?? {};
  // A draft was sent to nobody.
  await save({ terms: { other: "Net 7" }, termsWere: { other: said } });
  await set("sent");
  await save({ proposal: HALVES, terms: { other: "Net 7 " } });
  expect(await changes()).toEqual([]);

  await save({ terms: { other: "Net 14" }, termsWere: { other: "Net 7" } });
  await save({ proposal: thirds });
  await save({
    lineItems: [{ ...line, rateCents: 600_000 }],
    proposal: HALVES,
    terms: { other: "Net 30" },
    termsWere: { other: "Net 14" },
  });
  const BOTH = ["Part a", "Part b"];
  // The wording itself never leaves the row.
  expect(await changes()).toEqual([
    { kind: "price", fromCents: 541_250, toCents: 649_500 },
    { kind: "milestones", which: BOTH },
    { kind: "terms", which: ["Other terms"] },
    { kind: "milestones", which: BOTH },
    { kind: "terms", which: ["Other terms"] },
  ]);
  const kept = await t.run(async (ctx) =>
    (await ctx.db.query("auditLog").collect()).filter(
      (row) => row.recordId === id,
    ),
  );
  expect(kept.find((row) => row.action === "quote.terms")).toMatchObject({
    before: { other: "Net 7" },
    after: { other: "Net 14" },
  });
  expect(kept.find((row) => row.action === "quote.milestones")).toMatchObject({
    before: HALVES,
    after: thirds,
  });
});

describe("saving milestones", () => {
  test("a draft can be unfinished, but not unusable", async () => {
    const { save, get } = await proposed();
    const unfinished: Schedule = {
      splitBy: "percent",
      milestones: [{ ...milestone("a", 0), name: " Deposit ", due: "" }],
    };
    await save({ proposal: unfinished });
    expect((await get()).proposal?.milestones[0]).toMatchObject({
      name: "Deposit",
      due: "",
    });

    const [first] = HALVES.milestones;
    if (!first) throw new Error("no milestone");
    for (const change of [
      { share: 10_001 },
      { share: -1 },
      { share: 0.5 },
      { daysToPay: 366 },
      { daysToPay: 1.5 },
      { name: "n".repeat(81) },
      { id: "" },
      { id: "i".repeat(65) },
      { due: "d".repeat(121) },
    ]) {
      await expect(
        save({
          proposal: { ...HALVES, milestones: [{ ...first, ...change }] },
        }),
      ).rejects.toThrow();
    }
    await expect(
      save({ proposal: { ...HALVES, milestones: [first, first] } }),
    ).rejects.toThrow("same id");
    await expect(
      save({
        proposal: {
          ...HALVES,
          milestones: Array.from({ length: 21 }, (_, i) =>
            milestone(`m${i}`, 1),
          ),
        },
      }),
    ).rejects.toThrow("up to 20 milestones");
    expect((await get()).proposal?.milestones).toHaveLength(1);
  });

  test("refuses a name or due text that the PDF can't print, and says which", async () => {
    const { t, id, save, get } = await proposed(HALVES);
    const [first, second] = HALVES.milestones;
    if (!first || !second) throw new Error("no milestone");
    const withSecond = (change: Partial<Milestone>): Schedule => ({
      ...HALVES,
      milestones: [first, { ...second, ...change }],
    });
    for (const text of ["Weld 🔥", "Spaw ł", "\u200Fback", "Two\nlines"]) {
      await expect(
        save({ proposal: withSecond({ name: text }) }),
      ).rejects.toThrow("In milestone 2, “Name” has a character");
      await expect(
        save({ proposal: withSecond({ due: text }) }),
      ).rejects.toThrow("In milestone 2, “When it is due” has a character");
    }
    expect((await get()).proposal).toMatchObject(HALVES);

    // One saved before this was checked can be put right.
    const old = withSecond({ name: "Weld 🔥" });
    await t.run((ctx) => ctx.db.patch(id, { proposal: old }));
    await expect(
      save({ proposal: withSecond({ name: "Weld 🔥", daysToPay: 9 }) }),
    ).rejects.toThrow("In milestone 2, “Name” has a character");
    await save({ proposal: withSecond({ name: "Weld" }) });
    expect((await get()).proposal?.milestones[1]?.name).toBe("Weld");
  });

  test("does not undo somebody else's change unseen", async () => {
    const { save, get } = await proposed(HALVES);
    const theirs: Schedule = {
      ...HALVES,
      milestones: [milestone("a", 3000), milestone("b", 7000)],
    };
    await save({ proposal: theirs, proposalWas: HALVES });
    await expect(
      save({ proposal: DOLLARS, proposalWas: HALVES }),
    ).rejects.toThrow("Someone else has just changed the milestones.");
    expect((await get()).proposal).toMatchObject(theirs);
    // One that does not say what it was typed over may not have seen it.
    await expect(
      save({ proposal: DOLLARS, proposalWas: undefined }),
    ).rejects.toThrow("Someone else has just changed the milestones.");
    // The same change twice is no clash, and one that was seen goes through.
    await save({ proposal: theirs, proposalWas: HALVES });
    await save({ proposal: DOLLARS, proposalWas: theirs });
    expect((await get()).proposal).toMatchObject(DOLLARS);
  });

  test("never makes a proposal of a quote", async () => {
    const { t, token, jobId } = await proposed();
    const id = await t.mutation(api.shopQuotes.create, { token, jobId });
    await expect(
      t.mutation(api.shopQuotes.update, { token, id, proposal: HALVES }),
    ).rejects.toThrow("Only a proposal has milestones");
    // And one goes out without a schedule, as ever.
    await t.mutation(api.shopQuotes.setStatus, { token, id, status: "sent" });
  });
});

/** A cent over the proposal's tax, were each milestone taxed at the rate. */
const UNEVEN: Schedule = {
  splitBy: "amount",
  milestones: [
    { ...milestone("a", 200_000), daysToPay: 0 },
    { ...milestone("b", 170_625), daysToPay: 30 },
    milestone("c", 170_625),
  ],
};
const VOID = { status: "void", reason: "Billed too early" } as const;

/** The owner, with an accepted proposal, and how its milestones are billed. */
async function accepted(proposal: Schedule = UNEVEN) {
  const made = await proposed(proposal);
  const { t, token, id, set, get } = made;
  await set("sent");
  await set("accepted");
  const invoice = async (invoiceId: Id<"invoices">) => {
    const found = await t.query(api.invoices.get, { token, id: invoiceId });
    if (!found) throw new Error("no invoice");
    return found;
  };
  return {
    ...made,
    invoice,
    /** Bills one for what the screen says it comes to, or for `cents`. */
    bill: async (milestoneId: string, cents?: number) => {
      const row = (await get()).billing?.milestones.find(
        (one) => one.id === milestoneId,
      );
      return await t.mutation(api.invoices.createFromMilestone, {
        token,
        id,
        milestoneId,
        cents: cents ?? row?.cents ?? 0,
      });
    },
    setInvoice: (
      invoiceId: Id<"invoices">,
      change: { status: "sent" | "paid" | "void" | "draft"; reason?: string },
    ) =>
      t.mutation(api.invoices.setStatus, { token, id: invoiceId, ...change }),
    archive: (
      record:
        | { kind: "invoice"; id: Id<"invoices"> }
        | { kind: "quote"; id: Id<"shopQuotes"> },
      archived: boolean,
    ) =>
      t.mutation(api.archive.set, {
        token,
        record,
        archived,
        reason: archived ? { kind: "mistake" } : "Needed after all",
      }),
  };
}

describe("billing a milestone", () => {
  test("makes a draft invoice on the job for exactly its share", async () => {
    const { bill, invoice, get, save, id, jobId, customerId } =
      await accepted();
    await save({ customerPo: "PO 4471" });
    const made = await invoice(await bill("b"));
    const { number } = await get();
    expect(made).toMatchObject({
      status: "draft",
      customerId,
      jobId,
      shopQuoteId: id,
      customerPo: "PO 4471",
      milestone: { id: "b", taxCents: 13_004 },
      milestoneName: "Part b",
      quote: { _id: id, number },
      paymentsCents: 0,
      totals: { totalCents: 170_625, taxCents: 13_004, balanceCents: 170_625 },
    });
    expect(made.lineItems).toEqual([
      {
        qty: 1,
        unit: "lot",
        description: `Part b, proposal ${number}`,
        rateCents: 157_621,
        taxable: true,
      },
    ]);
    const days = ((made.dueAt ?? 0) - made.issuedAt) / DAY;
    expect(Math.round(days)).toBe(30);
  });

  test("the invoice's History says it was made from one", async () => {
    const { t, token, id, set } = await proposed(DOLLARS);
    await set("accepted");
    const invoice = await t.mutation(api.invoices.createFromMilestone, {
      token,
      id,
      milestoneId: "a",
      cents: 241_250,
    });
    const { rows } = await t.query(api.history.list, {
      token,
      record: { kind: "invoice", id: invoice },
    });
    expect(rows).toMatchObject([
      { by: "owner", change: { kind: "created", from: "milestone" } },
    ]);
  });

  test("all of them together charge the proposal's own tax, in any order", async () => {
    const { bill, invoice, get } = await accepted();
    const taxes: Record<string, number> = {};
    for (const one of ["c", "a", "b"]) {
      taxes[one] = (await invoice(await bill(one))).totals.taxCents;
    }
    // At the rate it would be $412.51.
    expect(taxes).toEqual({ a: 15_242, b: 13_004, c: 13_004 });
    const { billing, totals } = await get();
    expect(totals.taxCents).toBe(41_250);
    expect(billing).toMatchObject({
      billedCents: 0,
      paidCents: 0,
      leftCents: 541_250,
      drafts: { count: 3, cents: 541_250 },
    });
  });

  test("has a line for the taxed work and one for the rest", async () => {
    const { t, token, jobId } = await accepted();
    const id = await t.mutation(api.shopQuotes.createProposal, {
      token,
      jobId,
    });
    await t.mutation(api.shopQuotes.update, {
      token,
      id,
      discountCents: 20_000,
      lineItems: [
        { ...line, rateCents: 810_000 },
        { ...line, id: "line-2", rateCents: 125_000, taxable: false },
      ],
      proposalWas: { splitBy: "percent", milestones: [] },
      proposal: HALVES,
    });
    for (const status of ["sent", "accepted"] as const) {
      await t.mutation(api.shopQuotes.setStatus, { token, id, status });
    }
    const proposal = await t.query(api.shopQuotes.get, { token, id });
    let taxed = 0;
    for (const { id: milestoneId, cents } of proposal?.billing?.milestones ??
      []) {
      const invoice = await t.query(api.invoices.get, {
        token,
        id: await t.mutation(api.invoices.createFromMilestone, {
          token,
          id,
          milestoneId,
          cents,
        }),
      });
      expect(invoice?.totals.totalCents).toBe(cents);
      expect(invoice?.lineItems.map((one) => one.taxable)).toEqual([
        true,
        false,
      ]);
      expect(invoice?.lineItems[1]?.description).toContain("(not taxed)");
      taxed += invoice?.totals.taxableSubtotalCents ?? 0;
    }
    expect(taxed).toBe(proposal?.totals.taxableSubtotalCents);
  });

  test("prints what the milestone comes to", async () => {
    const { t, token, bill } = await accepted();
    const pdf = await t.action(api.invoicePdfAction.generate, {
      token,
      id: await bill("a"),
    });
    const text = await extractText(new Uint8Array(pdf));
    for (const amount of ["$1,847.58", "$152.42", "$2,000.00"]) {
      expect(text).toContain(amount);
    }
  });

  test("only once the customer has accepted", async () => {
    const { set, bill } = await accepted();
    for (const status of ["declined", "sent", "draft"] as const) {
      await set(status, "They want to think about it");
      await expect(bill("a")).rejects.toThrow(
        "Only an accepted proposal can be billed.",
      );
    }
  });

  test("two people pressing at once make one invoice", async () => {
    const { t, bill } = await accepted();
    const [one, other] = await Promise.all([bill("a"), bill("a")]);
    expect(other).toBe(one);
    expect(
      await t.run(
        async (ctx) => (await ctx.db.query("invoices").collect()).length,
      ),
    ).toBe(1);
    expect(await bill("b")).not.toBe(one);
  });

  test("not for an amount the screen no longer shows, nor one that is gone", async () => {
    const { bill, save } = await accepted();
    await save({ proposal: DOLLARS });
    // The other tab still shows $2,000.00.
    await expect(bill("a", 200_000)).rejects.toThrow(
      "The milestones have changed.",
    );
    await expect(bill("c", 170_625)).rejects.toThrow(
      "The milestones have changed.",
    );
  });

  test("only by the money roles", async () => {
    const { t, id } = await accepted();
    for (const role of ["hr", "manager", "employee"] as const) {
      const { token } = await person(t, role);
      await expect(
        t.mutation(api.invoices.createFromMilestone, {
          token,
          id,
          milestoneId: "a",
          cents: 200_000,
        }),
      ).rejects.toThrow("do not have access");
    }
  });

  test.each([
    ["the job is not theirs", "manager", { read: "grant", write: "grant" }],
    ["they may not see money", "developer", { read: "deny", write: "grant" }],
  ] as const)("not by someone given billing when %s", async (_, role, may) => {
    const { t, id } = await accepted();
    const { id: userId, token } = await person(t, role);
    await t.run(async (ctx) => {
      for (const part of ["read", "write"] as const) {
        await ctx.db.insert("permissionOverrides", {
          userId,
          permission: `financials.${part}`,
          effect: may[part],
          reason: "test",
          grantedBy: userId,
          createdAt: 1,
        });
      }
    });
    await expect(
      t.mutation(api.invoices.createFromMilestone, {
        token,
        id,
        milestoneId: "a",
        cents: 200_000,
      }),
    ).rejects.toThrow("do not have access");
    expect(await t.run((ctx) => ctx.db.query("invoices").collect())).toEqual(
      [],
    );
  });

  test("shows what is billed, paid and left", async () => {
    const { t, token, bill, setInvoice, get } = await accepted();
    const paid = await bill("a");
    await setInvoice(paid, { status: "paid" });
    const part = await bill("b");
    await setInvoice(part, { status: "sent" });
    const pay = (paymentsCents: number) =>
      t.mutation(api.invoices.update, { token, id: part, paymentsCents });
    await pay(50_000);
    const { billing } = await get();
    expect(billing).toMatchObject({
      billedCents: 370_625,
      paidCents: 250_000,
      leftCents: 170_625,
      drafts: { count: 0, cents: 0 },
      milestones: [
        { id: "a", cents: 200_000, invoice: { _id: paid, status: "paid" } },
        { id: "b", cents: 170_625, invoice: { _id: part, status: "sent" } },
        { id: "c", cents: 170_625, invoice: null },
      ],
    });
    // Paid over what the invoice says: not paid towards the next milestone.
    await pay(200_000);
    expect((await get()).billing?.paidCents).toBe(370_625);
  });

  test("counts a draft apart from the money, until it is sent", async () => {
    const { t, token, bill, setInvoice, archive, get } = await accepted();
    const money = async () => {
      const { billing } = await get();
      if (!billing) throw new Error("no billing");
      const { billedCents, paidCents, leftCents, drafts } = billing;
      return [billedCents, paidCents, leftCents, drafts.count, drafts.cents];
    };
    const a = await bill("a");
    expect(await money()).toEqual([0, 0, 541_250, 1, 200_000]);
    // Still the one invoice for its milestone.
    expect(await bill("a")).toBe(a);

    await setInvoice(a, { status: "sent" });
    const b = await bill("b");
    expect(await money()).toEqual([200_000, 0, 341_250, 1, 170_625]);

    await t.mutation(api.invoices.update, {
      token,
      id: a,
      paymentsCents: 50_000,
    });
    const c = await bill("c");
    expect(await money()).toEqual([200_000, 50_000, 341_250, 2, 341_250]);

    await setInvoice(b, VOID);
    await archive({ kind: "invoice", id: c }, true);
    expect(await money()).toEqual([200_000, 50_000, 341_250, 0, 0]);
  });
});

describe("an invoice for a milestone", () => {
  test("cannot be edited away from its share", async () => {
    const { t, token, bill, invoice } = await accepted();
    const id = await bill("a");
    for (const change of [
      { lineItems: [] },
      { discountCents: 100 },
      { taxRateBasisPoints: 0 },
    ]) {
      await expect(
        t.mutation(api.invoices.update, { token, id, ...change }),
      ).rejects.toThrow("so its price can't be changed");
    }
    await t.mutation(api.invoices.update, { token, id, notes: "Thank you" });
    expect(await invoice(id)).toMatchObject({
      notes: "Thank you",
      totals: { totalCents: 200_000 },
    });
  });

  test("asks why it is voided, or why less is paid", async () => {
    const { t, token, bill, invoice, setInvoice } = await accepted();
    const id = await bill("a");
    const pay = (paymentsCents: number, reason?: string) =>
      t.mutation(api.invoices.update, { token, id, paymentsCents, reason });
    await pay(50_000);
    await expect(pay(20_000)).rejects.toThrow("needs a reason");
    await expect(setInvoice(id, { status: "void" })).rejects.toThrow(
      "needs a reason",
    );
    expect(await invoice(id)).toMatchObject({
      status: "draft",
      paymentsCents: 50_000,
    });
    await pay(20_000, "The check bounced");
    await setInvoice(id, VOID);
  });

  test("ships nothing", async () => {
    const { t, token, bill } = await accepted();
    await expect(
      t.mutation(api.packingSlips.createFromInvoice, {
        token,
        invoiceId: await bill("a"),
      }),
    ).rejects.toThrow("bills a proposal milestone, not goods");
  });

  test("voided, frees its milestone, and never comes back beside another", async () => {
    const { bill, setInvoice, get } = await accepted();
    const first = await bill("a");
    await setInvoice(first, VOID);
    expect((await get()).billing).toMatchObject({
      billedCents: 0,
      milestones: [{ invoice: null }, {}, {}],
    });
    const second = await bill("a");
    expect(second).not.toBe(first);
    const back = { status: "sent", reason: "It was right" } as const;
    await expect(setInvoice(first, back)).rejects.toThrow("milestone");
    // Another milestone's invoice is not in the way.
    await setInvoice(second, VOID);
    await bill("b");
    await setInvoice(first, back);
    expect((await get()).billing?.milestones[0]?.invoice?._id).toBe(first);
  });

  test("archived, does the same", async () => {
    const { bill, archive } = await accepted();
    const first = { kind: "invoice", id: await bill("a") } as const;
    await archive(first, true);
    const second = { kind: "invoice", id: await bill("a") } as const;
    expect(second.id).not.toBe(first.id);
    await expect(archive(first, false)).rejects.toThrow("milestone");
    await archive(second, true);
    await archive(first, false);
    await expect(archive(second, false)).rejects.toThrow("milestone");
  });

  test("does not come back once the proposal says something else", async () => {
    const { bill, setInvoice, archive, save, set } = await accepted();
    const voided = await bill("a");
    await setInvoice(voided, VOID);
    const away = { kind: "invoice", id: await bill("b") } as const;
    await archive(away, true);
    const bringBack = [
      () => setInvoice(voided, { status: "draft", reason: "It was right" }),
      () => archive(away, false),
    ];
    // The same shares, of work that is no longer taxed.
    await save({
      lineItems: [{ ...line, rateCents: 541_250, taxable: false }],
    });
    for (const back of bringBack) {
      await expect(back()).rejects.toThrow("The proposal has changed");
    }
    await save({ lineItems: [line] });
    await set("declined", "They went elsewhere");
    for (const back of bringBack) {
      await expect(back()).rejects.toThrow("The proposal has changed");
    }
    await set("accepted", "They came back");
    for (const back of bringBack) await back();
  });

  test("comes back after its proposal, not before", async () => {
    const { id, bill, archive } = await accepted();
    const invoice = { kind: "invoice", id: await bill("a") } as const;
    const proposal = { kind: "quote", id } as const;
    await expect(archive(proposal, true)).rejects.toThrow(
      "bills this proposal",
    );
    await archive(invoice, true);
    await archive(proposal, true);
    await expect(archive(invoice, false)).rejects.toThrow("archived");
    await archive(proposal, false);
    await archive(invoice, false);
  });
});

describe("a proposal with an invoice for a milestone", () => {
  test("keeps its price, milestones, terms and status until no invoice bills it", async () => {
    const { t, token, save, set, get, bill, setInvoice, archive } =
      await accepted();
    await save({ terms: { own: "Our way." }, termsWere: { own: null } });
    const { proposal } = await get();
    const one = await bill("a");
    const other = await bill("b");
    const changes = [
      { lineItems: [{ ...line, rateCents: 1 }] },
      { discountCents: 100 },
      { taxRateBasisPoints: 0 },
      { proposal: DOLLARS },
      // Nothing new, but still the locked boxes.
      { proposal: UNEVEN },
      { terms: { suspend: "Work never stops." } },
      { terms: { own: "Their way." }, termsWere: { own: "Our way." } },
      // Turns the shop's own terms off.
      { terms: { own: null } },
    ];
    const locked = async () => {
      for (const change of changes) {
        await expect(save(change)).rejects.toThrow(
          "A milestone has an invoice",
        );
      }
      for (const status of ["draft", "sent", "declined"] as const) {
        await expect(set(status, "Changed our minds")).rejects.toThrow(
          "A milestone has an invoice",
        );
      }
    };
    await locked();
    // The rest is still the shop's to change.
    await save({
      notes: "Gate code 1234",
      customerPo: "PO 7",
      was: "accepted",
    });
    await t.mutation(api.settings.setProposalDefaults, {
      token,
      terms: { own: "New defaults." },
      termsWere: { own: null },
      daysToPay: 45,
    });
    expect(await get()).toMatchObject({
      status: "accepted",
      notes: "Gate code 1234",
      customerPo: "PO 7",
      totals: { totalCents: 541_250 },
      proposal,
    });

    await setInvoice(one, VOID);
    await locked();
    await archive({ kind: "invoice", id: other }, true);
    await save({
      proposal: DOLLARS,
      terms: { own: null },
      termsWere: { own: "Our way." },
    });
    expect((await get()).proposal?.terms?.own).toBeUndefined();
    await set("declined", "Changed our minds");
  });
});

describe("a job or customer with billed milestones", () => {
  /** An accepted proposal with two of its three milestones billed. */
  async function billed() {
    const made = await accepted();
    const { t, token, jobId, customerId, bill } = made;
    const a = await bill("a");
    const b = await bill("b");
    const job = { kind: "job", id: jobId } as const;
    const customer = { kind: "customer", id: customerId } as const;
    const blockers = async () => {
      const shown = await t.query(api.archive.preview, { token, root: job });
      return shown && "seen" in shown.plan ? shown.plan.blockers : null;
    };
    return { ...made, a, b, job, customer, blockers };
  }

  /** The same, but the proposal has since moved to another job, so it does not
   * go with the invoices. Nothing in the console moves one; old rows can be
   * like it. */
  async function apart() {
    const made = await billed();
    const { t, token, id, customerId } = made;
    const other = await t.mutation(api.jobs.create, {
      token,
      customerId,
      title: "Gate",
    });
    await t.run((ctx) => ctx.db.patch(id, { jobId: other }));
    return made;
  }

  test.each(["job", "customer"] as const)(
    "goes and comes back whole with its %s, billed as before",
    async (kind) => {
      const made = await billed();
      const { t, token, bill, save, get, a, b } = made;
      const root = made[kind];
      const before = (await get()).billing;
      await archiveAll(t, { token, root });
      expect((await get()).billing?.milestones).toMatchObject([
        { invoice: null },
        { invoice: null },
        { invoice: null },
      ]);
      for (const milestoneId of ["a", "c"]) {
        await expect(bill(milestoneId)).rejects.toThrow(
          "That proposal is archived",
        );
      }

      await archiveAll(t, { token, root, archived: false });
      expect((await get()).billing).toEqual(before);
      expect([await bill("a"), await bill("b")]).toEqual([a, b]);
      await expect(save({ proposal: DOLLARS })).rejects.toThrow(
        "A milestone has an invoice",
      );
    },
  );

  test.each([
    ["paid", 0],
    ["part paid", 100],
  ])("stays when a milestone is %s", async (_, cents) => {
    const { t, token, setInvoice, get, a, job, customer } = await billed();
    if (cents === 0) await setInvoice(a, { status: "paid" });
    else {
      await t.mutation(api.invoices.update, {
        token,
        id: a,
        paymentsCents: cents,
      });
    }
    for (const root of [job, customer]) {
      await expect(archiveAll(t, { token, root })).rejects.toThrow(
        "has a payment on it",
      );
    }
    expect((await get()).billing?.milestones[0]?.invoice?._id).toBe(a);
  });

  test("stays when a paid milestone is billed on another job", async () => {
    const { t, token, id, setInvoice, get, a, b } = await apart();
    await setInvoice(b, VOID);
    await setInvoice(a, { status: "paid" });
    const { job } = await get();
    if (!job) throw new Error("no job");
    await expect(
      archiveAll(t, { token, root: { kind: "job", id: job._id } }),
    ).rejects.toThrow("has a payment on");
    const row = await t.run((ctx) => ctx.db.get(id));
    expect(row?.archivedAt).toBeUndefined();
  });

  test("does not come back beside a new invoice for the same milestone", async () => {
    const made = await apart();
    const { t, token, bill, archive, blockers, invoice, a, b, job } = made;
    await archiveAll(t, { token, root: job });
    // One not billed before is no reason to refuse.
    await bill("c");
    const again = await bill("a");
    expect(await blockers()).toMatchObject([{ kind: "invoice", id: again }]);
    const back = { token, root: job, archived: false };
    await expect(archiveAll(t, back)).rejects.toThrow(
      "bills the same milestone",
    );
    for (const one of [a, b]) {
      expect((await invoice(one)).archivedAt).toBeDefined();
    }
    await archive({ kind: "invoice", id: again }, true);
    await archiveAll(t, back);
    expect(await bill("a")).toBe(a);
  });

  test("does not come back while an invoice no longer fits its proposal", async () => {
    const made = await apart();
    const { t, token, id, save, set, archive, blockers, invoice } = made;
    const { a, b, job } = made;
    await archiveAll(t, { token, root: job });
    const refuses = async (why: string) => {
      expect(await blockers()).toMatchObject([
        { kind: "proposal", id, why: expect.stringContaining(why) },
        { kind: "proposal", id, why: expect.stringContaining(why) },
      ]);
      await expect(
        archiveAll(t, { token, root: job, archived: false }),
      ).rejects.toThrow(why);
      for (const one of [a, b]) {
        expect((await invoice(one)).archivedAt).toBeDefined();
      }
    };

    // The same shares, of work that is no longer taxed.
    await save({
      lineItems: [{ ...line, rateCents: 541_250, taxable: false }],
    });
    await refuses("has changed since invoice");
    await save({ lineItems: [line] });
    await set("declined", "They went elsewhere");
    await refuses("has changed since invoice");
    await set("accepted", "They came back");
    const proposal = { kind: "quote", id } as const;
    await archive(proposal, true);
    await refuses("is archived, and invoice");
    await archive(proposal, false);
    await archiveAll(t, { token, root: job, archived: false });
    expect((await invoice(a)).archivedAt).toBeUndefined();
  });
});

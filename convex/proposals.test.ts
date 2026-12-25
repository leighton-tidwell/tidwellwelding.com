import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QuoteStatus } from "./lib/documentStatus";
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
    const { input } = await t.query(internal.invoicePdfData.loadQuote, {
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

test("a proposal's price is not told to someone who may not see money", async () => {
  const { t, token: owner, id } = await proposed(DOLLARS);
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

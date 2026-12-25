import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QuoteStatus } from "./lib/documentStatus";
import { ROLES } from "./lib/permissions";
import { archiveAll, person, setup, type T } from "./testing.setup";

const RELOAD = "Reload this page. This change now needs a reason.";
const WHY = "Sent to the wrong shop";

let t: T;
let token: string;
let customerId: Id<"customers">;
let jobId: Id<"jobs">;
let quote: Id<"shopQuotes">;
let invoice: Id<"invoices">;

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
  quote = await t.mutation(api.shopQuotes.create, { token, jobId });
  invoice = await t.mutation(api.invoices.create, { token, for: { jobId } });
});

type Ref = FunctionArgs<typeof api.history.list>["record"];
type Entry = FunctionReturnType<typeof api.history.list>["rows"][number];
const history = (record: Ref, as = token) =>
  t.query(api.history.list, { token: as, record });
const told = ({ change, reason }: Entry) => ({ ...change, reason });

/** The oldest line on every invoice made from nothing. */
const MADE = { kind: "created", reason: null };

const setQuote = (status: QuoteStatus, reason?: string) =>
  t.mutation(api.shopQuotes.setStatus, { token, id: quote, status, reason });
const setInvoice = (
  status: "draft" | "sent" | "paid" | "void",
  reason?: string,
) => t.mutation(api.invoices.setStatus, { token, id: invoice, status, reason });

describe("a status that goes back says why", () => {
  test("a quote, on its own history", async () => {
    await setQuote("sent");
    await setQuote("accepted");
    // Declined is no further along than accepted: it undoes a decision.
    await expect(setQuote("declined")).rejects.toThrow(RELOAD);
    await expect(setQuote("sent", " . ")).rejects.toThrow("Say why");
    await expect(setQuote("sent", "a".repeat(501))).rejects.toThrow(
      "Keep the reason to 500 characters or fewer.",
    );
    await setQuote("declined", `  ${WHY} `);
    const { rows, more } = await history({ kind: "quote", id: quote });
    expect(rows.map(told)).toEqual([
      { kind: "status", from: "accepted", to: "declined", reason: WHY },
      { kind: "status", from: "sent", to: "accepted", reason: null },
      { kind: "status", from: "draft", to: "sent", reason: null },
    ]);
    expect(rows[0]?.by).toBe("owner");
    expect(more).toBe(false);
  });

  test("an invoice, and voiding one or bringing it back", async () => {
    await setInvoice("paid");
    await expect(setInvoice("sent")).rejects.toThrow(RELOAD);
    await expect(setInvoice("void")).rejects.toThrow(RELOAD);
    await setInvoice("void", WHY);
    await expect(setInvoice("draft")).rejects.toThrow(RELOAD);
    await setInvoice("draft", "Voided the wrong one");
    const { rows } = await history({ kind: "invoice", id: invoice });
    expect(rows.map((row) => row.reason)).toEqual([
      "Voided the wrong one",
      WHY,
      null,
      null,
    ]);
  });

  test("a reason for a change somebody else made first is refused, not dropped", async () => {
    const late = "Someone else has just made this change.";
    await setQuote("sent");
    await setQuote("draft", WHY);
    await expect(setQuote("draft", "Mine")).rejects.toThrow(late);
    await setInvoice("sent");
    await setInvoice("void", WHY);
    await expect(setInvoice("void", "Mine")).rejects.toThrow(late);
    const why = (archived: boolean, note: string) =>
      archived ? ({ kind: "other", note } as const) : note;
    const putAway = (archived: boolean, note: string) =>
      t.mutation(api.archive.set, {
        token,
        record: { kind: "quote", id: quote },
        archived,
        reason: why(archived, note),
      });
    const putAllAway = (archived: boolean, note: string) =>
      archiveAll(t, {
        token,
        root: { kind: "customer", id: customerId },
        archived,
        reason: why(archived, note),
      });
    for (const put of [putAway, putAllAway]) {
      for (const archived of [true, false]) {
        await put(archived, WHY);
        await expect(put(archived, "Mine")).rejects.toThrow(late);
      }
    }
    // Without one there is nothing to lose.
    await setQuote("draft");
  });

  test("a reason is not kept for another change than it was written for", async () => {
    await setInvoice("sent");
    await setInvoice("paid");
    // Written to take it from Sent to Draft.
    await expect(
      t.mutation(api.invoices.setStatus, {
        token,
        id: invoice,
        status: "draft",
        was: "sent",
        reason: WHY,
      }),
    ).rejects.toThrow("Someone else has just set it to Paid.");
    const { rows } = await history({ kind: "invoice", id: invoice });
    expect(rows.map(told)).toMatchObject([
      { to: "paid", reason: null },
      { to: "sent", reason: null },
      MADE,
    ]);
  });

  describe("a quote marked expired by hand", () => {
    beforeEach(async () => {
      await setQuote("sent");
      await t.mutation(api.shopQuotes.update, {
        token,
        id: quote,
        validUntil: null,
      });
      await setQuote("expired");
    });
    const newest = async () => {
      const { rows } = await history({ kind: "quote", id: quote });
      return rows.map(told)[0];
    };

    test("asks nothing going in, and why for every way out", async () => {
      expect(await newest()).toEqual({
        kind: "status",
        from: "sent",
        to: "expired",
        reason: null,
      });
      for (const to of ["draft", "sent", "accepted", "declined"] as const) {
        await expect(setQuote(to), to).rejects.toThrow(RELOAD);
      }
      await setQuote("sent", WHY);
      expect(await newest()).toEqual({
        kind: "status",
        from: "expired",
        to: "sent",
        reason: WHY,
      });
    });

    test("given a last day, is sent again and says that is why", async () => {
      const saved = await t.query(api.shopQuotes.get, { token, id: quote });
      const save = (was: "sent" | "expired") =>
        t.mutation(api.shopQuotes.update, {
          token,
          id: quote,
          validUntil: saved?.issuedAt,
          was,
        });
      // From a page that had not seen it expired: refused, and not in History.
      await expect(save("sent")).rejects.toThrow("just set this quote");
      expect(await newest()).toMatchObject({ to: "expired" });
      await save("expired");
      // Already sent by then: a second save changes no status.
      await save("sent");
      const { rows } = await history({ kind: "quote", id: quote });
      expect(rows.map(told)).toEqual([
        {
          kind: "status",
          from: "expired",
          to: "sent",
          reason: "A Valid until date was saved",
        },
        { kind: "status", from: "sent", to: "expired", reason: null },
        { kind: "status", from: "draft", to: "sent", reason: null },
      ]);
    });

    test("billed, goes from expired to accepted", async () => {
      await t.mutation(api.invoices.createFromQuote, { token, quoteId: quote });
      expect(await newest()).toEqual({
        kind: "status",
        from: "expired",
        to: "accepted",
        reason: null,
      });
    });
  });

  test("a reason sent with a status going forward is refused, and nothing changes", async () => {
    const unasked = "takes no reason, so nothing was changed. Your reason was";
    await expect(setQuote("sent", WHY)).rejects.toThrow(unasked);
    await expect(
      t.mutation(api.invoices.setStatus, {
        token,
        id: invoice,
        status: "sent",
        reason: WHY,
      }),
    ).rejects.toThrow(unasked);
    expect((await history({ kind: "quote", id: quote })).rows).toEqual([]);
    const { rows } = await history({ kind: "invoice", id: invoice });
    expect(rows.map(told)).toEqual([MADE]);
  });
});

describe("a quote the customer has", () => {
  type Boxes = Omit<FunctionArgs<typeof api.shopQuotes.update>, "token" | "id">;
  const save = (boxes: Boxes, as = token) =>
    t.mutation(api.shopQuotes.update, { token: as, id: quote, ...boxes });
  const line = {
    id: "line-1",
    qty: 2,
    unit: "ea" as const,
    description: "Guard rail section",
    rateCents: 50000,
    taxable: true,
  };
  const changes = async () => {
    const { rows } = await history({ kind: "quote", id: quote });
    return rows.map((row) => row.change).filter((c) => c.kind !== "status");
  };
  beforeEach(async () => {
    await save({ lineItems: [line], taxRateBasisPoints: 1000 });
  });

  test("says when its total changed, from what, and who did it", async () => {
    await save({ discountCents: 10000 });
    await setQuote("sent");
    // Nothing from while it was a draft.
    expect(await changes()).toEqual([]);
    const other = await person(t, "developer");
    await save({ discountCents: 20000 }, other.token);
    await setQuote("accepted");
    await save({ lineItems: [{ ...line, qty: 3 }], discountCents: 0 });
    const { rows } = await history({ kind: "quote", id: quote });
    expect(rows).toMatchObject([
      { change: { kind: "price", fromCents: 88000, toCents: 165000 } },
      { change: { kind: "status" } },
      {
        by: "developer",
        change: { kind: "price", fromCents: 99000, toCents: 88000 },
        reason: null,
      },
      { change: { kind: "status" } },
    ]);
  });

  test("says when the same total is made up of something else", async () => {
    await setQuote("sent");
    await save({
      lineItems: [{ ...line, description: "Guard rail, painted" }],
    });
    expect(await changes()).toEqual([{ kind: "lines" }]);
    // $1,000 and 10% is $1,000 and 37.5% once $200 is off.
    await save({ discountCents: 20000, taxRateBasisPoints: 3750 });
    expect(await changes()).toEqual([
      { kind: "discountTax" },
      { kind: "lines" },
    ]);
    // Both at once: $1,200 less $400, and the same 37.5%.
    await save({
      lineItems: [{ ...line, rateCents: 60000 }],
      discountCents: 40000,
    });
    expect((await changes()).slice(0, 2)).toEqual([
      { kind: "lines" },
      { kind: "discountTax" },
    ]);
  });

  test("still says so while it is a draft again, as the customer has the old one", async () => {
    await save({ discountCents: 10000 });
    expect(await changes()).toEqual([]);
    await setQuote("sent");
    await setQuote("draft", "The rail is longer");
    await save({ discountCents: 20000 });
    await setQuote("sent");
    expect(await changes()).toEqual([
      { kind: "price", fromCents: 99000, toCents: 88000 },
    ]);
  });

  test("says nothing of a save that left the price alone, only of the one that did not", async () => {
    await setQuote("sent");
    await save({
      lineItems: [line],
      discountCents: 0,
      taxRateBasisPoints: 1000,
      customerPo: "PO 4471",
      notes: "Call first",
      validUntil: null,
    });
    // A line from before they had ids gets one, and reads the same.
    await save({ lineItems: [{ ...line, id: undefined }] });
    await save({ lineItems: [{ ...line, qty: 1 }] });
    expect(await changes()).toEqual([
      { kind: "price", fromCents: 110000, toCents: 55000 },
    ]);
  });

  test("tells its price to nobody who may not see money, in History or in an error", async () => {
    await setQuote("sent");
    const writer = await person(t, "manager");
    for (const permission of ["financials.write", "jobs.read.all"] as const) {
      await t.mutation(api.people.setOverride, {
        token,
        userId: writer.id,
        permission,
        effect: "grant",
        reason: "Writes the quotes",
      });
    }
    expect(await save({ discountCents: 10000 }, writer.token)).toBeNull();
    await expect(
      history({ kind: "quote", id: quote }, writer.token),
    ).rejects.toThrow("You do not have access");
    await expect(
      history({ kind: "invoice", id: invoice }, writer.token),
    ).rejects.toThrow("You do not have access");
    expect(await changes()).toEqual([
      { kind: "price", fromCents: 110000, toCents: 99000 },
    ]);
  });
});

describe("an invoice says who made it, and from what", () => {
  const madeOf = async (id: Id<"invoices">, as = token) =>
    (await history({ kind: "invoice", id }, as)).rows;

  test("from nothing or a quote, and one from before that says nothing", async () => {
    const other = await person(t, "developer");
    const blank = await t.mutation(api.invoices.create, {
      token: other.token,
      for: { customerId },
    });
    expect(await madeOf(blank)).toMatchObject([
      { by: "developer", change: { kind: "created" }, reason: null },
    ]);
    const billed = await t.mutation(api.invoices.createFromQuote, {
      token,
      quoteId: quote,
    });
    // Asking again opens the one there is, and makes nothing.
    await t.mutation(api.invoices.createFromQuote, {
      token: other.token,
      quoteId: quote,
    });
    expect(await madeOf(billed)).toMatchObject([
      { by: "owner", change: { kind: "created", from: "quote" } },
    ]);
    // The customer's own History is not about their paperwork.
    expect((await history({ kind: "customer", id: customerId })).rows).toEqual(
      [],
    );
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("auditLog").collect()) {
        if (row.recordId === invoice) await ctx.db.delete(row._id);
      }
    });
    expect(await madeOf(invoice)).toEqual([]);
  });

  test("from a packing slip, also when that slip was billed on a quote before", async () => {
    const first = await t.mutation(api.invoices.createFromQuote, {
      token,
      quoteId: quote,
    });
    const slip = await t.mutation(api.packingSlips.createFromInvoice, {
      token,
      invoiceId: first,
    });
    await t.mutation(api.invoices.setStatus, {
      token,
      id: first,
      status: "void",
      reason: WHY,
    });
    const again = await t.mutation(api.invoices.createFromPackingSlip, {
      token,
      packingSlipId: slip,
    });
    expect(await madeOf(again)).toMatchObject([
      { by: "owner", change: { kind: "created", from: "slip" } },
    ]);
  });
});

test("the amount paid can go up freely, and down only with a reason", async () => {
  const pay = (paymentsCents: number, reason?: string) =>
    t.mutation(api.invoices.update, {
      token,
      id: invoice,
      paymentsCents,
      reason,
    });
  await pay(50000);
  await expect(pay(20000)).rejects.toThrow(RELOAD);
  const stored = await t.query(api.invoices.get, { token, id: invoice });
  expect(stored?.paymentsCents).toBe(50000);
  await pay(20000, WHY);
  // Saved again as it was: nothing happened, so nothing is said.
  await pay(20000);
  const { rows } = await history({ kind: "invoice", id: invoice });
  expect(rows.map(told)).toEqual([
    { kind: "payments", fromCents: 50000, toCents: 20000, reason: WHY },
    { kind: "payments", fromCents: 0, toCents: 50000, reason: null },
    MADE,
  ]);
});

test("a reason sent when the amount paid does not go down is refused, and nothing is stored", async () => {
  const save = (paymentsCents: number, reason?: string) =>
    t.mutation(api.invoices.update, {
      token,
      id: invoice,
      paymentsCents,
      notes: reason ? "Paid by check" : "",
      reason,
    });
  await save(50000);
  for (const paid of [50000, 60000]) {
    await expect(save(paid, WHY), String(paid)).rejects.toThrow(
      "Your reason was not saved.",
    );
  }
  const stored = await t.query(api.invoices.get, { token, id: invoice });
  expect(stored).toMatchObject({ paymentsCents: 50000, notes: "" });
  const { rows } = await history({ kind: "invoice", id: invoice });
  expect(rows.map(told)).toEqual([
    { kind: "payments", fromCents: 0, toCents: 50000, reason: null },
    MADE,
  ]);
});

describe("putting a record away says why", () => {
  type Change = FunctionArgs<typeof api.archive.set>;
  const put = (archived: boolean, reason?: Change["reason"]) =>
    t.mutation(api.archive.set, {
      token,
      record: { kind: "invoice", id: invoice },
      archived,
      reason,
    });

  test("one of the picks, with a note when it is Other", async () => {
    await expect(put(true)).rejects.toThrow(RELOAD);
    await expect(put(true, WHY)).rejects.toThrow(RELOAD);
    await expect(put(true, { kind: "other" })).rejects.toThrow("needs a note");
    await expect(
      put(true, { kind: "duplicate", note: "a".repeat(501) }),
    ).rejects.toThrow("500 characters");
    await put(true, { kind: "duplicate", note: "  " });
    await expect(put(false)).rejects.toThrow(RELOAD);
    await put(false, "It was the other one");
    await put(true, { kind: "other", note: "Built it in another shop " });
    const { rows } = await history({ kind: "invoice", id: invoice });
    expect(rows.map(told)).toEqual([
      {
        kind: "archived",
        reason: { kind: "other", note: "Built it in another shop" },
      },
      { kind: "restored", reason: "It was the other one" },
      { kind: "archived", reason: { kind: "duplicate" } },
      MADE,
    ]);
  });

  test("a customer or a job goes with everything on it, and an old tab is told", async () => {
    const save = (
      fields: Omit<FunctionArgs<typeof api.customers.update>, "token" | "id">,
    ) => t.mutation(api.customers.update, { token, id: customerId, ...fields });
    await expect(
      save({ status: "archived", phone: "555-0100" }),
    ).rejects.toThrow("A customer is now archived");
    await save({ phone: "555-0101", status: "active" });
    await expect(
      t.mutation(api.archive.set, {
        token,
        record: { kind: "job", id: jobId },
        archived: true,
      }),
    ).rejects.toThrow("A job is now archived");
    const { rows } = await history({ kind: "customer", id: customerId });
    expect(rows).toEqual([]);
  });
});

describe("reading a history", () => {
  test("takes what the record's own page takes", async () => {
    const slip = await t.mutation(api.packingSlips.create, {
      token,
      for: { jobId },
    });
    const request = await t.run((ctx) =>
      ctx.db.insert("quoteRequests", {
        requestId: "Q-26-1001",
        name: "Dana Whitfield",
        phone: "555-0101",
        job: { type: "Repair", desc: "Dock rail" },
        slot: "Morning",
        status: "new",
        createdAt: 1,
      }),
    );
    const worker = await person(t, "employee");
    for (const record of [
      { kind: "quote", id: quote },
      { kind: "invoice", id: invoice },
      { kind: "slip", id: slip },
      { kind: "request", id: request },
      { kind: "customer", id: customerId },
      { kind: "job", id: jobId },
    ] satisfies Ref[]) {
      expect((await history(record)).rows.map(told)).toEqual(
        record.kind === "invoice" ? [MADE] : [],
      );
      await expect(history(record, worker.token)).rejects.toThrow();
    }
    // On the job, the worker can open it, and so read what was done to it.
    await t.mutation(api.jobs.assign, {
      token,
      jobId,
      userId: worker.id,
    });
    expect(
      (await history({ kind: "job", id: jobId }, worker.token)).rows,
    ).toEqual([]);
  });

  // One test for all roles: an employee opens none of these pages, which alone
  // proves nothing.
  test("opens for each role only where the page does", async () => {
    const slip = await t.mutation(api.packingSlips.create, {
      token,
      for: { jobId },
    });
    const request = await t.run((ctx) =>
      ctx.db.insert("quoteRequests", {
        requestId: "Q-26-1001",
        name: "Dana Whitfield",
        phone: "555-0101",
        job: { type: "Repair", desc: "Dock rail" },
        slot: "Morning",
        status: "new",
        createdAt: 1,
      }),
    );
    const opens = (work: Promise<unknown>) =>
      work.then(
        (found) => found !== null,
        () => false,
      );
    for (const role of ROLES) {
      const as = role === "owner" ? token : (await person(t, role)).token;
      const pages: [Ref, Promise<unknown>][] = [
        [
          { kind: "request", id: request },
          t.query(api.adminQuotes.get, { token: as, id: request }),
        ],
        [
          { kind: "quote", id: quote },
          t.query(api.shopQuotes.get, { token: as, id: quote }),
        ],
        [
          { kind: "invoice", id: invoice },
          t.query(api.invoices.get, { token: as, id: invoice }),
        ],
        [
          { kind: "slip", id: slip },
          t.query(api.packingSlips.get, { token: as, id: slip }),
        ],
        [
          { kind: "customer", id: customerId },
          t.query(api.customers.get, { token: as, id: customerId }),
        ],
        [
          { kind: "job", id: jobId },
          t.query(api.jobs.get, { token: as, id: jobId }),
        ],
      ];
      const page = await Promise.all(pages.map(([, get]) => opens(get)));
      const read = await Promise.all(
        pages.map(([ref]) => opens(history(ref, as))),
      );
      expect(read, role).toEqual(page);
    }
  });

  test("outlives the account that made the change", async () => {
    const other = await person(t, "developer");
    await t.mutation(api.shopQuotes.setStatus, {
      token: other.token,
      id: quote,
      status: "sent",
    });
    await t.run((ctx) => ctx.db.delete(other.id));
    const { rows } = await history({ kind: "quote", id: quote });
    expect(rows).toMatchObject([{ by: null, change: { to: "sent" } }]);
  });

  test("shows the newest fifty and says there are more", async () => {
    await t.run(async (ctx) => {
      for (let at = 1; at <= 51; at++) {
        await ctx.db.insert("auditLog", {
          action: "quote.price",
          recordId: quote,
          before: at - 1,
          after: at,
          at,
        });
      }
    });
    const { rows, more } = await history({ kind: "quote", id: quote });
    expect(rows).toHaveLength(50);
    expect(rows[0]?.change).toMatchObject({ toCents: 51 });
    expect(more).toBe(true);
  });
});

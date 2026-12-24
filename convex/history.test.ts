import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QuoteStatus } from "./lib/documentStatus";
import { ROLES } from "./lib/permissions";
import { person, setup, type T } from "./testing.setup";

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
    for (const archived of [true, false]) {
      const putAway = (note: string) =>
        t.mutation(api.archive.set, {
          token,
          record: { kind: "job", id: jobId },
          archived,
          reason: archived ? { kind: "other", note } : note,
        });
      const change = (note: string) =>
        t.mutation(api.customers.update, {
          token,
          id: customerId,
          status: archived ? "archived" : "active",
          reason: archived ? { kind: "other", note } : note,
        });
      await putAway(WHY);
      await expect(putAway("Mine")).rejects.toThrow(late);
      await change(WHY);
      await expect(change("Mine")).rejects.toThrow(late);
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
    expect(rows.map((row) => row.reason)).toEqual([null, null]);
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
    for (const record of [
      { kind: "quote", id: quote },
      { kind: "invoice", id: invoice },
    ] as const) {
      expect((await history(record)).rows).toEqual([]);
    }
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
  ]);
});

describe("putting a record away says why", () => {
  type Change = FunctionArgs<typeof api.archive.set>;
  const put = (archived: boolean, reason?: Change["reason"]) =>
    t.mutation(api.archive.set, {
      token,
      record: { kind: "job", id: jobId },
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
    const { rows } = await history({ kind: "job", id: jobId });
    expect(rows.map(told)).toEqual([
      {
        kind: "archived",
        reason: { kind: "other", note: "Built it in another shop" },
      },
      { kind: "restored", reason: "It was the other one" },
      { kind: "archived", reason: { kind: "duplicate" } },
    ]);
  });

  test("a customer the same way, and their other details as before", async () => {
    const save = (
      fields: Omit<FunctionArgs<typeof api.customers.update>, "token" | "id">,
    ) => t.mutation(api.customers.update, { token, id: customerId, ...fields });
    await expect(
      save({ status: "archived", phone: "555-0100" }),
    ).rejects.toThrow(RELOAD);
    await save({ phone: "555-0101", status: "active" });
    await save({ status: "archived", reason: { kind: "test" } });
    await expect(save({ status: "active" })).rejects.toThrow(RELOAD);
    await save({ status: "active", reason: "They came back" });
    const { rows } = await history({ kind: "customer", id: customerId });
    expect(rows.map(told)).toEqual([
      { kind: "restored", reason: "They came back" },
      { kind: "archived", reason: { kind: "test" } },
    ]);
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
      expect((await history(record)).rows).toEqual([]);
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
          action: "invoice.payments",
          recordId: invoice,
          before: at - 1,
          after: at,
          at,
        });
      }
    });
    const { rows, more } = await history({ kind: "invoice", id: invoice });
    expect(rows).toHaveLength(50);
    expect(rows[0]?.change).toMatchObject({ toCents: 51 });
    expect(more).toBe(true);
  });
});

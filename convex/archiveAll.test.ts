import { beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { MAX_AT_ONCE, type Root } from "./lib/archiveAll";
import { ARCHIVE_NEEDS, type Permission, type Role } from "./lib/permissions";
import type { ArchiveReason } from "./lib/reason";
import { archiveAll, person, setup, type T } from "./testing.setup";

const HOUR = 3_600_000;
const LINE = {
  qty: 1,
  unit: "ea" as const,
  description: "Guard rail section",
  rateCents: 90_000,
  taxable: false,
};
const WHY = "It was the wrong one";

let t: T;
let token: string;
let customer: Extract<Root, { kind: "customer" }>;
let job: Extract<Root, { kind: "job" }>;

beforeEach(async () => {
  t = setup();
  token = (await person(t, "owner")).token;
  const customerId = await t.mutation(api.customers.create, {
    token,
    customer: { kind: "company", name: "Carvell Grocers" },
  });
  customer = { kind: "customer", id: customerId };
  job = { kind: "job", id: await newJob("Dock rail") };
});

const newJob = (title: string) =>
  t.mutation(api.jobs.create, { token, customerId: customer.id, title });

const put = (
  root: Root,
  more: { seen?: string; token?: string; reason?: ArchiveReason } = {},
) => archiveAll(t, { token, root, ...more });
const bringBack = (root: Root) =>
  archiveAll(t, { token, root, archived: false });

const newProposal = () =>
  t.mutation(api.shopQuotes.createProposal, { token, jobId: job.id });

/** What the confirm screen shows, for someone who may do all of it. */
async function planFor(root: Root, as = token) {
  const shown = await t.query(api.archive.preview, { token: as, root });
  if (!shown) throw new Error("There is no such record.");
  if ("refused" in shown.plan) {
    throw new Error(JSON.stringify(shown.plan.refused));
  }
  return shown.plan;
}

/** A request, an accepted quote, its sent invoice for $900 and a slip. */
async function paperwork(jobId = job.id) {
  const request = await t.run(async (ctx) =>
    ctx.db.insert("quoteRequests", {
      requestId: "Q-26-1001",
      name: "Dana Whitfield",
      phone: "555-0101",
      job: { type: "Repair", desc: "Dock rail" },
      files: [
        {
          storageId: await ctx.storage.store(new Blob(["rail"])),
          name: "rail.jpg",
          contentType: "image/jpeg",
          size: 4,
        },
      ],
      slot: "Morning",
      status: "new",
      customerId: customer.id,
      jobId,
      createdAt: 1,
    }),
  );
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
  await t.mutation(api.invoices.setStatus, {
    token,
    id: invoice,
    status: "sent",
  });
  const slip = await t.mutation(api.packingSlips.create, {
    token,
    for: { jobId },
  });
  return { request, quote, invoice, slip };
}

const live = async (
  ids: Id<
    "quoteRequests" | "jobs" | "shopQuotes" | "invoices" | "packingSlips"
  >[],
) =>
  await t.run(async (ctx) =>
    Promise.all(
      ids.map(async (id) => (await ctx.db.get(id))?.archivedAt === undefined),
    ),
  );
const pay = (id: Id<"invoices">, paymentsCents: number) =>
  t.mutation(api.invoices.update, { token, id, paymentsCents });

async function worker(role: Role = "employee") {
  const who = await person(t, role);
  await t.mutation(api.jobs.assign, { token, jobId: job.id, userId: who.id });
  return who;
}

/** An override that takes a permission of the role away. */
const deny = (who: { id: Id<"adminUsers"> }, ...permissions: Permission[]) =>
  t.run(async (ctx) => {
    for (const permission of permissions) {
      await ctx.db.insert("permissionOverrides", {
        userId: who.id,
        grantedBy: who.id,
        createdAt: 1,
        permission,
        effect: "deny",
        reason: "test",
      });
    }
  });

async function grant(
  who: { id: Id<"adminUsers"> },
  ...permissions: Permission[]
) {
  for (const permission of permissions) {
    await t.mutation(api.people.setOverride, {
      token,
      userId: who.id,
      permission,
      effect: "grant",
      reason: "Helps in the office.",
    });
  }
}

describe("everything goes together and comes back together", () => {
  test("a customer, but not what was archived before it", async () => {
    const early = await newJob("Old gate");
    const earlyPaper = await paperwork(early);
    await put({ kind: "job", id: early });
    const { request, quote, invoice, slip } = await paperwork();
    const lone = await t.mutation(api.invoices.create, {
      token,
      for: { customerId: customer.id },
    });
    await t.mutation(api.archive.set, {
      token,
      record: { kind: "slip", id: slip },
      archived: true,
      reason: { kind: "duplicate" },
    });

    const plan = await planFor(customer);
    expect(plan.records.map((r) => [r.kind, r.id, r.files])).toEqual([
      ["request", request, 1],
      ["job", job.id, 0],
      ["quote", quote, 0],
      ["invoice", invoice, 0],
      ["invoice", lone, 0],
    ]);
    expect(plan.unpaidCents).toBe(90_000);
    await put(customer);
    const went = [request, job.id, quote, invoice, lone];
    expect(await live(went)).toEqual(went.map(() => false));

    expect((await planFor(customer)).records.map((r) => r.id)).toEqual(went);
    await bringBack(customer);
    expect(await live(went)).toEqual(went.map(() => true));
    const stayed = [slip, early, ...Object.values(earlyPaper)];
    expect(await live(stayed)).toEqual(stayed.map(() => false));
    const page = await t.query(api.customers.get, { token, id: customer.id });
    expect(page).toMatchObject({
      customer: { status: "active" },
      billedCents: 90_000,
    });
  });

  test("a job, with only what is on it, and its files stay stored", async () => {
    const other = await newJob("Gate");
    const elsewhere = await t.mutation(api.shopQuotes.create, {
      token,
      jobId: other,
    });
    const went = Object.values(await paperwork());
    await put(job);
    expect(await live([job.id, ...went])).toEqual([
      false,
      ...went.map(() => false),
    ]);
    expect(await live([other, elsewhere])).toEqual([true, true]);
    const stored = await t.run((ctx) =>
      ctx.db.system.query("_storage").collect(),
    );
    expect(stored).toHaveLength(1);
    await bringBack(job);
    expect(await live([job.id, ...went])).toEqual([
      true,
      ...went.map(() => true),
    ]);
  });

  test("a proposal, listed as one with its own number", async () => {
    const proposal = await newProposal();
    const { quote } = await paperwork();
    const listed = expect.arrayContaining([
      expect.objectContaining({
        kind: "proposal",
        id: proposal,
        label: expect.stringMatching(/^TSWS-P-/),
      }),
      expect.objectContaining({ kind: "quote", id: quote }),
    ]);
    for (const root of [job, customer]) {
      expect((await planFor(root)).records).toEqual(listed);
      await put(root);
      expect(await live([proposal])).toEqual([false]);
      expect((await planFor(root)).records).toEqual(listed);
      await bringBack(root);
      expect(await live([proposal])).toEqual([true]);
    }
  });

  test("each record says why, and what it went with", async () => {
    const { invoice } = await paperwork();
    await put(customer);
    await bringBack(customer);
    const { rows } = await t.query(api.history.list, {
      token,
      record: { kind: "invoice", id: invoice },
    });
    const went = { kind: "customer", label: "Carvell Grocers" };
    expect(rows.slice(0, 2)).toMatchObject([
      { change: { kind: "restored" }, reason: WHY, with: went },
      { change: { kind: "archived" }, reason: { kind: "mistake" }, with: went },
    ]);
    const own = await t.query(api.history.list, { token, record: customer });
    expect(own.rows.map((r) => [r.change.kind, r.with])).toEqual([
      ["restored", null],
      ["archived", null],
    ]);
  });

  test("a customer archived before its jobs went too comes back alone", async () => {
    const { invoice } = await paperwork();
    await t.run(async (ctx) => {
      await ctx.db.patch(customer.id, { status: "archived" });
      await ctx.db.patch(invoice, { archivedAt: 1 });
    });
    expect((await planFor(customer)).records).toEqual([]);
    await bringBack(customer);
    expect(await live([invoice])).toEqual([false]);
  });
});

describe("money that came in is never hidden", () => {
  test.each([
    [
      "paid",
      "first change its status",
      async (id: Id<"invoices">) => setStatus(id, "paid"),
    ],
    [
      "part paid",
      "first change its status or the amount paid",
      async (id: Id<"invoices">) => pay(id, 100),
    ],
    [
      "part paid, then void",
      "first change its status back, then the amount paid",
      async (id: Id<"invoices">) => {
        await pay(id, 100);
        await setStatus(id, "void");
      },
    ],
    [
      "part paid, and archived long ago",
      "first restore it, then change the payment back",
      async (id: Id<"invoices">) => {
        await pay(id, 100);
        await t.run((ctx) => ctx.db.patch(id, { archivedAt: 1 }));
      },
    ],
  ])(
    "an invoice that is %s stops its job and its customer",
    async (_, wayOut, make) => {
      const { invoice } = await paperwork();
      await make(invoice);
      for (const root of [job, customer]) {
        expect((await planFor(root)).blockers).toMatchObject([
          {
            kind: "invoice",
            id: invoice,
            why: expect.stringContaining(wayOut),
          },
        ]);
        await expect(put(root)).rejects.toThrow("has a payment on it");
      }
      expect(await live([job.id])).toEqual([true]);
    },
  );

  const setStatus = (id: Id<"invoices">, status: "paid" | "void") =>
    t.mutation(api.invoices.setStatus, {
      token,
      id,
      status,
      reason: status === "void" ? WHY : undefined,
    });
});

test("a job's quote does not leave its invoice behind", async () => {
  const { quote, invoice } = await paperwork();
  await t.run((ctx) => ctx.db.patch(invoice, { jobId: undefined }));
  await expect(put(job)).rejects.toThrow("but is not on this job");
  expect(await live([quote])).toEqual([true]);
  await put(customer);
  expect(await live([quote, invoice])).toEqual([false, false]);
});

test("a job's quote does not leave a paid invoice behind either", async () => {
  const { quote, invoice } = await paperwork();
  await pay(invoice, 100);
  for (const archivedAt of [undefined, 1]) {
    await t.run((ctx) =>
      ctx.db.patch(invoice, { jobId: undefined, archivedAt }),
    );
    expect((await planFor(job)).blockers).toMatchObject([{ id: invoice }]);
    await expect(put(job)).rejects.toThrow("has a payment on it");
  }
  expect(await live([job.id, quote])).toEqual([true, true]);
});

test("another customer's slip on the job stays", async () => {
  const { slip } = await paperwork();
  const other = await t.mutation(api.customers.create, {
    token,
    customer: { kind: "company", name: "Harlan Feed" },
  });
  await t.run((ctx) => ctx.db.patch(slip, { customerId: other }));
  await put(customer);
  expect(await live([job.id, slip])).toEqual([false, true]);
});

describe("someone clocked in", () => {
  const entries = (userId: Id<"adminUsers">) =>
    t.run(async (ctx) =>
      (await ctx.db.query("timeEntries").collect()).filter(
        (e) => e.userId === userId,
      ),
    );

  test("goes over to shop time in the same second, and it is written down", async () => {
    const who = await worker();
    const mine = { token: who.token };
    await t.mutation(api.timeClock.clockIn, { ...mine, jobId: job.id });
    expect((await planFor(customer)).clockedIn).toEqual(["employee"]);
    await put(customer);

    const [before, after, ...rest] = await entries(who.id);
    expect(rest).toEqual([]);
    expect(before).toMatchObject({ kind: "job", jobId: job.id });
    expect(after).toMatchObject({
      kind: "shop",
      shiftId: before?.shiftId,
      startedAt: before?.endedAt,
    });
    expect(after?.endedAt).toBeUndefined();
    const edits = await t.run((ctx) => ctx.db.query("timeEdits").collect());
    expect(edits).toMatchObject([
      {
        userId: who.id,
        reason:
          "The job's customer was archived. Reason picked: Made by mistake.",
      },
    ]);

    const day = await t.query(api.timeClock.myDay, mine);
    expect(day.open).toMatchObject({ kind: "shop", job: null });
    expect(await t.query(api.timeClock.myJobs, mine)).toEqual([]);
  });

  test("who archives it themselves is written down too, with the reason but not its note", async () => {
    const me = await worker("developer");
    const mine = { token: me.token };
    await t.mutation(api.timeClock.clockIn, { ...mine, jobId: job.id });
    await archiveAll(t, {
      ...mine,
      root: job,
      // Workers read their own timesheet, but not the job's history.
      reason: { kind: "duplicate", note: "They never pay" },
    });

    const [, running] = await entries(me.id);
    const week = await t.query(api.timeClock.week, {
      ...mine,
      userId: me.id,
      weekStart: Date.now(),
    });
    expect(week.edits).toMatchObject([
      {
        entryId: running?._id,
        by: "developer",
        reason: "The job was archived. Reason picked: Duplicate.",
        before: { kind: "job", jobId: job.id, startedAt: running?.startedAt },
        after: { kind: "shop", startedAt: running?.startedAt },
      },
    ]);
  });

  test("two people on two jobs of one customer both go over", async () => {
    const gate = await newJob("Gate");
    const crew = [
      [await worker(), job.id],
      [await person(t, "manager"), gate],
    ] as const;
    await t.mutation(api.jobs.assign, {
      token,
      jobId: gate,
      userId: crew[1][0].id,
    });
    for (const [who, jobId] of crew) {
      await t.mutation(api.timeClock.clockIn, { token: who.token, jobId });
    }
    await put(customer);
    for (const [who] of crew) {
      const day = await t.query(api.timeClock.myDay, { token: who.token });
      expect(day.open).toMatchObject({ kind: "shop", job: null });
    }
  });

  test("on a break from the job, comes back to shop time", async () => {
    const who = await worker();
    const mine = { token: who.token };
    await t.mutation(api.timeClock.clockIn, { ...mine, jobId: job.id });
    await t.mutation(api.timeClock.switchTo, {
      ...mine,
      kind: "break",
    });
    expect((await planFor(job)).clockedIn).toEqual([]);
    await put(job);
    const day = await t.query(api.timeClock.myDay, mine);
    expect(day.resume).toEqual({ kind: "shop", job: null });
  });

  test("hours already worked stay on the week, marked", async () => {
    const who = await worker();
    const startedAt = Date.now() - 2 * HOUR;
    await t.mutation(api.timeClock.addEntry, {
      token,
      userId: who.id,
      startedAt,
      endedAt: startedAt + HOUR,
      work: { kind: "job", jobId: job.id },
      reason: "Missed punch.",
    });
    const week = () =>
      t.query(api.timeClock.week, {
        token,
        userId: who.id,
        weekStart: startedAt,
      });
    const payroll = () =>
      t.query(api.timeClock.payrollCsv, { token, weekStart: startedAt });
    const before = await week();
    const paid = await payroll();
    expect(paid).toContain("employee");
    await put(customer);
    expect(await payroll()).toBe(paid);
    const after = await week();
    expect(after.totals).toEqual(before.totals);
    expect(after.entries).toMatchObject([
      { job: { _id: job.id, archived: true } },
    ]);
  });
});

describe("while the list was open", () => {
  const CHANGED = "changed since you opened the list";
  /** Agrees to a list read before `change` happened. */
  async function lateFor(root: Root, change: () => Promise<unknown>) {
    const { seen } = await planFor(root);
    await change();
    return put(root, { seen });
  }

  test("somebody billed the work", async () => {
    const quote = await t.mutation(api.shopQuotes.create, {
      token,
      jobId: job.id,
    });
    await t.mutation(api.shopQuotes.update, {
      token,
      id: quote,
      lineItems: [LINE],
    });
    const bill = () =>
      t.mutation(api.invoices.createFromQuote, { token, quoteId: quote });
    await expect(lateFor(job, bill)).rejects.toThrow(CHANGED);
    expect(await live([job.id, quote])).toEqual([true, true]);
  });

  test("somebody was paid", async () => {
    const { invoice } = await paperwork();
    await expect(lateFor(job, () => pay(invoice, 100))).rejects.toThrow(
      "has a payment on it",
    );
  });

  test("somebody clocked in", async () => {
    const who = await worker();
    const clockIn = () =>
      t.mutation(api.timeClock.clockIn, { token: who.token, jobId: job.id });
    await expect(lateFor(job, clockIn)).rejects.toThrow(CHANGED);
  });

  test("somebody clocked out and in again", async () => {
    const who = await worker();
    const mine = { token: who.token };
    await t.mutation(api.timeClock.clockIn, { ...mine, jobId: job.id });
    const again = async () => {
      await t.mutation(api.timeClock.clockOut, mine);
      await t.mutation(api.timeClock.clockIn, { ...mine, jobId: job.id });
    };
    await expect(lateFor(job, again)).rejects.toThrow(CHANGED);
  });

  test("somebody added a job", async () => {
    await expect(lateFor(customer, () => newJob("Gate"))).rejects.toThrow(
      CHANGED,
    );
  });

  test("the amount owed changed", async () => {
    const { invoice } = await paperwork();
    const reprice = () =>
      t.mutation(api.invoices.update, {
        token,
        id: invoice,
        lineItems: [{ ...LINE, rateCents: 1 }],
      });
    await expect(lateFor(job, reprice)).rejects.toThrow(CHANGED);
  });
});

describe("coming back", () => {
  const alone = (record: { kind: "invoice"; id: Id<"invoices"> }) =>
    t.mutation(api.archive.set, {
      token,
      record,
      archived: false,
      reason: WHY,
    });

  test("one record points at the job or customer it is on", async () => {
    const { invoice } = await paperwork();
    const record = { kind: "invoice", id: invoice } as const;
    await put(job);
    await expect(alone(record)).rejects.toThrow("Restore the job instead");
    await put(customer);
    await expect(alone(record)).rejects.toThrow(
      "It is on the customer Carvell Grocers, which is archived.",
    );
    await expect(bringBack(job)).rejects.toThrow("Restore the customer first");
    expect(await t.query(api.archive.parent, { token, record })).toEqual({
      root: customer,
      label: "Carvell Grocers",
      together: false,
    });
    await bringBack(customer);
    await bringBack(job);
    expect(await t.query(api.archive.parent, { token, record })).toBeNull();
    expect(await live([invoice])).toEqual([true]);
  });

  test("nothing does when one invoice would bill the same work twice", async () => {
    const other = await newJob("Gate");
    const { quote, invoice, slip } = await paperwork();
    await t.run((ctx) => ctx.db.patch(quote, { jobId: other }));
    await put(job);
    const second = await t.mutation(api.invoices.createFromQuote, {
      token,
      quoteId: quote,
    });
    expect((await planFor(job)).blockers).toMatchObject([
      { kind: "invoice", id: second },
    ]);
    await expect(bringBack(job)).rejects.toThrow("bills the same quote");
    expect(await live([job.id, invoice, slip])).toEqual([false, false, false]);
  });

  test("nor when a newer quote answers the same request", async () => {
    const { request, quote } = await paperwork();
    await t.run((ctx) => ctx.db.patch(quote, { requestId: request }));
    await put(job);
    const newer = await t.mutation(api.shopQuotes.create, {
      token,
      jobId: await newJob("Gate"),
    });
    await t.run((ctx) => ctx.db.patch(newer, { requestId: request }));
    expect((await planFor(job)).blockers).toMatchObject([
      { kind: "quote", id: newer },
    ]);
    await expect(bringBack(job)).rejects.toThrow("answers the same request");
    expect(await live([job.id, quote])).toEqual([false, false]);
  });
});

describe("the confirm screen", () => {
  test("points at the archived customer, named only for who may open it", async () => {
    const who = await worker();
    await grant(who, ARCHIVE_NEEDS.job);
    await put(job);
    await put(customer);
    const planOf = async (as: string) =>
      (await t.query(api.archive.preview, { token: as, root: job }))?.plan;
    const refused = { root: customer, label: "Carvell Grocers" };
    expect(await planOf(token)).toEqual({
      refused: { ...refused, together: false },
    });
    expect(await planOf(who.token)).toEqual({
      refused: { ...refused, label: null, together: false },
    });
  });

  test("shows a request whose quote was archived as waiting for one, as the inbox does", async () => {
    const { request, quote } = await paperwork();
    await t.run(async (ctx) => {
      await ctx.db.patch(request, { status: "quoted" });
      await ctx.db.patch(quote, { requestId: request });
    });
    const shown = async () =>
      (await planFor(job)).records.find((r) => r.id === request)?.status;
    expect(await shown()).toBe("quoted");
    await t.run((ctx) => ctx.db.patch(quote, { archivedAt: 1 }));
    expect(await shown()).toBe("new");
  });

  test("sends the day an invoice is due, which decides if it is overdue", async () => {
    const { invoice } = await paperwork();
    await t.run((ctx) => ctx.db.patch(invoice, { dueAt: 5 }));
    expect((await planFor(job)).records).toContainEqual(
      expect.objectContaining({ id: invoice, status: "sent", until: 5 }),
    );
  });
});

test("another customer's archived job does not hold a record back", async () => {
  const { invoice } = await paperwork();
  const other = await t.mutation(api.customers.create, {
    token,
    customer: { kind: "company", name: "Harlan Feed" },
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(invoice, { customerId: other, archivedAt: 1 });
    await ctx.db.patch(job.id, { archivedAt: 1 });
  });
  const record = { kind: "invoice", id: invoice } as const;
  expect(await t.query(api.archive.parent, { token, record })).toBeNull();
});

describe("who may", () => {
  test("nobody learns what is on a job they can't see all of", async () => {
    const { invoice } = await paperwork();
    const who = await worker("manager");
    await grant(who, "jobs.write");
    const shown = await t.query(api.archive.preview, {
      token: who.token,
      root: job,
    });
    expect(shown?.plan).toEqual({ refused: expect.any(String) });
    expect(JSON.stringify(shown?.plan)).not.toMatch(/90|TSWS|Whitfield/);
    await expect(put(job, { token: who.token })).rejects.toThrow(
      "Ask the owner",
    );
    expect(await live([invoice])).toEqual([true]);
  });

  test("a paid invoice in the way is not given away to who can't open it", async () => {
    const lone = await t.mutation(api.invoices.create, {
      token,
      for: { jobId: job.id },
    });
    await pay(lone, 100);
    const who = await worker("manager");
    await grant(who, "jobs.write");
    for (const archivedAt of [undefined, 1]) {
      await t.run((ctx) => ctx.db.patch(lone, { archivedAt }));
      const shown = await t.query(api.archive.preview, {
        token: who.token,
        root: job,
      });
      expect(shown?.plan).toEqual({
        refused: expect.stringContaining("Ask the owner"),
      });
      expect(JSON.stringify(shown?.plan)).not.toMatch(/TSWS|payment/);
    }
  });

  test("a job outside the caller's reach keeps its customer", async () => {
    const who = await worker("manager");
    await grant(who, "jobs.write", "businesses.read", "businesses.write");
    await deny(who, "jobs.read.all");
    await newJob("Not theirs");
    await expect(put(customer, { token: who.token })).rejects.toThrow(
      "Ask the owner",
    );
    await put(job, { token: who.token });
    expect(await live([job.id])).toEqual([false]);
  });

  test("an archived invoice still opens for someone who can't open its job", async () => {
    const { invoice } = await paperwork();
    await put(job);
    const who = await person(t, "manager");
    await grant(who, "financials.read", "financials.write");
    await deny(who, "jobs.read.all");
    const record = { kind: "invoice", id: invoice } as const;
    const { token: theirs } = who;
    expect(await t.query(api.archive.parent, { token: theirs, record })).toBe(
      "hidden",
    );
  });

  test("what was typed about a customer or job stays with who may open it", async () => {
    const { invoice } = await paperwork();
    const note = "They never pay";
    await put(job, { reason: { kind: "other", note } });
    const who = await person(t, "manager");
    await grant(who, "financials.read", "financials.write");
    await deny(who, "jobs.read.all");
    const reasons = async (as: string) => {
      const { rows } = await t.query(api.history.list, {
        token: as,
        record: { kind: "invoice", id: invoice },
      });
      const list = await t.query(api.invoices.list, { token: as });
      return [
        rows[0]?.reason,
        list.find(({ _id }) => _id === invoice)?.putAway?.reason,
      ];
    };
    const full = { kind: "other", note };
    expect(await reasons(token)).toEqual([full, full]);
    const picked = { kind: "other" };
    expect(await reasons(who.token)).toEqual([picked, picked]);

    await bringBack(job);
    expect((await reasons(token))[0]).toBe(WHY);
    expect((await reasons(who.token))[0]).toBeNull();
  });

  test("a link to a job that is not there, or not theirs, finds nothing", async () => {
    const who = await person(t, "employee");
    await grant(who, "jobs.write");
    for (const [as, id] of [
      [token, "nonsense"],
      [who.token, job.id],
    ] as const) {
      const root = { kind: "job", id } as const;
      expect(
        await t.query(api.archive.preview, { token: as, root }),
      ).toBeNull();
    }
  });

  test("a person whose time is private is counted, not named", async () => {
    const hand = await worker();
    await t.mutation(api.timeClock.clockIn, {
      token: hand.token,
      jobId: job.id,
    });
    const who = await worker("hr");
    await grant(who, "jobs.write");
    await deny(who, "time.read.all", "time.read.team");
    expect((await planFor(job, who.token)).clockedIn).toEqual([null]);
  });
});

describe("in one go", () => {
  const fill = (count: number) =>
    t.run(async (ctx) => {
      for (let n = 0; n < count; n++) {
        await ctx.db.insert("packingSlips", {
          number: `TSWS-P-${n}`,
          customerId: customer.id,
          jobId: job.id,
          shipToName: "Yard",
          shippedAt: 1,
          lineItems: [],
          createdAt: n,
          updatedAt: n,
        });
      }
    });

  test("the most it takes, there and back", async () => {
    await fill(MAX_AT_ONCE);
    await put(job);
    const archived = () =>
      t.run(
        async (ctx) =>
          (await ctx.db.query("packingSlips").collect()).filter(
            (slip) => slip.archivedAt !== undefined,
          ).length,
      );
    expect(await archived()).toBe(MAX_AT_ONCE);
    await bringBack(job);
    expect(await archived()).toBe(0);
  });

  test("one more is refused before anything is written", async () => {
    await fill(MAX_AT_ONCE + 1);
    await expect(put(job)).rejects.toThrow(
      /too many for one go.*restore it by itself too/,
    );
    expect(await live([job.id])).toEqual([true]);
  });

  test("a proposal counts towards the most", async () => {
    await fill(MAX_AT_ONCE);
    await newProposal();
    await expect(put(job)).rejects.toThrow("too many for one go");
  });
});

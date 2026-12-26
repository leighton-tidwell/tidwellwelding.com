import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { Permission, Role } from "./lib/permissions";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
]);

const PASSWORD = "a-long-enough-password";

function setup() {
  const t = convexTest(schema, modules);
  rateLimiterComponent.register(t);
  return t;
}
type T = ReturnType<typeof setup>;
type Person = { id: Id<"adminUsers">; token: string };

/** A signed-in account of the given role, set up through the real link. */
async function person(
  t: T,
  role: Role,
  opts: { email?: string; name?: string; supervisorId?: Id<"adminUsers"> } = {},
): Promise<Person> {
  const email = opts.email ?? `${role}@example.com`;
  const id = await t.mutation(internal.auth.createAdminUser, {
    email,
    role,
    name: opts.name ?? role,
    supervisorId: opts.supervisorId,
  });
  const link = await t.mutation(internal.auth.issueSetupToken, { userId: id });
  await t.mutation(api.auth.setPassword, { token: link, password: PASSWORD });
  const res = await t.mutation(api.auth.login, { email, password: PASSWORD });
  if (!res.ok || !res.token) throw new Error(`login failed: ${res.error}`);
  return { id, token: res.token };
}

async function refused(p: Promise<unknown>, snippet = "access") {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "expected the call to be refused").toBeInstanceOf(ConvexError);
  expect(String((err as ConvexError<string>).data)).toContain(snippet);
}

async function override(
  t: T,
  userId: Id<"adminUsers">,
  permission: Permission,
  effect: "grant" | "deny",
  grantedBy: Id<"adminUsers">,
) {
  await t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      userId,
      permission,
      effect,
      reason: "test",
      grantedBy,
      createdAt: Date.now(),
    }),
  );
}

/** A company the shop works for, with one contact. */
async function company(t: T, name = "Ferris Fabrication LLC") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const customerId = await ctx.db.insert("customers", {
      kind: "company",
      name,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      customerId,
      name: "Wade Ferris",
      phone: "8175550142",
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(customerId, { primaryContactId: contactId });
    return { customerId, contactId };
  });
}

/** The shop as the role tests need it: a manager with one report, a second
 * employee outside the team, and three jobs. */
async function shop(t: T) {
  const owner = await person(t, "owner");
  const manager = await person(t, "manager", { name: "Marco Diaz" });
  const employee = await person(t, "employee", {
    name: "Ella Ruiz",
    supervisorId: manager.id,
  });
  const outsider = await person(t, "employee", {
    email: "other@example.com",
    name: "Owen Park",
  });
  const biz = await company(t);
  const create = (title: string, managerId?: Id<"adminUsers">) =>
    t.mutation(api.jobs.create, {
      token: owner.token,
      customerId: biz.customerId,
      title,
      managerId,
    });
  const managed = await create("Trailer hitch rebuild", manager.id);
  const crewed = await create("Stair stringers");
  const elsewhere = await create("Gate hinges");
  await t.mutation(api.jobs.assign, {
    token: owner.token,
    jobId: crewed,
    userId: employee.id,
  });
  await t.mutation(api.jobs.assign, {
    token: owner.token,
    jobId: elsewhere,
    userId: outsider.id,
  });
  return {
    owner,
    manager,
    employee,
    outsider,
    biz,
    managed,
    crewed,
    elsewhere,
  };
}

const titles = (rows: { title: string }[]) => rows.map((r) => r.title).sort();

/** An invoice and a slip on the job, so money and shipments can be checked. */
async function billJob(t: T, jobId: Id<"jobs">, customerId: Id<"customers">) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const invoiceId = await ctx.db.insert("invoices", {
      number: "TSWS-010126",
      status: "sent",
      customerId,
      jobId,
      issuedAt: now,
      lineItems: [
        {
          qty: 2,
          unit: "hr",
          description: "Stringer welds",
          rateCents: 15000,
          taxable: false,
        },
      ],
      discountCents: 0,
      taxRateBasisPoints: 0,
      paymentsCents: 0,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("packingSlips", {
      number: "PS-010126",
      customerId,
      jobId,
      invoiceId,
      shipToName: "Ferris Fabrication LLC",
      shippedAt: now,
      lineItems: [],
      createdAt: now,
      updatedAt: now,
    });
    return invoiceId;
  });
}

describe("who sees which jobs", () => {
  test("an employee sees only the jobs they are on", async () => {
    const t = setup();
    const s = await shop(t);
    const rows = await t.query(api.jobs.list, { token: s.employee.token });
    expect(titles(rows)).toEqual(["Stair stringers"]);
    expect(
      await t.query(api.jobs.get, { token: s.employee.token, id: s.managed }),
    ).toBeNull();
    expect(
      await t.query(api.jobs.get, { token: s.employee.token, id: s.elsewhere }),
    ).toBeNull();
  });

  test("an employee sees no sign-in email in place of a missing name", async () => {
    const t = setup();
    const s = await shop(t);
    await t.run(async (ctx) => {
      for (const who of [s.owner, s.manager]) {
        await ctx.db.patch(who.id, { name: undefined });
      }
      await ctx.db.patch(s.crewed, { managerId: s.manager.id });
    });
    const token = s.employee.token;
    const page = await t.query(api.jobs.get, { token, id: s.crewed });
    expect(page?.manager?.name).toBe("Unnamed manager");
    expect(page?.crew[0]?.assignedByName).toBe("Unnamed owner");
    const [row] = await t.query(api.jobs.list, { token });
    expect(row?.managerName).toBe("Unnamed manager");
  });

  test("an employee taken off a job loses it, while the job keeps them as past crew", async () => {
    const t = setup();
    const s = await shop(t);
    const page = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    const assignmentId = page?.crew[0]?._id;
    if (!assignmentId) throw new Error("no crew");
    await t.mutation(api.jobs.unassign, { token: s.owner.token, assignmentId });

    expect(await t.query(api.jobs.list, { token: s.employee.token })).toEqual(
      [],
    );
    expect(
      await t.query(api.jobs.get, { token: s.employee.token, id: s.crewed }),
    ).toBeNull();

    const after = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    expect(after?.crew).toEqual([]);
    expect(after?.pastCrew).toHaveLength(1);
    expect(after?.pastCrew[0]).toMatchObject({
      name: "Ella Ruiz",
      assignedByName: "owner",
      unassignedByName: "owner",
    });
    expect(after?.pastCrew[0]?.to).toBeGreaterThanOrEqual(
      after?.pastCrew[0]?.from ?? Number.POSITIVE_INFINITY,
    );
  });

  test("what the customer wrote in and who dealt with them before stay in the office", async () => {
    const t = setup();
    const s = await shop(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("quoteRequests", {
        requestId: "Q-1",
        name: "Tom Keller",
        phone: "8175550110",
        job: { type: "Repair", desc: "Quoted lower elsewhere" },
        slot: "am",
        status: "converted",
        jobId: s.crewed,
        createdAt: Date.now(),
      });
      await ctx.db.insert("contactHistory", {
        subjectType: "job",
        customerId: s.biz.customerId,
        jobId: s.crewed,
        changedAt: Date.now(),
        changedBy: s.owner.id,
      });
    });
    const page = (token: string) =>
      t.query(api.jobs.get, { token, id: s.crewed });

    const worker = await page(s.employee.token);
    expect(worker?.request).toBeNull();
    expect(worker?.contactHistory).toEqual([]);
    const manager = await page(s.manager.token);
    expect(manager?.request?.jobDesc).toBe("Quoted lower elsewhere");
    expect(manager?.contactHistory).toHaveLength(1);
  });

  test("an employee's job page has the site contact and slips but no dollars", async () => {
    const t = setup();
    const s = await shop(t);
    await billJob(t, s.crewed, s.biz.customerId);
    const page = await t.query(api.jobs.get, {
      token: s.employee.token,
      id: s.crewed,
    });
    expect(page?.contact?.name).toBe("Wade Ferris");
    expect(page?.contact?.phone).toBe("8175550142");
    expect(page?.packingSlips.map((p) => p.number)).toEqual(["PS-010126"]);
    expect(page?.invoices).toBeNull();
    expect(page?.can).toEqual({
      edit: false,
      assign: false,
      money: false,
      bill: false,
      openRequest: false,
      openSlips: false,
      openCustomer: false,
    });
    expect(JSON.stringify(page)).not.toContain("15000");
  });

  test("a manager sees jobs they manage and jobs their reports are on", async () => {
    const t = setup();
    const s = await shop(t);
    const rows = await t.query(api.jobs.list, { token: s.manager.token });
    expect(titles(rows)).toEqual(["Stair stringers", "Trailer hitch rebuild"]);
    expect(
      await t.query(api.jobs.get, { token: s.manager.token, id: s.elsewhere }),
    ).toBeNull();
    const page = await t.query(api.jobs.get, {
      token: s.manager.token,
      id: s.managed,
    });
    expect(page?.can.money).toBe(false);
    expect(page?.can.openCustomer).toBe(true);
  });

  test("HR, the owner and the developer see every job; only the money roles see dollars", async () => {
    const t = setup();
    const s = await shop(t);
    await billJob(t, s.crewed, s.biz.customerId);
    const hr = await person(t, "hr");
    const developer = await person(t, "developer");

    for (const viewer of [hr, s.owner, developer]) {
      const rows = await t.query(api.jobs.list, { token: viewer.token });
      expect(rows).toHaveLength(3);
    }
    const hrPage = await t.query(api.jobs.get, {
      token: hr.token,
      id: s.crewed,
    });
    expect(hrPage?.invoices).toBeNull();
    const ownerPage = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    expect(ownerPage?.invoices?.[0]?.amounts?.totalCents).toBe(30000);
    expect(ownerPage?.can).toEqual({
      edit: true,
      assign: true,
      money: true,
      bill: true,
      openRequest: true,
      openSlips: true,
      openCustomer: true,
    });
  });

  test("a deactivated account is refused", async () => {
    const t = setup();
    const s = await shop(t);
    await t.mutation(api.people.setActive, {
      token: s.owner.token,
      userId: s.employee.id,
      active: false,
    });
    await refused(
      t.query(api.jobs.list, { token: s.employee.token }),
      "Not signed in",
    );
    await refused(
      t.query(api.jobs.get, { token: s.employee.token, id: s.crewed }),
      "Not signed in",
    );
  });

  test("a signed-out caller is refused", async () => {
    const t = setup();
    await refused(t.query(api.jobs.list, { token: "nope" }), "Not signed in");
  });

  test("a deny on jobs.read.all narrows HR to their own team", async () => {
    const t = setup();
    const s = await shop(t);
    const hr = await person(t, "hr");
    await override(t, hr.id, "jobs.read.all", "deny", s.owner.id);
    expect(await t.query(api.jobs.list, { token: hr.token })).toEqual([]);
    expect(
      await t.query(api.jobs.get, { token: hr.token, id: s.crewed }),
    ).toBeNull();
  });

  test("a deny on every job permission refuses the jobs list outright", async () => {
    const t = setup();
    const s = await shop(t);
    await override(t, s.employee.id, "jobs.read.assigned", "deny", s.owner.id);
    await refused(t.query(api.jobs.list, { token: s.employee.token }));
  });

  test("a deny on financials.read hides the owner's dollars", async () => {
    const t = setup();
    const s = await shop(t);
    await billJob(t, s.crewed, s.biz.customerId);
    await override(t, s.owner.id, "financials.read", "deny", s.owner.id);
    const page = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    expect(page?.invoices).toBeNull();
    expect(page?.can.money).toBe(false);
  });

  test("a granted financials.read shows a manager the dollars", async () => {
    const t = setup();
    const s = await shop(t);
    await billJob(t, s.crewed, s.biz.customerId);
    await override(t, s.manager.id, "financials.read", "grant", s.owner.id);
    const page = await t.query(api.jobs.get, {
      token: s.manager.token,
      id: s.crewed,
    });
    expect(page?.invoices?.[0]?.amounts?.totalCents).toBe(30000);
  });
});

describe("assigning crew", () => {
  test("assigning twice keeps one open assignment", async () => {
    const t = setup();
    const s = await shop(t);
    const again = await t.mutation(api.jobs.assign, {
      token: s.owner.token,
      jobId: s.crewed,
      userId: s.employee.id,
    });
    const page = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    expect(page?.crew.map((c) => c._id)).toEqual([again]);
  });

  test("a manager assigns their own report to a job they manage", async () => {
    const t = setup();
    const s = await shop(t);
    await t.mutation(api.jobs.assign, {
      token: s.manager.token,
      jobId: s.managed,
      userId: s.employee.id,
    });
    const page = await t.query(api.jobs.get, {
      token: s.manager.token,
      id: s.managed,
    });
    expect(page?.crew.map((c) => c.name)).toEqual(["Ella Ruiz"]);
    expect(page?.crew[0]?.assignedByName).toBe("Marco Diaz");
    expect(page?.can.assign).toBe(true);
  });

  test("a manager cannot assign someone outside their team", async () => {
    const t = setup();
    const s = await shop(t);
    await refused(
      t.mutation(api.jobs.assign, {
        token: s.manager.token,
        jobId: s.managed,
        userId: s.outsider.id,
      }),
    );
  });

  test("a manager cannot assign onto a job outside their scope", async () => {
    const t = setup();
    const s = await shop(t);
    await refused(
      t.mutation(api.jobs.assign, {
        token: s.manager.token,
        jobId: s.elsewhere,
        userId: s.employee.id,
      }),
    );
  });

  test("a manager cannot take someone outside their team off a job", async () => {
    const t = setup();
    const s = await shop(t);
    const outsiderOn = await t.mutation(api.jobs.assign, {
      token: s.owner.token,
      jobId: s.managed,
      userId: s.outsider.id,
    });
    await refused(
      t.mutation(api.jobs.unassign, {
        token: s.manager.token,
        assignmentId: outsiderOn,
      }),
    );
  });

  test("a manager's job page marks only their own people as movable", async () => {
    const t = setup();
    const s = await shop(t);
    for (const who of [s.employee, s.outsider]) {
      await t.mutation(api.jobs.assign, {
        token: s.owner.token,
        jobId: s.managed,
        userId: who.id,
      });
    }
    const page = await t.query(api.jobs.get, {
      token: s.manager.token,
      id: s.managed,
    });
    const movable = Object.fromEntries(
      (page?.crew ?? []).map((c) => [c.name, c.movable]),
    );
    expect(movable).toEqual({ "Ella Ruiz": true, "Owen Park": false });
    const employeeView = await t.query(api.jobs.get, {
      token: s.employee.token,
      id: s.managed,
    });
    expect(employeeView?.crew.every((c) => !c.movable)).toBe(true);
  });

  test("the people a manager can pick are themselves and their team", async () => {
    const t = setup();
    const s = await shop(t);
    const people = await t.query(api.jobs.assignable, {
      token: s.manager.token,
      jobId: s.managed,
    });
    expect(people.map((p) => p.name).sort()).toEqual([
      "Ella Ruiz",
      "Marco Diaz",
    ]);
  });

  test("a manager narrowed to their own jobs cannot move their reports", async () => {
    const t = setup();
    const s = await shop(t);
    await t.mutation(api.jobs.assign, {
      token: s.owner.token,
      jobId: s.managed,
      userId: s.manager.id,
    });
    await override(t, s.manager.id, "jobs.read.team", "deny", s.owner.id);
    await refused(
      t.mutation(api.jobs.assign, {
        token: s.manager.token,
        jobId: s.managed,
        userId: s.employee.id,
      }),
    );
  });

  test("an employee and HR cannot assign", async () => {
    const t = setup();
    const s = await shop(t);
    const hr = await person(t, "hr");
    for (const who of [s.employee, hr]) {
      await refused(
        t.mutation(api.jobs.assign, {
          token: who.token,
          jobId: s.crewed,
          userId: s.employee.id,
        }),
      );
    }
  });

  test("a deactivated person cannot be put on a job", async () => {
    const t = setup();
    const s = await shop(t);
    await t.mutation(api.people.setActive, {
      token: s.owner.token,
      userId: s.outsider.id,
      active: false,
    });
    await refused(
      t.mutation(api.jobs.assign, {
        token: s.owner.token,
        jobId: s.managed,
        userId: s.outsider.id,
      }),
      "still on staff",
    );
  });
});

describe("creating and editing jobs", () => {
  test("jobs are numbered by the day, with a count from the second", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 21, 18), toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const t = setup();
    const s = await shop(t);
    const rows = await t.query(api.jobs.list, { token: s.owner.token });
    expect(rows.map((r) => r.number).sort()).toEqual([
      "TSWS-J-122126",
      "TSWS-J-122126-2",
      "TSWS-J-122126-3",
    ]);
  });

  test("only jobs.write may create or edit a job", async () => {
    const t = setup();
    const s = await shop(t);
    const hr = await person(t, "hr");
    for (const who of [hr, s.manager, s.employee]) {
      await refused(
        t.mutation(api.jobs.create, {
          token: who.token,
          customerId: s.biz.customerId,
          title: "Nope",
        }),
      );
      await refused(
        t.mutation(api.jobs.update, {
          token: who.token,
          id: s.crewed,
          status: "complete",
        }),
      );
    }
  });

  test("a manager granted jobs.write edits only jobs in their scope", async () => {
    const t = setup();
    const s = await shop(t);
    await override(t, s.manager.id, "jobs.write", "grant", s.owner.id);
    await t.mutation(api.jobs.update, {
      token: s.manager.token,
      id: s.managed,
      status: "in_progress",
    });
    await refused(
      t.mutation(api.jobs.update, {
        token: s.manager.token,
        id: s.elsewhere,
        status: "complete",
      }),
    );
    await refused(
      t.mutation(api.packingSlips.create, {
        token: s.manager.token,
        for: { jobId: s.elsewhere },
      }),
    );
  });

  test("billing a slip needs the slip's job in the caller's scope", async () => {
    const t = setup();
    const s = await shop(t);
    await override(t, s.manager.id, "financials.write", "grant", s.owner.id);
    const slipOn = (jobId: Id<"jobs">) =>
      t.mutation(api.packingSlips.create, {
        token: s.owner.token,
        for: { jobId },
      });
    await refused(
      t.mutation(api.invoices.createFromPackingSlip, {
        token: s.manager.token,
        packingSlipId: await slipOn(s.elsewhere),
      }),
    );
    const mine = await slipOn(s.managed);
    const invoiceId = await t.mutation(api.invoices.createFromPackingSlip, {
      token: s.manager.token,
      packingSlipId: mine,
    });
    const billed = await t.query(api.packingSlips.get, {
      token: s.owner.token,
      id: mine,
    });
    expect(billed?.invoiceId).toBe(invoiceId);
  });

  test("billing a slip on no job needs every job in the caller's scope", async () => {
    const t = setup();
    const s = await shop(t);
    await override(t, s.manager.id, "financials.write", "grant", s.owner.id);
    const packingSlipId = await t.mutation(api.packingSlips.create, {
      token: s.owner.token,
      for: { customerId: s.biz.customerId },
    });
    const bill = () =>
      t.mutation(api.invoices.createFromPackingSlip, {
        token: s.manager.token,
        packingSlipId,
      });
    await refused(bill());
    await override(t, s.manager.id, "jobs.read.all", "grant", s.owner.id);
    const invoiceId = await bill();
    const slip = await t.run((ctx) => ctx.db.get(packingSlipId));
    expect(slip?.invoiceId).toBe(invoiceId);
  });

  test("billing a quote needs the quote's job in the caller's scope", async () => {
    const t = setup();
    const s = await shop(t);
    await override(t, s.manager.id, "financials.write", "grant", s.owner.id);
    const quoteOn = (jobId: Id<"jobs">) =>
      t.mutation(api.shopQuotes.create, { token: s.owner.token, jobId });
    const theirs = await quoteOn(s.elsewhere);
    await refused(
      t.mutation(api.invoices.createFromQuote, {
        token: s.manager.token,
        quoteId: theirs,
      }),
    );
    const mine = await quoteOn(s.managed);
    // The answer names the price, which they may not see.
    await refused(
      t.mutation(api.invoices.createFromQuote, {
        token: s.manager.token,
        quoteId: mine,
        totalCents: 1,
      }),
    );
    const invoiceId = await t.mutation(api.invoices.createFromQuote, {
      token: s.manager.token,
      quoteId: mine,
    });
    const invoice = await t.run((ctx) => ctx.db.get(invoiceId));
    expect(invoice).toMatchObject({ jobId: s.managed, shopQuoteId: mine });
  });

  describe("a quote or invoice on a job outside the caller's scope", () => {
    type Papers = { quoteId: Id<"shopQuotes">; invoiceId: Id<"invoices"> };
    const writes: [
      string,
      (t: T, token: string, p: Papers) => Promise<unknown>,
    ][] = [
      [
        "quote edit",
        (t, token, p) =>
          t.mutation(api.shopQuotes.update, {
            token,
            id: p.quoteId,
            customerPo: "PO-1",
          }),
      ],
      [
        "quote status change",
        (t, token, p) =>
          t.mutation(api.shopQuotes.setStatus, {
            token,
            id: p.quoteId,
            status: "accepted",
          }),
      ],
      [
        "quote archive",
        (t, token, p) =>
          t.mutation(api.archive.set, {
            token,
            record: { kind: "quote", id: p.quoteId },
            archived: true,
            reason: { kind: "mistake" },
          }),
      ],
      [
        "invoice edit",
        (t, token, p) =>
          t.mutation(api.invoices.update, {
            token,
            id: p.invoiceId,
            customerPo: "PO-1",
          }),
      ],
      [
        "invoice status change",
        (t, token, p) =>
          t.mutation(api.invoices.setStatus, {
            token,
            id: p.invoiceId,
            status: "sent",
          }),
      ],
      [
        "invoice archive",
        (t, token, p) =>
          t.mutation(api.archive.set, {
            token,
            record: { kind: "invoice", id: p.invoiceId },
            archived: true,
            reason: { kind: "mistake" },
          }),
      ],
    ];
    test.each(writes)("refuses a %s", async (_name, write) => {
      const t = setup();
      const s = await shop(t);
      for (const p of ["financials.write", "financials.read"] as const) {
        await override(t, s.manager.id, p, "grant", s.owner.id);
      }
      const papersOn = async (jobId: Id<"jobs">): Promise<Papers> => ({
        quoteId: await t.mutation(api.shopQuotes.create, {
          token: s.owner.token,
          jobId,
        }),
        invoiceId: await t.mutation(api.invoices.create, {
          token: s.owner.token,
          for: { jobId },
        }),
      });
      await refused(write(t, s.manager.token, await papersOn(s.elsewhere)));
      // The same write on a job they manage goes through.
      await write(t, s.manager.token, await papersOn(s.managed));
    });
  });

  describe("quoting a website request", () => {
    /** The shop, with a manager who may answer requests, and a call that has
     * them quote a new request that names `jobId`. */
    async function inbox(t: T) {
      const s = await shop(t);
      for (const p of ["financials.write", "quotes.inbox"] as const) {
        await override(t, s.manager.id, p, "grant", s.owner.id);
      }
      const quoteRequestOn = async (jobId?: Id<"jobs">) => {
        const id = await t.run((ctx) =>
          ctx.db.insert("quoteRequests", {
            requestId: "TSWS-TEST",
            name: "Wade Ferris",
            phone: "8175550142",
            job: { type: "Repair", desc: "Cracked bracket" },
            slot: "Morning",
            status: "new",
            customerId: s.biz.customerId,
            jobId,
            createdAt: Date.now(),
          }),
        );
        const quoteId = await t.mutation(api.adminQuotes.createQuote, {
          token: s.manager.token,
          id,
        });
        return (await t.run((ctx) => ctx.db.get(quoteId)))?.jobId;
      };
      return { ...s, quoteRequestOn };
    }

    test("needs the job it already has in scope", async () => {
      const t = setup();
      const s = await inbox(t);
      await refused(s.quoteRequestOn(s.elsewhere));
      expect(await s.quoteRequestOn(s.managed)).toBe(s.managed);
      // With no job, or one that is gone, it opens a lead job of its own.
      expect(await s.quoteRequestOn()).toBeDefined();
      await t.run((ctx) => ctx.db.delete(s.elsewhere));
      expect(await s.quoteRequestOn(s.elsewhere)).not.toBe(s.elsewhere);
    });

    test("needs that job in scope when it is archived", async () => {
      const t = setup();
      const s = await inbox(t);
      for (const id of [s.elsewhere, s.managed]) {
        // As jobs were archived before their requests went too.
        await t.run((ctx) => ctx.db.patch(id, { archivedAt: 1 }));
      }
      await refused(s.quoteRequestOn(s.elsewhere));
      expect(await s.quoteRequestOn(s.managed)).not.toBe(s.managed);
    });

    test("needs that job in scope when it is another customer's", async () => {
      const t = setup();
      const s = await inbox(t);
      const { customerId } = await company(t, "Orchard Gate Co");
      for (const id of [s.elsewhere, s.managed]) {
        await t.run((ctx) => ctx.db.patch(id, { customerId }));
      }
      await refused(s.quoteRequestOn(s.elsewhere));
      expect(await s.quoteRequestOn(s.managed)).not.toBe(s.managed);
    });
  });

  test("a packing slip from an invoice needs the invoice to be readable", async () => {
    const t = setup();
    const s = await shop(t);
    const hr = await person(t, "hr");
    await override(t, hr.id, "jobs.write", "grant", s.owner.id);
    const invoiceId = await t.mutation(api.invoices.create, {
      token: s.owner.token,
      for: { jobId: s.managed },
    });
    const copy = () =>
      t.mutation(api.packingSlips.createFromInvoice, {
        token: hr.token,
        invoiceId,
      });
    await refused(copy());
    await override(t, hr.id, "financials.read", "grant", s.owner.id);
    const slipId = await copy();
    expect((await t.run((ctx) => ctx.db.get(slipId)))?.invoiceId).toBe(
      invoiceId,
    );
  });

  test("someone who may not assign learns nothing about an assignment that is gone", async () => {
    const t = setup();
    const s = await shop(t);
    const assignmentId = await t.mutation(api.jobs.assign, {
      token: s.owner.token,
      jobId: s.managed,
      userId: s.outsider.id,
    });
    await t.run((ctx) => ctx.db.delete(assignmentId));
    await refused(
      t.mutation(api.jobs.unassign, {
        token: s.employee.token,
        assignmentId,
      }),
    );
  });

  test("an invoice started on a job needs the job in the caller's scope", async () => {
    const t = setup();
    const s = await shop(t);
    await override(t, s.manager.id, "financials.write", "grant", s.owner.id);
    await refused(
      t.mutation(api.invoices.create, {
        token: s.manager.token,
        for: { jobId: s.elsewhere },
      }),
    );
  });

  test("a job carries a scope of work its crew can read", async () => {
    const t = setup();
    const s = await shop(t);
    await t.mutation(api.jobs.update, {
      token: s.owner.token,
      id: s.crewed,
      scope: "Two stringers, 14 risers, primed.",
    });
    const page = await t.query(api.jobs.get, {
      token: s.employee.token,
      id: s.crewed,
    });
    expect(page?.job.scope).toBe("Two stringers, 14 risers, primed.");
  });

  test("a blank title is refused", async () => {
    const t = setup();
    const s = await shop(t);
    await expect(
      t.mutation(api.jobs.create, {
        token: s.owner.token,
        customerId: s.biz.customerId,
        title: "  ",
      }),
    ).rejects.toThrow("title");
  });

  test("a job starts with its customer's primary contact and logs a change of it", async () => {
    const t = setup();
    const s = await shop(t);
    const second = await t.run((ctx) =>
      ctx.db.insert("contacts", {
        customerId: s.biz.customerId,
        name: "Rosa Ferris",
        active: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    const before = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    expect(before?.contact?.name).toBe("Wade Ferris");

    await t.mutation(api.jobs.update, {
      token: s.owner.token,
      id: s.crewed,
      primaryContactId: second,
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(second, { name: "Rosa Lind" });
      const first = before?.contact?._id;
      if (first) await ctx.db.patch(first, { name: "Wade Lind" });
    });
    const after = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    expect(after?.contact?.name).toBe("Rosa Lind");
    // The history keeps the name they had then.
    expect(after?.contactHistory[0]).toMatchObject({
      from: "Wade Ferris",
      to: "Rosa Ferris",
      changedBy: "owner",
    });
  });

  test("the crew and manager pickers never show a sign-in email", async () => {
    const t = setup();
    const s = await shop(t);
    await t.run(async (ctx) => {
      for (const user of await ctx.db.query("adminUsers").collect()) {
        await ctx.db.patch(user._id, { name: undefined });
      }
    });
    const { token } = s.owner;
    const shown = [
      ...(await t.query(api.jobs.assignable, { token, jobId: s.crewed })),
      ...(await t.query(api.jobs.managerOptions, { token })),
    ].map((row) => row.name);
    expect(shown).toContain("Unnamed owner");
    expect(shown).toContain("Unnamed manager");
    expect(shown.join()).not.toContain("@");
  });

  test("a contact from another customer cannot be pinned to the job", async () => {
    const t = setup();
    const s = await shop(t);
    const other = await company(t, "Keller Ranch");
    await expect(
      t.mutation(api.jobs.update, {
        token: s.owner.token,
        id: s.crewed,
        primaryContactId: other.contactId,
      }),
    ).rejects.toThrow("another customer");
  });
});

describe("links from quotes, invoices and slips", () => {
  test("a website request opens a lead job that its quote, invoice and slip join", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const requestId = await t.run((ctx) =>
      ctx.db.insert("quoteRequests", {
        requestId: "Q-1",
        name: "Tom Keller",
        phone: "8175550110",
        job: {
          type: "Repair",
          desc: "Cracked trailer tongue",
          location: "Tolar",
        },
        slot: "am",
        status: "new",
        createdAt: Date.now(),
      }),
    );
    await t.mutation(api.adminQuotes.createCustomerFromQuote, {
      token: owner.token,
      id: requestId,
    });
    const request = await t.run((ctx) => ctx.db.get(requestId));
    if (!request?.jobId) throw new Error("no job on the request");
    const job = await t.query(api.jobs.get, {
      token: owner.token,
      id: request.jobId,
    });
    expect(job?.job.status).toBe("lead");
    expect(job?.job.siteAddress).toBe("Tolar");
    expect(job?.request?.requestId).toBe("Q-1");

    const quoteId = await t.mutation(api.adminQuotes.createQuote, {
      token: owner.token,
      id: requestId,
    });
    const quoted = await t.query(api.jobs.get, {
      token: owner.token,
      id: request.jobId,
    });
    expect(quoted?.job.status).toBe("quoted");
    expect(quoted?.quotes?.map((q) => q._id)).toEqual([quoteId]);

    const invoiceId = await t.mutation(api.invoices.createFromQuote, {
      token: owner.token,
      quoteId,
    });
    const slipId = await t.mutation(api.packingSlips.createFromInvoice, {
      token: owner.token,
      invoiceId,
    });
    const [invoice, slip] = await t.run(async (ctx) => [
      await ctx.db.get(invoiceId),
      await ctx.db.get(slipId),
    ]);
    expect(invoice?.jobId).toBe(request.jobId);
    expect(slip?.jobId).toBe(request.jobId);
    const after = await t.query(api.jobs.get, {
      token: owner.token,
      id: request.jobId,
    });
    expect(after?.job.status).toBe("won");
  });

  test("saving the same request twice opens one job", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const quoteId = await t.run((ctx) =>
      ctx.db.insert("quoteRequests", {
        requestId: "Q-2",
        name: "Tom Keller",
        phone: "8175550110",
        job: { type: "Repair", desc: "Gate latch" },
        slot: "am",
        status: "new",
        createdAt: Date.now(),
      }),
    );
    for (let i = 0; i < 2; i++) {
      await t.mutation(api.adminQuotes.createCustomerFromQuote, {
        token: owner.token,
        id: quoteId,
      });
    }
    expect(await t.query(api.jobs.list, { token: owner.token })).toHaveLength(
      1,
    );
  });

  test("an invoice or slip started from a job page carries the job", async () => {
    const t = setup();
    const s = await shop(t);
    const invoiceId = await t.mutation(api.invoices.create, {
      token: s.owner.token,
      for: { jobId: s.crewed },
    });
    const slipId = await t.mutation(api.packingSlips.create, {
      token: s.owner.token,
      for: { jobId: s.crewed },
    });
    const page = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    expect(page?.invoices?.map((i) => i._id)).toEqual([invoiceId]);
    expect(page?.packingSlips.map((p) => p._id)).toEqual([slipId]);
  });
});

describe("a person's current jobs (for the time clock)", () => {
  test("with no userId, the caller's own current jobs only", async () => {
    const t = setup();
    const s = await shop(t);
    const rows = await t.query(api.jobs.assignedTo, {
      token: s.employee.token,
    });
    expect(titles(rows)).toEqual(["Stair stringers"]);
    expect(rows[0]).toMatchObject({
      _id: s.crewed,
      status: "lead",
      customerName: "Ferris Fabrication LLC",
    });
  });

  test("a job someone was taken off drops out", async () => {
    const t = setup();
    const s = await shop(t);
    const page = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    const assignmentId = page?.crew[0]?._id;
    if (!assignmentId) throw new Error("no crew");
    await t.mutation(api.jobs.unassign, { token: s.owner.token, assignmentId });
    expect(
      await t.query(api.jobs.assignedTo, { token: s.employee.token }),
    ).toEqual([]);
  });

  test("a manager can read a report's jobs, not someone outside the team", async () => {
    const t = setup();
    const s = await shop(t);
    const report = await t.query(api.jobs.assignedTo, {
      token: s.manager.token,
      userId: s.employee.id,
    });
    expect(titles(report)).toEqual(["Stair stringers"]);
    const outside = await t.query(api.jobs.assignedTo, {
      token: s.manager.token,
      userId: s.outsider.id,
    });
    expect(outside).toEqual([]);
  });

  test("an employee asking about someone else sees only jobs they share", async () => {
    const t = setup();
    const s = await shop(t);
    expect(
      await t.query(api.jobs.assignedTo, {
        token: s.employee.token,
        userId: s.outsider.id,
      }),
    ).toEqual([]);
  });

  test("the owner sees anyone's current jobs", async () => {
    const t = setup();
    const s = await shop(t);
    const rows = await t.query(api.jobs.assignedTo, {
      token: s.owner.token,
      userId: s.outsider.id,
    });
    expect(titles(rows)).toEqual(["Gate hinges"]);
  });

  test("a caller with no job access is refused", async () => {
    const t = setup();
    const s = await shop(t);
    await override(t, s.employee.id, "jobs.read.assigned", "deny", s.owner.id);
    await refused(t.query(api.jobs.assignedTo, { token: s.employee.token }));
  });
});

describe("job dates are held to the shared rules", () => {
  const starts = Date.UTC(2027, 2, 14, 18);
  const day = 24 * 60 * 60 * 1000;

  test("a job cannot be due before it starts", async () => {
    const t = setup();
    const s = await shop(t);
    const base = { token: s.owner.token, customerId: s.biz.customerId };
    await refused(
      t.mutation(api.jobs.create, {
        ...base,
        title: "Stair rail",
        startsAt: starts,
        dueAt: starts - day,
      }),
      "The due date cannot be before the start date.",
    );
    const jobId = await t.mutation(api.jobs.create, {
      ...base,
      title: "Stair rail",
      startsAt: starts,
      dueAt: starts,
    });
    await refused(
      t.mutation(api.jobs.update, {
        token: s.owner.token,
        id: jobId,
        dueAt: starts - day,
      }),
      "The due date cannot be before the start date.",
    );
    // Moving the start past the due date is the same mistake from the other end.
    await refused(
      t.mutation(api.jobs.update, {
        token: s.owner.token,
        id: jobId,
        startsAt: starts + day,
      }),
      "The due date cannot be before the start date.",
    );
  });

  test("a job date in a year nobody could mean is refused", async () => {
    const t = setup();
    const s = await shop(t);
    const yearFive = new Date(starts).setUTCFullYear(5);
    await refused(
      t.mutation(api.jobs.create, {
        token: s.owner.token,
        customerId: s.biz.customerId,
        title: "Stair rail",
        dueAt: yearFive,
      }),
      "Due date needs a year from 2000 to 2100.",
    );
    await refused(
      t.mutation(api.jobs.create, {
        token: s.owner.token,
        customerId: s.biz.customerId,
        title: "Stair rail",
        startsAt: 1e300,
      }),
      "Start date is not a date.",
    );

    // A job saved before the rules keeps its dates and can still be edited,
    // and a date can still be cleared.
    const jobId = await t.mutation(api.jobs.create, {
      token: s.owner.token,
      customerId: s.biz.customerId,
      title: "Stair rail",
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(jobId, { startsAt: starts, dueAt: starts - day });
    });
    await t.mutation(api.jobs.update, {
      token: s.owner.token,
      id: jobId,
      title: "Stair rail, primed",
      startsAt: starts,
      dueAt: starts - day,
    });
    await t.mutation(api.jobs.update, {
      token: s.owner.token,
      id: jobId,
      dueAt: null,
    });
    const row = await t.run(async (ctx) => ctx.db.get(jobId));
    expect(row?.title).toBe("Stair rail, primed");
    expect(row?.dueAt).toBeUndefined();
  });
});

test("a quote and an invoice say who may change them, as the server decides it", async () => {
  const t = setup();
  const s = await shop(t);
  await override(t, s.manager.id, "financials.read", "grant", s.owner.id);
  await override(t, s.manager.id, "financials.write", "grant", s.owner.id);
  const reader = await person(t, "hr");
  await override(t, reader.id, "financials.read", "grant", s.owner.id);

  /** Who may, by who and whose job: what the page is told, and whether a save
   * goes through. */
  const may = async (jobId: Id<"jobs">) => {
    const by = { token: s.owner.token };
    const quoteId = await t.mutation(api.shopQuotes.create, { ...by, jobId });
    const invoiceId = await t.mutation(api.invoices.create, {
      ...by,
      for: { customerId: s.biz.customerId },
    });
    await t.run(async (ctx) => ctx.db.patch(invoiceId, { jobId }));
    const answers = [];
    for (const { token } of [s.owner, s.manager, reader]) {
      for (const [api_, id] of [
        [api.shopQuotes, quoteId],
        [api.invoices, invoiceId],
      ] as const) {
        const args = { token, id } as never;
        const page = await t.query(api_.get, args);
        const saved = await t.mutation(api_.update, args).then(
          () => true,
          () => false,
        );
        expect(page?.canEdit).toBe(saved);
        answers.push(saved);
      }
    }
    return answers;
  };
  expect(await may(s.managed)).toEqual([true, true, true, true, false, false]);
  // The manager can open these, and used to be refused only at Save.
  expect(await may(s.elsewhere)).toEqual([
    true,
    true,
    false,
    false,
    false,
    false,
  ]);
});

import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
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

/** A customer with its business and one contact. */
async function business(t: T, name = "Bishop Fabrication LLC") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const customerId = await ctx.db.insert("customers", {
      name: "Dale Bishop",
      company: name,
      phone: "8175550142",
      createdAt: now,
      updatedAt: now,
    });
    const businessId = await ctx.db.insert("businesses", {
      name,
      status: "active",
      customerId,
      createdAt: now,
      updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      businessId,
      name: "Dale Bishop",
      phone: "8175550142",
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(businessId, { primaryContactId: contactId });
    return { customerId, businessId, contactId };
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
  const biz = await business(t);
  const create = (title: string, managerId?: Id<"adminUsers">) =>
    t.mutation(api.jobs.create, {
      token: owner.token,
      businessId: biz.businessId,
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
      shipToName: "Bishop Fabrication LLC",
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
    await refused(
      t.query(api.jobs.get, { token: s.employee.token, id: s.managed }),
    );
    await refused(
      t.query(api.jobs.get, { token: s.employee.token, id: s.elsewhere }),
    );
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
    await refused(
      t.query(api.jobs.get, { token: s.employee.token, id: s.crewed }),
    );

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

  test("an employee's job page has the site contact and slips but no dollars", async () => {
    const t = setup();
    const s = await shop(t);
    await billJob(t, s.crewed, s.biz.customerId);
    const page = await t.query(api.jobs.get, {
      token: s.employee.token,
      id: s.crewed,
    });
    expect(page?.contact?.name).toBe("Dale Bishop");
    expect(page?.contact?.phone).toBe("8175550142");
    expect(page?.packingSlips.map((p) => p.number)).toEqual(["PS-010126"]);
    expect(page?.invoices).toBeNull();
    expect(page?.can).toEqual({
      edit: false,
      assign: false,
      money: false,
      bill: false,
      openQuote: false,
      openSlips: false,
      openBusiness: false,
    });
    expect(JSON.stringify(page)).not.toContain("15000");
  });

  test("a manager sees jobs they manage and jobs their reports are on", async () => {
    const t = setup();
    const s = await shop(t);
    const rows = await t.query(api.jobs.list, { token: s.manager.token });
    expect(titles(rows)).toEqual(["Stair stringers", "Trailer hitch rebuild"]);
    await refused(
      t.query(api.jobs.get, { token: s.manager.token, id: s.elsewhere }),
    );
    const page = await t.query(api.jobs.get, {
      token: s.manager.token,
      id: s.managed,
    });
    expect(page?.can.money).toBe(false);
    expect(page?.can.openBusiness).toBe(true);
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
      openQuote: true,
      openSlips: true,
      openBusiness: true,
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
    await refused(t.query(api.jobs.get, { token: hr.token, id: s.crewed }));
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
  test("jobs are numbered J-0001 upward", async () => {
    const t = setup();
    const s = await shop(t);
    const rows = await t.query(api.jobs.list, { token: s.owner.token });
    expect(rows.map((r) => r.number).sort()).toEqual([
      "J-0001",
      "J-0002",
      "J-0003",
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
          businessId: s.biz.businessId,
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
        customerId: s.biz.customerId,
        jobId: s.elsewhere,
      }),
    );
  });

  test("a manager granted jobs.write changes only the slips of jobs in their scope", async () => {
    const t = setup();
    const s = await shop(t);
    await override(t, s.manager.id, "jobs.write", "grant", s.owner.id);
    const slipOn = (jobId: Id<"jobs">) =>
      t.mutation(api.packingSlips.create, {
        token: s.owner.token,
        customerId: s.biz.customerId,
        jobId,
      });
    const mine = await slipOn(s.managed);
    const theirs = await slipOn(s.elsewhere);

    await t.mutation(api.packingSlips.update, {
      token: s.manager.token,
      id: mine,
      tracking: "1Z999",
    });
    await refused(
      t.mutation(api.packingSlips.update, {
        token: s.manager.token,
        id: theirs,
        tracking: "1Z000",
      }),
    );
    await refused(
      t.mutation(api.packingSlips.remove, {
        token: s.manager.token,
        id: theirs,
      }),
    );
    const kept = await t.query(api.packingSlips.get, {
      token: s.owner.token,
      id: theirs,
    });
    expect(kept?.tracking).toBeUndefined();

    await t.mutation(api.packingSlips.remove, {
      token: s.manager.token,
      id: mine,
    });
    expect(
      await t.query(api.packingSlips.get, { token: s.owner.token, id: mine }),
    ).toBeNull();
  });

  test("a slip copied from an invoice needs the invoice's job in the caller's scope", async () => {
    const t = setup();
    const s = await shop(t);
    await override(t, s.manager.id, "jobs.write", "grant", s.owner.id);
    const invoiceId = await billJob(t, s.elsewhere, s.biz.customerId);
    await refused(
      t.mutation(api.packingSlips.createFromInvoice, {
        token: s.manager.token,
        invoiceId,
      }),
    );
    const ownInvoice = await billJob(t, s.managed, s.biz.customerId);
    const copied = await t.mutation(api.packingSlips.createFromInvoice, {
      token: s.manager.token,
      invoiceId: ownInvoice,
    });
    const slip = await t.query(api.packingSlips.get, {
      token: s.owner.token,
      id: copied,
    });
    expect(slip?.jobId).toBe(s.managed);
  });

  test("billing a slip needs the slip's job in the caller's scope", async () => {
    const t = setup();
    const s = await shop(t);
    await override(t, s.manager.id, "financials.write", "grant", s.owner.id);
    const slipOn = (jobId: Id<"jobs">) =>
      t.mutation(api.packingSlips.create, {
        token: s.owner.token,
        customerId: s.biz.customerId,
        jobId,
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
        customerId: s.biz.customerId,
        jobId: s.elsewhere,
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
        businessId: s.biz.businessId,
        title: "  ",
      }),
    ).rejects.toThrow("title");
  });

  test("a job starts with its business's primary contact and logs a change of it", async () => {
    const t = setup();
    const s = await shop(t);
    const second = await t.run((ctx) =>
      ctx.db.insert("contacts", {
        businessId: s.biz.businessId,
        name: "Rosa Bishop",
        active: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    const before = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    expect(before?.contact?.name).toBe("Dale Bishop");

    await t.mutation(api.jobs.update, {
      token: s.owner.token,
      id: s.crewed,
      primaryContactId: second,
    });
    const after = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    expect(after?.contact?.name).toBe("Rosa Bishop");
    expect(after?.contactHistory[0]).toMatchObject({
      from: "Dale Bishop",
      to: "Rosa Bishop",
      changedBy: "owner",
    });
  });

  test("a contact from another business cannot be pinned to the job", async () => {
    const t = setup();
    const s = await shop(t);
    const other = await business(t, "Keller Ranch");
    await expect(
      t.mutation(api.jobs.update, {
        token: s.owner.token,
        id: s.crewed,
        primaryContactId: other.contactId,
      }),
    ).rejects.toThrow("another business");
  });
});

describe("links from quotes, invoices and slips", () => {
  test("a quote saved as a customer opens a lead job that its invoice and slip join", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const quoteId = await t.run((ctx) =>
      ctx.db.insert("quotes", {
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
      id: quoteId,
    });
    const quote = await t.run((ctx) => ctx.db.get(quoteId));
    if (!quote?.jobId) throw new Error("no job on the quote");
    const job = await t.query(api.jobs.get, {
      token: owner.token,
      id: quote.jobId,
    });
    expect(job?.job.status).toBe("lead");
    expect(job?.job.siteAddress).toBe("Tolar");
    expect(job?.quote?.requestId).toBe("Q-1");

    const invoiceId = await t.mutation(api.adminQuotes.createInvoiceFromQuote, {
      token: owner.token,
      id: quoteId,
    });
    const slipId = await t.mutation(api.packingSlips.createFromInvoice, {
      token: owner.token,
      invoiceId,
    });
    const [invoice, slip] = await t.run(async (ctx) => [
      await ctx.db.get(invoiceId),
      await ctx.db.get(slipId),
    ]);
    expect(invoice?.jobId).toBe(quote.jobId);
    expect(slip?.jobId).toBe(quote.jobId);
    const after = await t.query(api.jobs.get, {
      token: owner.token,
      id: quote.jobId,
    });
    expect(after?.job.status).toBe("quoted");
  });

  test("saving the same quote twice opens one job", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const quoteId = await t.run((ctx) =>
      ctx.db.insert("quotes", {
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
      customerId: s.biz.customerId,
      jobId: s.crewed,
    });
    const slipId = await t.mutation(api.packingSlips.create, {
      token: s.owner.token,
      customerId: s.biz.customerId,
      jobId: s.crewed,
    });
    const page = await t.query(api.jobs.get, {
      token: s.owner.token,
      id: s.crewed,
    });
    expect(page?.invoices?.map((i) => i._id)).toEqual([invoiceId]);
    expect(page?.packingSlips.map((p) => p._id)).toEqual([slipId]);
  });

  test("an invoice cannot join a job for another business", async () => {
    const t = setup();
    const s = await shop(t);
    const other = await business(t, "Keller Ranch");
    await expect(
      t.mutation(api.invoices.create, {
        token: s.owner.token,
        customerId: other.customerId,
        jobId: s.crewed,
      }),
    ).rejects.toThrow("another business");
  });
});

/* ------------------------------------------------------------ backfill --- */

/** Rows the way production holds them before jobs: chains and orphans, all
 * with no jobId and no business behind their customer. */
async function legacyChains(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const customerId = await ctx.db.insert("customers", {
      name: "Dale Bishop",
      company: "Bishop Fabrication LLC",
      createdAt: now,
      updatedAt: now,
    });
    const invoice = (
      number: string,
      status: "draft" | "sent" | "paid" | "void",
      quoteId?: Id<"quotes">,
    ) =>
      ctx.db.insert("invoices", {
        number,
        status,
        customerId,
        quoteId,
        jobPo: `PO ${number}`,
        issuedAt: now,
        lineItems: [],
        discountCents: 0,
        taxRateBasisPoints: 0,
        paymentsCents: 0,
        createdAt: now,
        updatedAt: now,
      });
    const slip = (number: string, invoiceId?: Id<"invoices">) =>
      ctx.db.insert("packingSlips", {
        number,
        customerId,
        invoiceId,
        shipToName: "Bishop Fabrication LLC",
        jobProject: `Project ${number}`,
        shippedAt: now,
        lineItems: [],
        createdAt: now,
        updatedAt: now,
      });
    const quote = (requestId: string, saved: boolean) =>
      ctx.db.insert("quotes", {
        requestId,
        name: "Dale Bishop",
        phone: "8175550142",
        job: { type: "Fabrication", desc: `Work for ${requestId}` },
        slot: "am",
        status: "quoted",
        customerId: saved ? customerId : undefined,
        createdAt: now,
      });

    // Chain: a quote, its two invoices, and a slip on one of them.
    const chainQuote = await quote("Q-CHAIN", true);
    const chainInvoiceA = await invoice("TSWS-A", "paid", chainQuote);
    const chainInvoiceB = await invoice("TSWS-B", "sent", chainQuote);
    const chainSlip = await slip("PS-A", chainInvoiceA);
    // A quote saved as a customer with nothing raised yet.
    const loneQuote = await quote("Q-LONE", true);
    // A request never saved as a customer stays in the inbox, with no job.
    const inboxQuote = await quote("Q-INBOX", false);
    // An invoice with no quote, and its slip.
    const pairInvoice = await invoice("TSWS-C", "draft");
    const pairSlip = await slip("PS-C", pairInvoice);
    // A slip on its own.
    const loneSlip = await slip("PS-LONE");
    // Paid in full, and called off.
    await invoice("TSWS-PAID", "paid");
    await invoice("TSWS-VOID", "void");
    return {
      customerId,
      chainQuote,
      chainInvoiceA,
      chainInvoiceB,
      chainSlip,
      loneQuote,
      inboxQuote,
      pairInvoice,
      pairSlip,
      loneSlip,
    };
  });
}

async function backfill(t: T, order = ["packingSlips", "invoices", "quotes"]) {
  let created = 0;
  for (const table of order as ("quotes" | "invoices" | "packingSlips")[]) {
    let cursor: string | null = null;
    for (;;) {
      const page: { created: number; isDone: boolean; continueCursor: string } =
        await t.mutation(internal.jobs.backfillFromRecords, {
          table,
          paginationOpts: { numItems: 2, cursor },
        });
      created += page.created;
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
  }
  return created;
}

describe("jobs backfill", () => {
  test("one job per chain, one per orphan, none for an unsaved request", async () => {
    const t = setup();
    const rows = await legacyChains(t);
    // Slips first, the worst order: the chain must still end up as one job.
    expect(await backfill(t)).toBe(6);

    const jobOf = await t.run(async (ctx) => {
      const get = async (
        id: Id<"quotes"> | Id<"invoices"> | Id<"packingSlips">,
      ) => ((await ctx.db.get(id)) as { jobId?: Id<"jobs"> } | null)?.jobId;
      return {
        chain: [
          await get(rows.chainQuote),
          await get(rows.chainInvoiceA),
          await get(rows.chainInvoiceB),
          await get(rows.chainSlip),
        ],
        lone: await get(rows.loneQuote),
        inbox: await get(rows.inboxQuote),
        pair: [await get(rows.pairInvoice), await get(rows.pairSlip)],
        loneSlip: await get(rows.loneSlip),
      };
    });
    expect(new Set(jobOf.chain).size).toBe(1);
    expect(jobOf.chain[0]).toBeDefined();
    expect(new Set(jobOf.pair).size).toBe(1);
    expect(jobOf.inbox).toBeUndefined();
    const distinct = new Set([
      jobOf.chain[0],
      jobOf.lone,
      jobOf.pair[0],
      jobOf.loneSlip,
    ]);
    expect(distinct.size).toBe(4);
  });

  test("re-running it makes nothing twice", async () => {
    const t = setup();
    await legacyChains(t);
    await backfill(t, ["quotes", "invoices", "packingSlips"]);
    expect(await backfill(t)).toBe(0);
    const jobs = await t.run((ctx) => ctx.db.query("jobs").collect());
    expect(jobs).toHaveLength(6);
  });

  test("each job gets a business, a title and a status read off its records", async () => {
    const t = setup();
    const rows = await legacyChains(t);
    await backfill(t, ["quotes", "invoices", "packingSlips"]);
    const jobs = await t.run(async (ctx) => {
      const all = await ctx.db.query("jobs").collect();
      const business = await ctx.db
        .query("businesses")
        .withIndex("by_customer", (q) => q.eq("customerId", rows.customerId))
        .unique();
      return { all, businessId: business?._id };
    });
    expect(jobs.businessId).toBeDefined();
    for (const job of jobs.all) expect(job.businessId).toBe(jobs.businessId);
    const byTitle = Object.fromEntries(jobs.all.map((j) => [j.title, j]));
    expect(byTitle["Work for Q-CHAIN"]?.status).toBe("invoiced");
    expect(byTitle["Work for Q-LONE"]?.status).toBe("quoted");
    expect(byTitle["Project PS-C"]?.status).toBe("won");
    expect(byTitle["Project PS-LONE"]?.status).toBe("complete");
    expect(byTitle["PO TSWS-PAID"]?.status).toBe("closed");
    expect(byTitle["PO TSWS-VOID"]?.status).toBe("lost");
  });

  test("bill-tos are untouched", async () => {
    const t = setup();
    const rows = await legacyChains(t);
    await backfill(t);
    const invoice = await t.run((ctx) => ctx.db.get(rows.chainInvoiceA));
    expect(invoice?.customerId).toBe(rows.customerId);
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
      businessName: "Bishop Fabrication LLC",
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

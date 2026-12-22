import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { planCustomer } from "./lib/legacyCustomers";
import { person, setup, type T } from "./testing.setup";

const AT = Date.UTC(2026, 10, 16, 18);
const STAMP = { createdAt: AT, updatedAt: AT };

type OldInvoice = Partial<Doc<"invoices">> & { customerId: Id<"customers"> };
const invoiceRow = (number: string, fields: OldInvoice) => ({
  number,
  status: "sent" as const,
  issuedAt: AT,
  lineItems: [],
  discountCents: 0,
  taxRateBasisPoints: 0,
  paymentsCents: 0,
  ...STAMP,
  ...fields,
});

/** Every table the migration may touch, for a before and after. */
const everything = (t: T) =>
  t.run(async (ctx) => {
    const tables = [
      "customers",
      "businesses",
      "contacts",
      "contactHistory",
      "jobs",
      "quotes",
      "quoteRequests",
      "shopQuotes",
      "invoices",
      "packingSlips",
    ] as const;
    const all: Record<string, unknown[]> = {};
    for (const table of tables)
      all[table] = await ctx.db.query(table).collect();
    return JSON.parse(JSON.stringify(all));
  });

const migrate = (t: T, dryRun = false) =>
  t.action(internal.migrations.run, { dryRun });

const company = (t: T, name = "Bishop Fabrication LLC") =>
  t.run((ctx) =>
    ctx.db.insert("customers", {
      name: "Dale Bishop",
      company: name,
      phone: "8175550142",
      ...STAMP,
    }),
  );

const request = (requestId: string, extra = {}) => ({
  requestId,
  name: "Tom Keller",
  phone: "8175550110",
  job: { type: "Repair", desc: "Gate latch" },
  slot: "am",
  status: "new",
  createdAt: AT,
  ...extra,
});

describe("sorting an old customer row into its new boxes", () => {
  const cases = [
    {
      what: "a company and the person there, with a job title",
      old: {
        name: "Wendy Hale",
        company: "Hale Concrete LLC",
        contact: "Controller",
        phone: "4695550186",
      },
      expected: {
        kind: "company",
        name: "Hale Concrete LLC",
        person: {
          name: "Wendy Hale",
          title: "Controller",
          phone: "4695550186",
        },
      },
    },
    {
      what: "the company typed twice, with the person in the contact box",
      old: {
        name: "ABC",
        company: "ABC Service Co",
        contact: "Kit Lane",
        email: "kit@example.com",
      },
      expected: {
        kind: "company",
        name: "ABC Service Co",
        person: { name: "Kit Lane", email: "kit@example.com" },
        notes: "Also known as: ABC",
      },
    },
    {
      what: "a phone number in the contact box",
      old: {
        name: "Pat Doyle",
        company: "Sheet Co",
        contact: "(817) 555-0133",
      },
      expected: {
        kind: "company",
        name: "Sheet Co",
        person: { name: "Pat Doyle", phone: "(817) 555-0133" },
      },
    },
    {
      what: "a label for the phone, which is nobody's name",
      old: {
        name: "Chris Vance",
        company: "Cold Air Co",
        contact: "Cell",
        phone: "8175550134",
        notes: "Gate code 4",
      },
      expected: {
        kind: "company",
        name: "Cold Air Co",
        person: { name: "Chris Vance", phone: "8175550134" },
        notes: "Gate code 4\nPhone type: Cell",
      },
    },
    {
      what: "a company with nobody named",
      old: { name: "Propane LLC", company: "Propane LLC", phone: "8175550135" },
      expected: {
        kind: "company",
        name: "Propane LLC",
        person: null,
        phone: "8175550135",
      },
    },
    {
      what: "a person with no company",
      old: { name: "Boyd ", contact: "Ann Boyd", phone: "8175550136" },
      expected: {
        kind: "individual",
        name: "Boyd",
        person: null,
        phone: "8175550136",
        notes: "Contact: Ann Boyd",
      },
    },
  ];
  test.each(cases)("$what", ({ old, expected }) => {
    expect(planCustomer(old)).toEqual(expected);
  });
});

describe("the move to jobs and quotes", () => {
  test("a dry run reports the changes and makes none", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run((ctx) =>
      ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-111626", { customerId, jobPo: "Fire box" }),
      ),
    );
    const before = await everything(t);
    const dry = await migrate(t, true);
    expect(await everything(t)).toEqual(before);
    expect(dry.counts).toEqual({
      "customer merged": 1,
      "job made from an invoice": 1,
    });
    // And the real run does exactly what the dry one said.
    expect(await migrate(t)).toEqual(dry);
  });

  test("a customer and its business become one record, contacts and history with it", async () => {
    const t = setup();
    const customerId = await company(t);
    const contactId = await t.run(async (ctx) => {
      const businessId = await ctx.db.insert("businesses", {
        name: "Bishop Fabrication LLC",
        status: "archived",
        customerId,
        ...STAMP,
      });
      const id = await ctx.db.insert("contacts", {
        businessId,
        name: "Dale Bishop",
        phone: "8175550142",
        active: true,
        ...STAMP,
      });
      await ctx.db.patch(businessId, { primaryContactId: id });
      await ctx.db.insert("contactHistory", {
        subjectType: "business",
        businessId,
        toContactId: id,
        changedAt: AT,
      });
      return id;
    });
    await migrate(t);
    const after = await everything(t);
    expect(after.businesses).toEqual([]);
    expect(after.customers).toHaveLength(1);
    expect(after.customers[0]).toMatchObject({
      _id: customerId,
      kind: "company",
      name: "Bishop Fabrication LLC",
      status: "archived",
      primaryContactId: contactId,
    });
    // The phone is the contact's now, not in two places.
    expect(after.customers[0]).not.toHaveProperty("phone");
    expect(after.customers[0]).not.toHaveProperty("company");
    expect(after.contacts).toHaveLength(1);
    expect(after.contacts[0]).toMatchObject({ customerId });
    expect(after.contacts[0]).not.toHaveProperty("businessId");
    expect(after.contactHistory[0]).toMatchObject({
      subjectType: "customer",
      customerId,
    });
  });

  test("what was in the Job / PO box goes where it belongs", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      for (const [number, jobPo, status] of [
        ["TSWS-A", "4701230782", "sent"],
        ["TSWS-B", "Fire box", "paid"],
        ["TSWS-C", "Q-2026-101", "sent"],
        ["TSWS-D", "  ", "sent"],
        ["TSWS-E", "Repair pipe", "draft"],
      ] as const) {
        await ctx.db.insert(
          "invoices",
          invoiceRow(number, { customerId, jobPo, status }),
        );
      }
    });
    const report = await migrate(t);
    const { invoices, jobs } = await everything(t);
    const byNumber = Object.fromEntries(
      invoices.map((i: Doc<"invoices">) => [i.number, i]),
    );
    for (const invoice of invoices) expect(invoice).not.toHaveProperty("jobPo");
    expect(byNumber["TSWS-A"].customerPo).toBe("4701230782");
    expect(byNumber["TSWS-A"].jobId).toBeUndefined();
    for (const blank of ["TSWS-C", "TSWS-D"]) {
      expect(byNumber[blank].customerPo).toBeUndefined();
      expect(byNumber[blank].jobId).toBeUndefined();
    }
    expect(jobs.map((j: Doc<"jobs">) => [j.number, j.title, j.status])).toEqual(
      [
        ["TSWS-J-111626", "Fire box", "closed"],
        ["TSWS-J-111626-2", "Repair pipe", "won"],
      ],
    );
    expect(byNumber["TSWS-B"].jobId).toBe(jobs[0]._id);
    // A draft with a job name may be a quote. A person decides.
    expect(byNumber["TSWS-E"].status).toBe("draft");
    expect(report.look).toEqual([
      'TSWS-E "Repair pipe" is a draft. Is it a quote?',
    ]);
  });

  test("website requests keep their links, and a draft made from one becomes a quote", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      const jobId = await ctx.db.insert("jobs", {
        number: "J-0001",
        seq: 1,
        customerId,
        title: "Gate latch",
        status: "quoted",
        ...STAMP,
      });
      const asked = await ctx.db.insert(
        "quotes",
        request("Q-1", { customerId, jobId, status: "quoted" }),
      );
      await ctx.db.insert("quotes", request("Q-2"));
      for (const [number, status] of [
        ["TSWS-DRAFT", "draft"],
        ["TSWS-SENT", "sent"],
      ] as const) {
        await ctx.db.insert(
          "invoices",
          invoiceRow(number, {
            customerId,
            jobId,
            quoteId: asked,
            status,
            discountCents: 700,
          }),
        );
      }
    });
    await migrate(t);
    const after = await everything(t);
    expect(after.quotes).toEqual([]);
    expect(after.jobs[0].number).toBe("TSWS-J-111626");
    expect(after.jobs[0]).not.toHaveProperty("seq");
    expect(after.quoteRequests).toHaveLength(2);
    expect(after.quoteRequests[0]).toMatchObject({
      requestId: "Q-1",
      customerId,
      jobId: after.jobs[0]._id,
    });
    expect(after.shopQuotes).toHaveLength(1);
    expect(after.shopQuotes[0]).toMatchObject({
      number: "TSWS-Q-111626",
      status: "draft",
      requestId: after.quoteRequests[0]._id,
      jobId: after.jobs[0]._id,
      discountCents: 700,
    });
    expect(after.invoices.map((i: Doc<"invoices">) => i.number)).toEqual([
      "TSWS-SENT",
    ]);
    expect(after.invoices[0]).not.toHaveProperty("quoteId");
  });

  test("a PO on a job moves to its invoices, or its scope when it has none", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      const job = (number: string, seq: number) =>
        ctx.db.insert("jobs", {
          number,
          seq,
          customerId,
          title: number,
          status: "won",
          po: `PO ${seq}`,
          ...STAMP,
        });
      const billed = await job("J-0001", 1);
      await job("J-0002", 2);
      await ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-A", { customerId, jobId: billed }),
      );
      await ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-B", { customerId, jobId: billed, jobPo: "PO 77" }),
      );
    });
    await migrate(t);
    const { jobs, invoices } = await everything(t);
    expect(invoices.map((i: Doc<"invoices">) => i.customerPo)).toEqual([
      "PO 1",
      "PO 77",
    ]);
    expect(jobs.map((j: Doc<"jobs">) => j.scope)).toEqual([
      undefined,
      "Customer PO: PO 2",
    ]);
    for (const job of jobs) expect(job).not.toHaveProperty("po");
  });

  test("a job's PO survives when its only invoice holds a request number", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      for (const [seq, jobPo] of [
        [1, "Q-2026-104"],
        [2, "PO 88"],
      ] as const) {
        const jobId = await ctx.db.insert("jobs", {
          number: `J-000${seq}`,
          seq,
          customerId,
          title: "Hopper",
          status: "won",
          po: `PO ${seq}`,
          ...STAMP,
        });
        await ctx.db.insert(
          "invoices",
          invoiceRow(`TSWS-${seq}`, { customerId, jobId, jobPo }),
        );
      }
    });
    await migrate(t);
    const { jobs, invoices } = await everything(t);
    expect(invoices.map((i: Doc<"invoices">) => i.customerPo)).toEqual([
      "PO 1",
      "PO 88",
    ]);
    // The second invoice had its own PO, so the job's goes on the job.
    expect(jobs.map((j: Doc<"jobs">) => j.scope)).toEqual([
      undefined,
      "Customer PO: PO 2",
    ]);
  });

  test("a person whose only contact is themself stays a person", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      for (const contactName of ["Tom Keller", "Rosa Diaz"]) {
        const customerId = await ctx.db.insert("customers", {
          name: "Tom Keller",
          phone: "8175550110",
          ...STAMP,
        });
        const businessId = await ctx.db.insert("businesses", {
          name: "Tom Keller",
          status: "active",
          customerId,
          ...STAMP,
        });
        const contactId = await ctx.db.insert("contacts", {
          businessId,
          name: contactName,
          phone: "8175550110",
          active: true,
          ...STAMP,
        });
        await ctx.db.patch(businessId, { primaryContactId: contactId });
        await ctx.db.insert("contactHistory", {
          subjectType: "business",
          businessId,
          toContactId: contactId,
          changedAt: AT,
        });
        await ctx.db.insert("jobs", {
          number: `J-${contactName}`,
          seq: 1,
          businessId,
          title: "Gate latch",
          status: "won",
          primaryContactId: contactId,
          ...STAMP,
        });
      }
    });
    await migrate(t);
    const { customers, contacts, contactHistory, jobs } = await everything(t);
    // Someone else added by hand is a real contact, so that one is a company.
    expect(customers.map((c: Doc<"customers">) => c.kind)).toEqual([
      "individual",
      "company",
    ]);
    expect(customers[0].phone).toBe("8175550110");
    expect(customers[0]).not.toHaveProperty("primaryContactId");
    expect(contacts.map((c: Doc<"contacts">) => c.name)).toEqual(["Rosa Diaz"]);
    expect(contactHistory).toHaveLength(1);
    expect(jobs[0].customerId).toBe(customers[0]._id);
    expect(jobs[0]).not.toHaveProperty("primaryContactId");
    expect(jobs[1].primaryContactId).toBe(contacts[0]._id);
  });

  test("a request's draft with no job gets one, and a draft already paid on stays an invoice", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      const quoteId = await ctx.db.insert(
        "quotes",
        request("Q-1", { customerId }),
      );
      await ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-OPEN", { customerId, quoteId, status: "draft" }),
      );
      await ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-PAID-ON", {
          customerId,
          quoteId,
          status: "draft",
          paymentsCents: 5000,
        }),
      );
    });
    await migrate(t);
    const after = await everything(t);
    expect(after.jobs).toHaveLength(1);
    expect(after.jobs[0]).toMatchObject({ customerId, status: "quoted" });
    expect(after.quoteRequests[0].jobId).toBe(after.jobs[0]._id);
    expect(after.shopQuotes).toHaveLength(1);
    expect(after.shopQuotes[0].jobId).toBe(after.jobs[0]._id);
    expect(after.invoices).toHaveLength(1);
    expect(after.invoices[0]).toMatchObject({
      number: "TSWS-PAID-ON",
      status: "draft",
      paymentsCents: 5000,
    });
  });

  test("an old customer edited before the migration is moved first, and keeps its name", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const customerId = await company(t);
    await t.mutation(api.customers.addContact, {
      token,
      customerId,
      name: "Rosa Bishop",
    });
    const page = await t.query(api.customers.get, { token, id: customerId });
    expect(page?.customer).toMatchObject({
      kind: "company",
      name: "Bishop Fabrication LLC",
    });
    expect(page?.contacts.map((c) => c.name).sort()).toEqual([
      "Dale Bishop",
      "Rosa Bishop",
    ]);
    expect((await migrate(t)).counts).toEqual({});
  });

  test("a packing slip keeps its PO", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      for (const [number, poNumber] of [
        ["PS-1", "P21010"],
        ["PS-2", ""],
      ] as const) {
        await ctx.db.insert("packingSlips", {
          number,
          poNumber,
          customerId,
          shipToName: "Bishop Fabrication LLC",
          shippedAt: AT,
          lineItems: [],
          ...STAMP,
        });
      }
    });
    await migrate(t);
    const { packingSlips } = await everything(t);
    expect(packingSlips.map((s: Doc<"packingSlips">) => s.customerPo)).toEqual([
      "P21010",
      undefined,
    ]);
    for (const slip of packingSlips)
      expect(slip).not.toHaveProperty("poNumber");
  });

  /** The old pair of records, with the people someone typed in. */
  const oldCompany = (
    t: T,
    customer: Partial<Doc<"customers">>,
    people: {
      name: string;
      title?: string;
      phone?: string;
      updatedAt?: number;
    }[],
  ) =>
    t.run(async (ctx) => {
      const customerId = await ctx.db.insert("customers", {
        name: "Wendy Hale",
        company: "Hale Concrete LLC",
        phone: "4695550186",
        ...STAMP,
        ...customer,
      });
      const businessId = await ctx.db.insert("businesses", {
        name: "Hale Concrete LLC",
        status: "active",
        customerId,
        ...STAMP,
      });
      const ids: Id<"contacts">[] = [];
      for (const one of people) {
        ids.push(
          await ctx.db.insert("contacts", {
            businessId,
            active: true,
            ...STAMP,
            ...one,
          }),
        );
      }
      await ctx.db.patch(businessId, { primaryContactId: ids[0] });
      return customerId;
    });

  test("a contact only the old code made takes the person's real name", async () => {
    const t = setup();
    await oldCompany(t, { contact: "Controller" }, [{ name: "Controller" }]);
    const report = await migrate(t);
    const { contacts } = await everything(t);
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      name: "Wendy Hale",
      title: "Controller",
      phone: "4695550186",
    });
    expect(report.look).toEqual([]);
  });

  test("a real contact is never renamed, and the old name goes to the notes", async () => {
    const t = setup();
    await oldCompany(t, { contact: "Kit Lane" }, [
      { name: "Kit Lane", phone: "8175550199" },
      { name: "Ana Ortiz", title: "Buyer" },
    ]);
    const report = await migrate(t);
    const { contacts, customers } = await everything(t);
    expect(contacts.map((c: Doc<"contacts">) => c.name)).toEqual([
      "Kit Lane",
      "Ana Ortiz",
    ]);
    expect(customers[0].notes).toBe("Contact: Wendy Hale");
    expect(customers[0].phone).toBe("4695550186");
    expect(report.look).toHaveLength(1);
  });

  test("a name in the contact box is never written down as a job title", async () => {
    const t = setup();
    await oldCompany(t, { contact: "Kit Lane" }, [
      { name: "Wendy Hale" },
      { name: "Kit Lane" },
    ]);
    const report = await migrate(t);
    const { contacts } = await everything(t);
    expect(contacts.map((c: Doc<"contacts">) => [c.name, c.title])).toEqual([
      ["Wendy Hale", undefined],
      ["Kit Lane", undefined],
    ]);
    // Both people are on file, so there is nothing left to ask.
    expect(report.look).toEqual([]);
  });

  test("a person stays a person after somebody corrects their contact", async () => {
    const t = setup();
    await oldCompany(t, { company: undefined }, [
      { name: "Wendy Hale", phone: "8175550199", updatedAt: AT + 1 },
    ]);
    await migrate(t);
    const { contacts, customers } = await everything(t);
    expect(contacts).toEqual([]);
    expect(customers[0]).toMatchObject({
      kind: "individual",
      name: "Wendy Hale",
      phone: "8175550199",
      notes: "Other phone: 4695550186",
    });
  });

  test("a contact somebody renamed keeps the name they typed", async () => {
    const t = setup();
    await oldCompany(t, { contact: "Kit Lane" }, [
      { name: "Kit Lane", updatedAt: AT + 1 },
    ]);
    const report = await migrate(t);
    const { contacts, customers } = await everything(t);
    expect(contacts).toHaveLength(1);
    expect(contacts[0].name).toBe("Kit Lane");
    expect(contacts[0]).not.toHaveProperty("title");
    expect(customers[0].notes).toBe("Contact: Wendy Hale");
    expect(report.look).toHaveLength(1);
  });

  test("a job title in the contact box lands on the person when they have none", async () => {
    const t = setup();
    await oldCompany(t, { contact: "Controller" }, [
      { name: "Wendy Hale" },
      { name: "Ana Ortiz" },
    ]);
    await migrate(t);
    const { contacts, customers } = await everything(t);
    expect(contacts[0].title).toBe("Controller");
    expect(customers[0]).not.toHaveProperty("notes");
  });

  test("a sent invoice shares a job with the request it came from", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      const quoteId = await ctx.db.insert(
        "quotes",
        request("Q-2026-101", { customerId }),
      );
      await ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-SENT", { customerId, quoteId }),
      );
    });
    await migrate(t);
    const { invoices, jobs, quoteRequests } = await everything(t);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ title: "Gate latch", status: "invoiced" });
    expect(invoices[0].jobId).toBe(jobs[0]._id);
    expect(quoteRequests[0].jobId).toBe(jobs[0]._id);
  });

  test("a request matched to another customer does not pull the invoice onto their job", async () => {
    const t = setup();
    const customerId = await company(t);
    const other = await company(t, "Lane Steel LLC");
    const theirs = await t.run(async (ctx) => {
      const jobId = await ctx.db.insert("jobs", {
        number: "J-0001",
        seq: 1,
        customerId: other,
        title: "Gate latch",
        status: "quoted",
        ...STAMP,
      });
      const quoteId = await ctx.db.insert(
        "quotes",
        request("Q-2026-101", { customerId: other, jobId }),
      );
      await ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-SENT", { customerId, quoteId }),
      );
      return jobId;
    });
    const report = await migrate(t);
    const { invoices, jobs, quoteRequests } = await everything(t);
    expect(quoteRequests[0].jobId).toBe(theirs);
    expect(invoices[0].jobId).not.toBe(theirs);
    const job = jobs.find((j: Doc<"jobs">) => j._id === invoices[0].jobId);
    expect(job.customerId).toBe(customerId);
    expect(report.look).toEqual([
      "TSWS-SENT came from Q-2026-101, which is on a different job or customer",
    ]);
  });

  test("a request's draft with a job name joins the request's job, not a second one", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      const jobId = await ctx.db.insert("jobs", {
        number: "J-0001",
        seq: 1,
        customerId,
        title: "Gate latch",
        status: "quoted",
        ...STAMP,
      });
      const quoteId = await ctx.db.insert(
        "quotes",
        request("Q-2026-101", { customerId, jobId }),
      );
      await ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-DRAFT", {
          customerId,
          quoteId,
          status: "draft",
          jobPo: "Back gate",
        }),
      );
    });
    await migrate(t);
    const { jobs, shopQuotes } = await everything(t);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ title: "Gate latch", scope: "Back gate" });
    expect(shopQuotes[0].jobId).toBe(jobs[0]._id);
  });

  test("a PO already saved wins over the old box, and the difference is reported", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run((ctx) =>
      ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-A", { customerId, jobPo: "111", customerPo: "222" }),
      ),
    );
    const report = await migrate(t);
    expect((await everything(t)).invoices[0].customerPo).toBe("222");
    expect(report.look).toEqual([
      'TSWS-A has PO "222". Its old box said "111"',
    ]);
  });

  test("a customer's own PO that starts like a request number is kept", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run((ctx) =>
      ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-A", { customerId, jobPo: "Q-77812-B" }),
      ),
    );
    await migrate(t);
    expect((await everything(t)).invoices[0].customerPo).toBe("Q-77812-B");
  });

  test("a packing slip's box is sorted like an invoice's, and it joins its invoice's job", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      const invoiceId = await ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-A", { customerId, jobPo: "Fire box" }),
      );
      for (const [number, poNumber] of [
        ["PS-1", "Q-2026-101"],
        ["PS-2", "Fire box"],
      ] as const) {
        await ctx.db.insert("packingSlips", {
          number,
          poNumber,
          customerId,
          invoiceId,
          shipToName: "Bishop Fabrication LLC",
          shippedAt: AT,
          lineItems: [],
          ...STAMP,
        });
      }
    });
    await migrate(t);
    const { invoices, packingSlips } = await everything(t);
    expect(invoices[0].jobId).toBeDefined();
    for (const slip of packingSlips) {
      expect(slip).not.toHaveProperty("customerPo");
      expect(slip.jobId).toBe(invoices[0].jobId);
    }
    expect(packingSlips[0]).not.toHaveProperty("jobProject");
    expect(packingSlips[1].jobProject).toBe("Fire box");
  });

  test("running it again changes nothing", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      await ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-A", { customerId, jobPo: "Fire box" }),
      );
      await ctx.db.insert("quotes", request("Q-1"));
    });
    await migrate(t);
    const once = await everything(t);
    expect(await migrate(t)).toEqual({ counts: {}, changes: [], look: [] });
    expect(await everything(t)).toEqual(once);
  });

  test("a row it cannot place stops the whole run with nothing half moved", async () => {
    const t = setup();
    const customerId = await company(t);
    await t.run(async (ctx) => {
      const jobId = await ctx.db.insert("jobs", {
        number: "J-0001",
        seq: 1,
        customerId,
        title: "Hopper",
        status: "won",
        ...STAMP,
      });
      await ctx.db.insert(
        "invoices",
        invoiceRow("TSWS-A", { customerId, jobId, jobPo: "Fire box" }),
      );
    });
    const before = await everything(t);
    await expect(migrate(t)).rejects.toThrow("already on a job");
    await expect(migrate(t, true)).rejects.toThrow("already on a job");
    expect(await everything(t)).toEqual(before);
  });
});

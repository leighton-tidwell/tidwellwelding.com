import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { person, setup, type T } from "./testing.setup";

const CARVELL = {
  kind: "company" as const,
  name: "Carvell Grocers",
  address: "300 Example Avenue, Cleburne TX 76033",
  contact: {
    name: "Dana Whitfield",
    title: "Facilities manager",
    email: "dana@example.com",
    phone: "8175550140",
  },
};

async function carvell(t: T, token: string) {
  const id = await t.mutation(api.customers.create, {
    token,
    customer: CARVELL,
  });
  const page = await t.query(api.customers.get, { token, id });
  const primary = page?.customer.primaryContactId;
  if (!primary) throw new Error("the company was saved with no contact");
  return { id, primary };
}

const addPerson = (
  t: T,
  token: string,
  customerId: Id<"customers">,
  name: string,
) => t.mutation(api.customers.addContact, { token, customerId, name });

describe("saving a customer", () => {
  test("a company keeps its contact's details on the contact, not on itself", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await carvell(t, token);
    const page = await t.query(api.customers.get, { token, id });
    expect(page?.customer).toMatchObject({
      kind: "company",
      name: "Carvell Grocers",
      address: "300 Example Avenue, Cleburne TX 76033",
      status: "active",
    });
    expect(page?.customer.email).toBeUndefined();
    expect(page?.customer.phone).toBeUndefined();
    expect(page?.contacts).toHaveLength(1);
    expect(page?.contacts[0]).toMatchObject(CARVELL.contact);
  });

  test("an individual keeps their own details and takes no contacts", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const id = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd", phone: "8175550111" },
    });
    const page = await t.query(api.customers.get, { token, id });
    expect(page?.customer).toMatchObject({
      kind: "individual",
      name: "Boyd",
      phone: "8175550111",
    });
    expect(page?.contacts).toEqual([]);
    await expect(addPerson(t, token, id, "Somebody else")).rejects.toThrow(
      "Only a company has contacts",
    );
  });

  test("a blank name is refused", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    for (const kind of ["company", "individual"] as const) {
      await expect(
        t.mutation(api.customers.create, {
          token,
          customer: { kind, name: "   " },
        }),
      ).rejects.toThrow(/name is required/);
    }
  });

  test("the list is alphabetical and shows who to call", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Zeke", phone: "8175550199" },
    });
    await carvell(t, token);
    const rows = await t.query(api.customers.list, { token });
    expect(rows.map((r) => [r.name, r.contactName, r.phone])).toEqual([
      ["Carvell Grocers", "Dana Whitfield", "8175550140"],
      ["Zeke", null, "8175550199"],
    ]);
  });

  test("an update changes what was passed, and a blank clears it", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await carvell(t, token);
    await t.mutation(api.customers.update, { token, id, notes: "Net 30" });
    await t.mutation(api.customers.update, { token, id, address: " " });
    const page = await t.query(api.customers.get, { token, id });
    expect(page?.customer).toMatchObject({
      name: "Carvell Grocers",
      notes: "Net 30",
    });
    expect(page?.customer.address).toBeUndefined();
  });
});

describe("contacts at a company", () => {
  test("changing the primary writes down who did it, by name", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id, primary } = await carvell(t, token);
    const second = await addPerson(t, token, id, "Luis Ortega");
    // Adding somebody does not move the job on its own.
    const before = await t.query(api.customers.get, { token, id });
    expect(before?.customer.primaryContactId).toBe(primary);

    for (let i = 0; i < 2; i++) {
      await t.mutation(api.customers.setPrimaryContact, {
        token,
        customerId: id,
        contactId: second,
      });
    }
    const page = await t.query(api.customers.get, { token, id });
    expect(page?.customer.primaryContactId).toBe(second);
    // The first contact, then one change. The double click adds nothing.
    expect(page?.history.map((h) => [h.from, h.to, h.changedBy])).toEqual([
      ["Dana Whitfield", "Luis Ortega", "owner"],
      [null, "Dana Whitfield", "owner"],
    ]);
  });

  test("a change on a job names the job, and nobody is shown by sign-in email", async () => {
    const t = setup();
    const { id: ownerId, token } = await person(t, "owner");
    const { id } = await carvell(t, token);
    const jobId = await t.mutation(api.jobs.create, {
      token,
      customerId: id,
      title: "Dock rail",
    });
    await t.mutation(api.jobs.update, {
      token,
      id: jobId,
      primaryContactId: await addPerson(t, token, id, "Luis Ortega"),
    });
    await t.run((ctx) => ctx.db.patch(ownerId, { name: undefined }));
    const job = await t.run((ctx) => ctx.db.get(jobId));
    const page = await t.query(api.customers.get, { token, id });
    expect(
      page?.history.map((h) => [h.subjectType, h.jobNumber, h.changedBy]),
    ).toEqual([
      ["job", job?.number, "Unnamed owner"],
      ["customer", null, "Unnamed owner"],
    ]);
  });

  test("changing who gets the invoices writes down who did it, once for each real change", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { token: developer } = await person(t, "developer");
    const { id } = await carvell(t, token);
    const priya = await addPerson(t, token, id, "Priya Shah");
    const luis = await addPerson(t, token, id, "Luis Ortega");
    const save = (
      by: string,
      contact: Id<"contacts">,
      billing?: { on: boolean; was: Id<"contacts"> | null },
    ) =>
      t.mutation(api.customers.updateContact, {
        token: by,
        id: contact,
        title: "Payables",
        billing,
      });
    await save(token, priya, { on: true, was: null });
    // None of these change who gets them: the same again, another box only,
    // taking off somebody who has not got them, and a refused save.
    await save(token, priya, { on: true, was: null });
    await save(token, priya);
    await save(token, luis, { on: false, was: luis });
    await expect(save(token, luis, { on: true, was: null })).rejects.toThrow(
      "Someone else has just changed who gets the invoices",
    );
    await save(developer, luis, { on: true, was: priya });
    await save(token, luis, { on: false, was: luis });

    const page = await t.query(api.customers.get, { token, id });
    expect(
      page?.history.map((h) => [h.purpose, h.from, h.to, h.changedBy]),
    ).toEqual([
      ["invoice", "Luis Ortega", null, "owner"],
      ["invoice", "Priya Shah", "Luis Ortega", "developer"],
      ["invoice", null, "Priya Shah", "owner"],
      [null, null, "Dana Whitfield", "owner"],
    ]);

    // A new name is no change of who it was.
    await t.mutation(api.customers.updateContact, {
      token,
      id: priya,
      name: "Priya Rao",
    });
    const renamed = await t.query(api.customers.get, { token, id });
    expect(renamed?.history[1]?.from).toBe("Priya Shah");
    expect(renamed?.history[2]?.to).toBe("Priya Shah");
    // One save that gives a new name and the invoices keeps the new name.
    await t.mutation(api.customers.updateContact, {
      token,
      id: luis,
      name: "Luis Vega",
      billing: { on: true, was: null },
    });
    const both = await t.query(api.customers.get, { token, id });
    expect(both?.history[0]?.to).toBe("Luis Vega");
    // A row from before names were kept shows today's.
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("contactHistory").collect())
        await ctx.db.patch(row._id, { fromName: undefined, toName: undefined });
    });
    const old = await t.query(api.customers.get, { token, id });
    expect(old?.history[2]?.from).toBe("Priya Rao");
  });

  test("the billing contact gets the invoice and the job's contact gets the quote", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await carvell(t, token);
    const billing = await addPerson(t, token, id, "Priya Shah");
    await t.mutation(api.customers.updateContact, {
      token,
      id: billing,
      billing: { on: true, was: null },
    });
    const jobId = await t.mutation(api.jobs.create, {
      token,
      customerId: id,
      title: "Dock rail",
    });
    const quoteId = await t.mutation(api.shopQuotes.create, { token, jobId });
    const invoiceId = await t.mutation(api.invoices.create, {
      token,
      for: { jobId },
    });
    const quote = await t.query(api.shopQuotes.get, { token, id: quoteId });
    expect(quote?.sendTo.contact).toBe("Dana Whitfield");
    const sendTo = async () =>
      (await t.query(api.invoices.get, { token, id: invoiceId }))?.sendTo;
    expect((await sendTo())?.contact).toBe("Priya Shah");

    await t.mutation(api.customers.updateContact, {
      token,
      id: billing,
      billing: { on: false, was: billing },
    });
    expect((await sendTo())?.contact).toBe("Dana Whitfield");
  });

  test("a contact with a role cannot be switched off, and one switched off gets no role", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id, primary } = await carvell(t, token);
    const billing = await addPerson(t, token, id, "Priya Shah");
    await t.mutation(api.customers.updateContact, {
      token,
      id: billing,
      billing: { on: true, was: null },
    });
    const setActive = (contact: Id<"contacts">, active: boolean) =>
      t.mutation(api.customers.setContactActive, {
        token,
        id: contact,
        active,
      });
    await expect(setActive(primary, false)).rejects.toThrow(
      "Make someone else primary",
    );
    await expect(setActive(billing, false)).rejects.toThrow(
      "Send invoices to someone else",
    );
    const third = await addPerson(t, token, id, "Luis Ortega");
    await setActive(third, false);
    await expect(
      t.mutation(api.customers.setPrimaryContact, {
        token,
        customerId: id,
        contactId: third,
      }),
    ).rejects.toThrow("Reactivate that contact first");
    await expect(
      t.mutation(api.customers.updateContact, {
        token,
        id: third,
        billing: { on: true, was: billing },
      }),
    ).rejects.toThrow("Someone else has just deactivated this contact");
  });

  test("a job contact who has left is not printed on the quote", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await carvell(t, token);
    const left = await addPerson(t, token, id, "Priya Shah");
    const jobId = await t.mutation(api.jobs.create, {
      token,
      customerId: id,
      title: "Dock rail",
      primaryContactId: left,
    });
    const quoteId = await t.mutation(api.shopQuotes.create, { token, jobId });
    const printed = async () =>
      (await t.query(api.shopQuotes.get, { token, id: quoteId }))?.sendTo
        .contact;
    expect(await printed()).toBe("Priya Shah");
    await t.mutation(api.customers.setContactActive, {
      token,
      id: left,
      active: false,
    });
    expect(await printed()).toBe("Dana Whitfield");
  });

  test("a contact at one customer cannot be given a role at another", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await carvell(t, token);
    const other = await t.mutation(api.customers.create, {
      token,
      customer: {
        kind: "company",
        name: "Keller Ranch",
        contact: { name: "Tom Keller" },
      },
    });
    const page = await t.query(api.customers.get, { token, id: other });
    const contactId = page?.contacts[0]?._id;
    if (!contactId) throw new Error("no contact");
    await expect(
      t.mutation(api.customers.setPrimaryContact, {
        token,
        customerId: id,
        contactId,
      }),
    ).rejects.toThrow("belongs to another customer");
  });
});

describe("who may see a customer", () => {
  test("no session, an ended session and an employee are all refused", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const employee = await person(t, "employee");
    const { id } = await carvell(t, owner.token);
    const ended = await person(t, "manager");
    await t.run(async (ctx) => {
      const session = await ctx.db
        .query("adminSessions")
        .withIndex("by_token", (q) => q.eq("token", ended.token))
        .unique();
      if (!session) throw new Error("no session row");
      await ctx.db.patch(session._id, { expiresAt: Date.now() - 1000 });
    });
    for (const token of ["nope", ended.token, employee.token]) {
      await expect(t.query(api.customers.list, { token })).rejects.toThrow();
      await expect(t.query(api.customers.get, { token, id })).rejects.toThrow();
    }
  });

  test("a manager reads customers and contacts, sees no money and changes nothing", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const { token } = await person(t, "manager");
    const { id, primary } = await carvell(t, owner.token);
    const invoiceId = await t.mutation(api.invoices.create, {
      token: owner.token,
      for: { customerId: id },
    });
    await t.mutation(api.invoices.update, {
      token: owner.token,
      id: invoiceId,
      taxRateBasisPoints: 0,
      lineItems: [
        {
          qty: 1,
          unit: "ea",
          description: "Rail",
          rateCents: 987654,
          taxable: false,
        },
      ],
    });

    await t.mutation(api.invoices.setStatus, {
      token: owner.token,
      id: invoiceId,
      status: "sent",
    });

    const page = await t.query(api.customers.get, { token, id });
    expect(page?.contacts).toHaveLength(1);
    expect(page).toMatchObject({
      quotes: null,
      invoices: null,
      billedCents: null,
    });
    expect(JSON.stringify(page)).not.toContain("987654");
    const ownerPage = await t.query(api.customers.get, {
      token: owner.token,
      id,
    });
    expect(ownerPage?.billedCents).toBe(987654);

    const refused = [
      t.mutation(api.customers.create, { token, customer: CARVELL }),
      t.mutation(api.customers.update, { token, id, name: "Mine" }),
      addPerson(t, token, id, "Mine"),
      t.mutation(api.customers.updateContact, {
        token,
        id: primary,
        name: "x",
      }),
      t.mutation(api.customers.setContactActive, {
        token,
        id: primary,
        active: true,
      }),
      t.mutation(api.customers.setPrimaryContact, {
        token,
        customerId: id,
        contactId: primary,
      }),
    ];
    for (const attempt of refused) {
      await expect(attempt).rejects.toMatchObject({
        data: expect.stringMatching(/access|permission|allowed/i),
      });
    }
  });

  test("a voided invoice is neither listed nor counted as billed, and a draft is only listed", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await carvell(t, token);
    for (const status of ["sent", "void", "draft"] as const) {
      const invoiceId = await t.mutation(api.invoices.create, {
        token,
        for: { customerId: id },
      });
      await t.mutation(api.invoices.update, {
        token,
        id: invoiceId,
        taxRateBasisPoints: 0,
        lineItems: [
          {
            qty: 1,
            unit: "ea",
            description: "Gate",
            rateCents: 100000,
            taxable: false,
          },
        ],
      });
      await t.mutation(api.invoices.setStatus, {
        token,
        id: invoiceId,
        status,
        reason: status === "void" ? "Billed the wrong job" : undefined,
      });
    }
    const page = await t.query(api.customers.get, { token, id });
    expect(page?.invoices?.map(({ status }) => status).sort()).toEqual([
      "draft",
      "sent",
    ]);
    expect(page?.billedCents).toBe(100000);
  });

  test("the list says what is billed and not paid, and only to who may see money", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const { id } = await carvell(t, token);
    const idle = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    for (const [status, dueAt, dollars, paymentsCents = 0] of [
      // Paid past its total: a credit takes nothing off the others.
      ["sent", 1_700_000_000_000, 5, 900],
      ["sent", undefined, 1],
      ["sent", 2_000_000_000_000, 10],
      ["sent", 1_900_000_000_000, 100],
      ["draft", 1_800_000_000_000, 1000],
      ["paid", 1_800_000_000_000, 1000],
      ["void", 1_800_000_000_000, 1000],
      ["archived", 1_800_000_000_000, 1000],
      // Paid in full, so its day no longer counts.
      ["settled", 1_700_000_000_000, 1000, 100_000],
    ] as const) {
      const invoice = await t.mutation(api.invoices.create, {
        token,
        for: { customerId: id },
      });
      await t.run((ctx) =>
        ctx.db.patch(invoice, {
          status:
            status === "archived" || status === "settled" ? "sent" : status,
          archivedAt: status === "archived" ? 1 : undefined,
          dueAt,
          paymentsCents,
          taxRateBasisPoints: 0,
          lineItems: [
            {
              id: "a",
              qty: 1,
              unit: "ea",
              description: "Gate",
              rateCents: dollars * 100,
              taxable: false,
            },
          ],
        }),
      );
    }
    const owedIn = async (who: string) =>
      Object.fromEntries(
        (await t.query(api.customers.list, { token: who })).map((row) => [
          row._id,
          row.owed,
        ]),
      );
    expect(await owedIn(token)).toEqual({
      [id]: { cents: 11_100, firstDueAt: 1_900_000_000_000 },
      [idle]: { cents: 0, firstDueAt: null },
    });
    const manager = await person(t, "manager");
    expect(await owedIn(manager.token)).toEqual({ [id]: null, [idle]: null });
  });
});

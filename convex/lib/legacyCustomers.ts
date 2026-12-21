import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/**
 * Moves one customer from the old shape to the new one. Everything in this
 * file goes away with the old fields once production has been migrated.
 *
 * The old shape was two records. A `customers` row held the company in
 * `company`, a person in `name`, and anything at all in `contact`: a second
 * person, a job title, "Cell", or a phone number. A `businesses` row, on only
 * some of them, repeated the name and address and owned the contacts.
 */

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const looksLikePhone = (text: string) =>
  /^[+\d().\s-]+$/.test(text) && text.replace(/\D/g, "").length >= 7;
/** Says which phone it is, not who answers it. */
const PHONE_LABEL = /^(cell|mobile|work|office|home)$/i;
const tidy = (text: string | undefined) => text?.trim() || undefined;

export type CustomerPlan = {
  kind: "company" | "individual";
  name: string;
  /** The person at the company, when the old row names one. */
  person: {
    name: string;
    title?: string;
    email?: string;
    phone?: string;
  } | null;
  /** The customer's own, when there is no person at the company to hold them. */
  email?: string;
  phone?: string;
  notes?: string;
};

/** What an old row says, sorted into its new boxes. Nothing is dropped: text
 * with no box of its own is kept in the notes. */
export function planCustomer(
  old: Pick<
    Doc<"customers">,
    "name" | "company" | "contact" | "email" | "phone" | "notes"
  >,
): CustomerPlan {
  const name = old.name.trim();
  const company = tidy(old.company);
  let extra = tidy(old.contact);
  const email = tidy(old.email);
  let phone = tidy(old.phone);
  const notes = [tidy(old.notes)];

  if (extra && looksLikePhone(extra)) {
    if (!phone) phone = extra;
    else if (plain(phone) !== plain(extra)) notes.push(`Other phone: ${extra}`);
    extra = undefined;
  } else if (extra && PHONE_LABEL.test(extra)) {
    notes.push(`Phone type: ${extra}`);
    extra = undefined;
  }
  if (!company) {
    if (extra && plain(extra) !== plain(name)) notes.push(`Contact: ${extra}`);
    return {
      kind: "individual",
      name,
      person: null,
      email,
      phone,
      notes: joined(notes),
    };
  }

  // "ROC" at "ROC Service Co" is the company again, not a person there.
  const a = plain(name);
  const b = plain(company);
  const nameIsCompany = a === "" || a.includes(b) || b.includes(a);
  if (nameIsCompany && a !== b && a !== "") {
    notes.push(`Also known as: ${name}`);
  }
  const personName = nameIsCompany ? extra : name;
  if (!personName) {
    return {
      kind: "company",
      name: company,
      person: null,
      email,
      phone,
      notes: joined(notes),
    };
  }
  const title =
    !nameIsCompany && extra && plain(extra) !== plain(name) ? extra : undefined;
  return {
    kind: "company",
    name: company,
    person: { name: personName, title, email, phone },
    notes: joined(notes),
  };
}

const joined = (notes: (string | undefined)[]) =>
  notes.filter(Boolean).join("\n") || undefined;

/** The old code gave every customer a contact, so a person paying for their own
 * job had one that was only a copy of them. That does not make them a company. */
function isOnlyThemself(
  customer: Doc<"customers">,
  people: Doc<"contacts">[],
): boolean {
  const [copy, other] = people;
  return (
    copy !== undefined &&
    other === undefined &&
    copy.title === undefined &&
    [customer.name, customer.contact].includes(copy.name) &&
    [undefined, customer.email].includes(copy.email) &&
    [undefined, customer.phone].includes(copy.phone)
  );
}

/** Remove that copy and what pointed at it. */
async function dropSelfContact(
  ctx: MutationCtx,
  businessId: Id<"businesses">,
  contactId: Id<"contacts">,
) {
  for (const row of await ctx.db.query("contactHistory").collect()) {
    if (row.toContactId === contactId || row.fromContactId === contactId) {
      await ctx.db.delete(row._id);
    }
  }
  for (const job of await ctx.db
    .query("jobs")
    .withIndex("by_business", (q) => q.eq("businessId", businessId))
    .collect()) {
    if (job.primaryContactId === contactId) {
      await ctx.db.patch(job._id, { primaryContactId: undefined });
    }
  }
  await ctx.db.delete(contactId);
}

/** Merge a customer with its business and give its contact a row. Does nothing
 * to a customer that is already in the new shape. */
export async function upgradeCustomer(
  ctx: MutationCtx,
  customer: Doc<"customers">,
): Promise<boolean> {
  if (customer.kind !== undefined) return false;
  const now = Date.now();
  const business = await ctx.db
    .query("businesses")
    .withIndex("by_customer", (q) => q.eq("customerId", customer._id))
    .unique();
  const plan = planCustomer(customer);

  // Set already when a contact was added after the new code went live.
  let primaryContactId =
    customer.primaryContactId ?? business?.primaryContactId;
  let hasContacts = customer.primaryContactId !== undefined;
  if (business) {
    const people = await ctx.db
      .query("contacts")
      .withIndex("by_business", (q) => q.eq("businessId", business._id))
      .collect();
    const [first] = people;
    if (
      first &&
      plan.kind === "individual" &&
      isOnlyThemself(customer, people)
    ) {
      await dropSelfContact(ctx, business._id, first._id);
      people.length = 0;
      primaryContactId = customer.primaryContactId;
    }
    for (const contact of people) {
      hasContacts = true;
      await ctx.db.patch(contact._id, {
        customerId: customer._id,
        businessId: undefined,
      });
    }
    for (const row of await ctx.db
      .query("contactHistory")
      .withIndex("by_business", (q) => q.eq("businessId", business._id))
      .collect()) {
      await ctx.db.patch(row._id, {
        customerId: customer._id,
        businessId: undefined,
        subjectType: row.subjectType === "business" ? "customer" : "job",
      });
    }
    for (const job of await ctx.db
      .query("jobs")
      .withIndex("by_business", (q) => q.eq("businessId", business._id))
      .collect()) {
      await ctx.db.patch(job._id, {
        customerId: customer._id,
        businessId: undefined,
      });
    }
    await ctx.db.delete(business._id);
  }

  let primary = primaryContactId ? await ctx.db.get(primaryContactId) : null;
  if (primary && plan.person && primary.name === customer.contact?.trim()) {
    // The old code named the contact after whatever was in `contact`.
    await ctx.db.patch(primary._id, {
      name: plan.person.name,
      title: primary.title ?? plan.person.title,
      phone: primary.phone ?? plan.person.phone,
    });
    primary = await ctx.db.get(primary._id);
  } else if (!hasContacts && plan.person) {
    primaryContactId = await ctx.db.insert("contacts", {
      customerId: customer._id,
      ...plan.person,
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    primary = await ctx.db.get(primaryContactId);
  }

  // The contact holds these now. A second copy could only go stale, so the
  // customer keeps one only when it says something the contact does not.
  const own = (key: "email" | "phone") => {
    const value = plan[key] ?? plan.person?.[key];
    return value === primary?.[key] ? undefined : value;
  };

  await ctx.db.patch(customer._id, {
    // A person billed directly who had people added to them is a company.
    kind: hasContacts ? "company" : plan.kind,
    name: plan.name,
    status: business?.status ?? "active",
    primaryContactId,
    email: own("email"),
    phone: own("phone"),
    notes: plan.notes,
    company: undefined,
    contact: undefined,
  } satisfies Partial<Doc<"customers">>);
  return true;
}

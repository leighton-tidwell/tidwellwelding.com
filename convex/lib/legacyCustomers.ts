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

/** The old code gave every customer a contact, named after the `contact` box or
 * the customer. A copy that still matches can be dropped for a person paying
 * their own way, or, if nobody has edited it, renamed for a company. A person's
 * own edited contact is handled by `isThemself`. */
function isUntouchedCopy(
  customer: Doc<"customers">,
  people: Doc<"contacts">[],
): boolean {
  const [copy, other] = people;
  return (
    copy !== undefined &&
    other === undefined &&
    copy.title === undefined &&
    [customer.name.trim(), tidy(customer.contact)].includes(copy.name.trim()) &&
    [undefined, tidy(customer.email)].includes(tidy(copy.email)) &&
    [undefined, tidy(customer.phone)].includes(tidy(copy.phone))
  );
}

/** A person's only contact is that same person, even after somebody corrected
 * the phone or email on it. */
const isThemself = (customer: Doc<"customers">, people: Doc<"contacts">[]) =>
  people.length === 1 &&
  people.every(
    (one) =>
      one.title === undefined && plain(one.name) === plain(customer.name),
  );

/** When the person and their copy have different phones or emails, the one on
 * the record saved last is used and the other goes to the notes. */
function keepNewer(
  plan: ReturnType<typeof planCustomer>,
  customer: Doc<"customers">,
  copy: Doc<"contacts">,
) {
  const copyIsNewer = copy.updatedAt > customer.updatedAt;
  for (const key of ["phone", "email"] as const) {
    const ours = plan[key];
    const theirs = tidy(copy[key]);
    if (!theirs || theirs === ours) continue;
    if (!ours || copyIsNewer) plan[key] = theirs;
    if (ours) {
      const other = copyIsNewer ? ours : theirs;
      plan.notes = joined([plan.notes, `Other ${key}: ${other}`]);
    }
  }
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

/** Merge a customer with its business and give its contact a row. Null when the
 * customer is already in the new shape, else what a person should look at. */
export async function upgradeCustomer(
  ctx: MutationCtx,
  customer: Doc<"customers">,
): Promise<string[] | null> {
  if (customer.kind !== undefined) return null;
  const look: string[] = [];
  const now = Date.now();
  const business = await ctx.db
    .query("businesses")
    .withIndex("by_customer", (q) => q.eq("customerId", customer._id))
    .unique();
  const plan = planCustomer(customer);

  // Set already when a contact was added after the new code went live.
  let primaryContactId =
    customer.primaryContactId ?? business?.primaryContactId;
  let untouched = false;
  if (business) {
    const people = await ctx.db
      .query("contacts")
      .withIndex("by_business", (q) => q.eq("businessId", business._id))
      .collect();
    const [first] = people;
    if (
      first &&
      plan.kind === "individual" &&
      (isUntouchedCopy(customer, people) || isThemself(customer, people))
    ) {
      keepNewer(plan, customer, first);
      await dropSelfContact(ctx, business._id, first._id);
      people.length = 0;
      primaryContactId = customer.primaryContactId;
    }
    // A name somebody typed over the copy is a real person's, so it stays.
    untouched =
      isUntouchedCopy(customer, people) &&
      first?.updatedAt === first?.createdAt;
    for (const contact of people) {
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

  const people = await ctx.db
    .query("contacts")
    .withIndex("by_customer", (q) => q.eq("customerId", customer._id))
    .collect();
  const { person } = plan;
  const [only] = people;
  // The old contact box held a job title or somebody's name. A name already on
  // file is that contact, so it is not this person's title.
  if (
    person?.title &&
    !untouched &&
    people.some((one) => plain(one.name) === plain(person.title ?? ""))
  ) {
    person.title = undefined;
  }
  const same = people.find(
    (one) => person && plain(one.name) === plain(person.name),
  );
  if (person && !only) {
    primaryContactId = await ctx.db.insert("contacts", {
      customerId: customer._id,
      ...person,
      active: true,
      createdAt: now,
      updatedAt: now,
    });
  } else if (person && only && untouched) {
    primaryContactId ??= only._id;
    await ctx.db.patch(only._id, {
      name: person.name,
      title: person.title,
      phone: only.phone ?? person.phone,
    });
  } else if (person?.title && same && !same.title) {
    await ctx.db.patch(same._id, { title: person.title });
  } else if (
    person &&
    (!same || (person.title && same.title !== person.title))
  ) {
    // Someone has typed real people in since. The old row's person is kept in
    // the notes rather than written over one of them.
    const text = [person.name, person.title].filter(Boolean).join(", ");
    plan.notes = joined([plan.notes, `Contact: ${text}`]);
    look.push(`${plan.name}: is "${text}" one of its contacts? See its notes`);
  }
  const primary = primaryContactId ? await ctx.db.get(primaryContactId) : null;

  // The contact holds these now. A second copy could only go stale, so the
  // customer keeps one only when it says something the contact does not.
  const own = (key: "email" | "phone") => {
    const value = plan[key] ?? plan.person?.[key];
    return value === primary?.[key] ? undefined : value;
  };

  await ctx.db.patch(customer._id, {
    // A person billed directly who had people added to them is a company.
    kind: people.length > 0 ? "company" : plan.kind,
    name: plan.name,
    status: business?.status ?? "active",
    primaryContactId,
    email: own("email"),
    phone: own("phone"),
    notes: plan.notes,
    company: undefined,
    contact: undefined,
  } satisfies Partial<Doc<"customers">>);
  return look;
}

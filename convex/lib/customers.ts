import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/** Writing customers and their contacts, and working out who a piece of paper
 * is addressed to. */

type Ctx = Pick<QueryCtx, "db">;

export function optionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

export function requireText(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed === "") throw new Error(`A ${label} is required`);
  return trimmed;
}

export function customerName(customer: Doc<"customers"> | null): string {
  return customer ? customer.name : "(deleted customer)";
}

export async function loadCustomer(
  ctx: Ctx,
  id: Id<"customers">,
): Promise<Doc<"customers">> {
  const customer = await ctx.db.get(id);
  if (!customer) throw new Error("That customer no longer exists");
  return customer;
}

/** The job a quote, invoice or slip is for. Null when that job belongs to
 * somebody else, so one customer's paper never names another's work. */
export async function jobOf(
  ctx: Ctx,
  document: { customerId: Id<"customers">; jobId?: Id<"jobs"> },
): Promise<Doc<"jobs"> | null> {
  const job = document.jobId ? await ctx.db.get(document.jobId) : null;
  return job?.customerId === document.customerId ? job : null;
}

export type NewContact = {
  name: string;
  title?: string;
  email?: string;
  phone?: string;
};

export async function insertContact(
  ctx: MutationCtx,
  customerId: Id<"customers">,
  contact: NewContact,
): Promise<Id<"contacts">> {
  const now = Date.now();
  return await ctx.db.insert("contacts", {
    customerId,
    name: requireText(contact.name, "contact name"),
    title: optionalText(contact.title),
    email: optionalText(contact.email),
    phone: optionalText(contact.phone),
    active: true,
    createdAt: now,
    updatedAt: now,
  });
}

/** Two contacts as a history row keeps them: with their names of now, so that
 * renaming one later does not change what the row says. */
export async function changeOf(
  ctx: Ctx,
  fromContactId: Id<"contacts"> | undefined,
  toContactId: Id<"contacts"> | undefined,
) {
  const nameOf = async (id: Id<"contacts"> | undefined) =>
    id ? (await ctx.db.get(id))?.name : undefined;
  return {
    fromContactId,
    toContactId,
    fromName: await nameOf(fromContactId),
    toName: await nameOf(toContactId),
  };
}

/** Point a customer at a new primary contact and log the change. A no-op when
 * it already is the primary, so a double-click writes one history row. */
export async function setPrimaryContact(
  ctx: MutationCtx,
  customer: Doc<"customers">,
  contactId: Id<"contacts">,
  changedBy: Id<"adminUsers"> | undefined,
) {
  if (customer.primaryContactId === contactId) return;
  const now = Date.now();
  await ctx.db.insert("contactHistory", {
    subjectType: "customer",
    customerId: customer._id,
    ...(await changeOf(ctx, customer.primaryContactId, contactId)),
    changedBy,
    changedAt: now,
  });
  await ctx.db.patch(customer._id, {
    primaryContactId: contactId,
    updatedAt: now,
  });
}

export type NewCustomer =
  | {
      kind: "company";
      name: string;
      address?: string;
      notes?: string;
      contact?: NewContact;
    }
  | {
      kind: "individual";
      name: string;
      address?: string;
      notes?: string;
      email?: string;
      phone?: string;
    };

export async function insertCustomer(
  ctx: MutationCtx,
  fields: NewCustomer,
  createdBy: Id<"adminUsers">,
): Promise<Doc<"customers">> {
  const now = Date.now();
  const id = await ctx.db.insert("customers", {
    kind: fields.kind,
    name: requireText(
      fields.name,
      fields.kind === "company" ? "company name" : "name",
    ),
    address: optionalText(fields.address),
    notes: optionalText(fields.notes),
    ...(fields.kind === "individual"
      ? { email: optionalText(fields.email), phone: optionalText(fields.phone) }
      : {}),
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  const customer = (await ctx.db.get(id)) as Doc<"customers">;
  if (fields.kind === "company" && fields.contact) {
    const contactId = await insertContact(ctx, id, fields.contact);
    await setPrimaryContact(ctx, customer, contactId, createdBy);
  }
  return (await ctx.db.get(id)) as Doc<"customers">;
}

/**
 * Who a quote, invoice or packing slip is addressed to, read when it is needed
 * so a corrected phone number shows on the next print.
 *
 * An invoice goes to the billing contact when the company has one. Everything
 * else, and an invoice without one, goes to the job's contact, then to the
 * customer's primary. Someone marked inactive has left, so they are passed
 * over. An individual is their own contact, so there is no separate name to
 * print.
 */
export async function addressee(
  ctx: Ctx,
  customer: Doc<"customers">,
  job: Doc<"jobs"> | null,
  purpose: "invoice" | "job",
) {
  let contact: Doc<"contacts"> | null = null;
  for (const id of [
    purpose === "invoice" ? customer.billingContactId : undefined,
    // Never another customer's person, whatever the record's job says.
    job?.customerId === customer._id ? job.primaryContactId : undefined,
    customer.primaryContactId,
  ]) {
    const person = id ? await ctx.db.get(id) : null;
    if (person?.active) {
      contact = person;
      break;
    }
  }
  return {
    name: customerName(customer),
    individual: customer.kind === "individual",
    address: customer.address,
    contactId: contact?._id ?? null,
    contact: contact?.name,
    // A contact with no phone of their own is reached on the main line.
    email: contact?.email ?? customer.email,
    phone: contact?.phone ?? customer.phone,
  };
}

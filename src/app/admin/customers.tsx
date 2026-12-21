"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { type ReactNode, useState } from "react";
import { Button, Checkbox, Icon, Input } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import {
  invoiceStanding,
  quoteStanding,
} from "../../../convex/lib/documentStatus";
import { JOB_STATUS_LABELS } from "../../../convex/lib/jobStatus";
import {
  CustomerFields,
  customerArgs,
  customerProblem,
  EMPTY_CUSTOMER,
  EMPTY_PERSON,
  KindSelect,
  PersonFields,
} from "./customer-form";
import { failureText } from "./failure-text";
import { formatDay } from "./figures";
import { monogram } from "./monogram";
import {
  EmptyState,
  LoadingState,
  Money,
  PageHeader,
  StatusMark,
  TitleBlock,
} from "./shell";

/* ----------------------------------------------------------------- list --- */

export function CustomerList({
  token,
  canAdd,
  onOpen,
}: {
  token: string;
  canAdd: boolean;
  onOpen: (id: Id<"customers">) => void;
}) {
  const customers = useQuery(api.customers.list, { token });

  return (
    <>
      <PageHeader
        title="Customers"
        meta={
          customers === undefined || customers.length === 0
            ? "Everyone the shop works for."
            : `${customers.length} saved`
        }
      />

      <div className={canAdd ? "adm-split adm-split--list" : "adm-stack"}>
        {canAdd ? <NewCustomer token={token} onCreated={onOpen} /> : null}

        <div className="adm-split__main">
          {customers === undefined ? (
            <LoadingState />
          ) : customers.length === 0 ? (
            <EmptyState title="No customers saved yet">
              {canAdd
                ? "Add one with the form, or save one straight from a quote request."
                : "Customers appear here once someone with edit access adds them."}
            </EmptyState>
          ) : (
            <div className="admin-list">
              {customers.map((customer) => (
                <button
                  key={customer._id}
                  type="button"
                  className="admin-row"
                  onClick={() => onOpen(customer._id)}
                >
                  <span className="admin-row__avatar" aria-hidden="true">
                    {monogram(customer.name)}
                  </span>
                  <span className="admin-row__main">
                    <span className="admin-row__title">{customer.name}</span>
                    <span className="admin-row__meta">
                      {[
                        customer.kind === "individual"
                          ? "Individual"
                          : customer.contactName,
                        customer.phone,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "No contact details"}
                    </span>
                  </span>
                  {customer.status === "archived" ? (
                    <StatusMark status="archived" />
                  ) : null}
                  <Icon name="chevron-right" className="admin-row__chev" />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function NewCustomer({
  token,
  onCreated,
}: {
  token: string;
  onCreated: (id: Id<"customers">) => void;
}) {
  const create = useMutation(api.customers.create);
  const [draft, setDraft] = useState(EMPTY_CUSTOMER);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    const problem = customerProblem(draft);
    setError(problem ?? "");
    if (problem) return;
    setBusy(true);
    try {
      onCreated(await create({ token, customer: customerArgs(draft) }));
    } catch (err) {
      setError(failureText(err, "The customer was not saved. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="admin-card adm-split__side"
      aria-labelledby="new-customer"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 className="admin-card__title" id="new-customer">
        Add a customer
      </h2>
      <div className="admin-fields">
        <KindSelect
          value={draft.kind}
          onChange={(kind) => setDraft({ ...draft, kind })}
        />
      </div>
      <CustomerFields value={draft} onChange={setDraft} />
      <div className="admin-actions">
        <Button type="submit" block disabled={busy}>
          <Icon name="plus" /> Save customer
        </Button>
      </div>
      <FormError text={error} />
    </form>
  );
}

function FormError({ text }: { text: string }) {
  return text ? (
    <p className="admin-gate__error" role="alert">
      {text}
    </p>
  ) : null;
}

/* ----------------------------------------------------------------- page --- */

type Page = NonNullable<FunctionReturnType<typeof api.customers.get>>;
type Customer = Page["customer"];

/**
 * One customer: who to talk to, who that used to be, and every job, quote,
 * invoice and packing slip for them. Edit controls show only with
 * businesses.write, and each list only when the server sends it; it refuses
 * the calls regardless.
 */
export function CustomerDetail({
  token,
  id,
  canEdit,
  onBack,
  onOpenJob,
  onOpenQuote,
  onOpenInvoice,
  onOpenSlip,
}: {
  token: string;
  id: Id<"customers">;
  canEdit: boolean;
  onBack: () => void;
  onOpenJob: (id: Id<"jobs">) => void;
  onOpenQuote: (id: Id<"shopQuotes">) => void;
  onOpenInvoice: (id: Id<"invoices">) => void;
  onOpenSlip: (id: Id<"packingSlips">) => void;
}) {
  const page = useQuery(api.customers.get, { token, id });
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());
  const back = { label: "All customers", onClick: onBack };
  if (page === undefined) return <LoadingState rows={4} />;
  if (page === null)
    return (
      <>
        <PageHeader back={back} title="Customer" />
        <EmptyState title="That customer no longer exists" />
      </>
    );

  const { customer, contacts, history, billedCents } = page;
  const company = customer.kind === "company";
  const primary = contacts.find((c) => c._id === customer.primaryContactId);
  const main = (
    <div className="adm-split__main">
      {company ? (
        <ContactsCard
          token={token}
          customer={customer}
          contacts={contacts}
          canEdit={canEdit}
        />
      ) : null}

      {page.jobs ? (
        <Records
          id="customer-jobs"
          title="Jobs"
          empty="No jobs for this customer yet"
          kind="jobs"
          rows={page.jobs.map((job) => ({
            key: job._id,
            number: job.number,
            title: job.title,
            end: (
              <span className={`adm-status adm-status--job-${job.status}`}>
                {JOB_STATUS_LABELS[job.status]}
              </span>
            ),
            open: () => onOpenJob(job._id),
          }))}
        />
      ) : null}

      {page.quotes ? (
        <Records
          id="customer-quotes"
          title="Quotes"
          empty="Nothing quoted to this customer yet"
          kind="invoices"
          rows={page.quotes.map((quote) => ({
            key: quote._id,
            number: quote.number,
            meta: `Issued ${formatDay(quote.issuedAt)}`,
            cents: quote.amounts?.totalCents,
            end: <StatusMark status={quoteStanding(quote, now)} />,
            open: () => onOpenQuote(quote._id),
          }))}
        />
      ) : null}

      {page.invoices ? (
        <Records
          id="customer-invoices"
          title="Invoices"
          empty="Nothing billed to this customer yet"
          kind="invoices"
          rows={page.invoices.map((invoice) => ({
            key: invoice._id,
            number: invoice.number,
            meta: `Issued ${formatDay(invoice.issuedAt)}`,
            cents: invoice.amounts?.balanceCents,
            end: <StatusMark status={invoiceStanding(invoice, now)} />,
            open: () => onOpenInvoice(invoice._id),
          }))}
        />
      ) : null}

      {page.packingSlips ? (
        <Records
          id="customer-slips"
          title="Packing slips"
          empty="Nothing shipped to this customer yet"
          kind="slips"
          rows={page.packingSlips.map((slip) => ({
            key: slip._id,
            number: slip.number,
            meta: `Shipped ${formatDay(slip.shippedAt)}${slip.invoiced ? " · Invoiced" : ""}`,
            end: <Icon name="chevron-right" className="admin-row__chev" />,
            open: () => onOpenSlip(slip._id),
          }))}
        />
      ) : null}

      {company ? (
        <section className="admin-card" aria-labelledby="customer-history">
          <h2 className="admin-card__title" id="customer-history">
            Primary contact history
          </h2>
          {history.length === 0 ? (
            <p className="admin-note">No changes yet.</p>
          ) : (
            <ol className="adm-history">
              {history.map((row) => (
                <li key={row._id} className="adm-history__item">
                  <span className="adm-history__change">
                    {row.from ? `${row.from} → ` : "Set to "}
                    {row.to ?? "nobody"}
                  </span>
                  <span className="adm-history__meta">
                    {formatDay(row.changedAt)} · {row.changedBy ?? "Imported"}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      ) : null}
    </div>
  );

  return (
    <>
      <PageHeader
        back={back}
        title={customer.name}
        meta={
          !company
            ? "Individual"
            : primary
              ? `Primary contact: ${primary.name}`
              : "No primary contact"
        }
        aside={
          billedCents !== null ? (
            <span className="adm-figure">
              <Money cents={billedCents} /> billed
            </span>
          ) : null
        }
      />
      <TitleBlock
        label="Customer particulars"
        cells={[
          { label: "Status", value: <StatusMark status={customer.status} /> },
          {
            label: "Phone",
            value: primary?.phone || customer.phone || "None",
          },
          {
            label: "Email",
            value: primary?.email || customer.email || "None",
            wide: true,
          },
          { label: "Address", value: customer.address || "None", wide: true },
          ...(company
            ? [
                {
                  label: "Active contacts",
                  value: contacts.filter((c) => c.active).length,
                },
              ]
            : []),
          ...(customer.notes
            ? [{ label: "Notes", value: customer.notes, wide: true }]
            : []),
        ]}
      />
      {canEdit ? (
        <div className="adm-split">
          {main}
          {/* Keyed on the saved details so a save from elsewhere refills the
              form instead of being overwritten by stale values. */}
          <DetailsCard
            key={JSON.stringify([
              customer.name,
              customer.address,
              customer.email,
              customer.phone,
              customer.notes,
            ])}
            token={token}
            customer={customer}
          />
        </div>
      ) : (
        <div className="adm-stack">{main}</div>
      )}
    </>
  );
}

/** One list of things belonging to the customer, each row opening its page. */
function Records({
  id,
  title,
  empty,
  kind,
  rows,
}: {
  id: string;
  title: string;
  empty: string;
  kind: "jobs" | "invoices" | "slips";
  rows: {
    key: string;
    number: string;
    title?: string;
    meta?: string;
    cents?: number;
    end: ReactNode;
    open: () => void;
  }[];
}) {
  return (
    <section className="adm-stack" aria-labelledby={id}>
      <h2 className="adm-section-title" id={id}>
        {title}
      </h2>
      {rows.length === 0 ? (
        <EmptyState title={empty} />
      ) : (
        <div
          className={`admin-list admin-list--${kind}${kind === "invoices" ? " admin-list--inset" : ""}`}
        >
          {rows.map((row) => (
            <button
              key={row.key}
              type="button"
              className="admin-row"
              onClick={row.open}
            >
              <span className="admin-row__id">{row.number}</span>
              <span className="admin-row__main">
                {row.title ? (
                  <span className="admin-row__title">{row.title}</span>
                ) : null}
                {row.meta ? (
                  <span className="admin-row__meta">{row.meta}</span>
                ) : null}
              </span>
              {kind === "invoices" ? (
                <span className="admin-row__amount">
                  {row.cents === undefined ? null : <Money cents={row.cents} />}
                </span>
              ) : null}
              {row.end}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function DetailsCard({
  token,
  customer,
}: {
  token: string;
  customer: Customer;
}) {
  const update = useMutation(api.customers.update);
  const [form, setForm] = useState({
    name: customer.name,
    address: customer.address ?? "",
    email: customer.email ?? "",
    phone: customer.phone ?? "",
    notes: customer.notes ?? "",
  });
  const [error, setError] = useState("");
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));
  const company = customer.kind === "company";

  const save = async () => {
    const missing = form.name.trim() === "";
    setError(missing ? "A customer needs a name." : "");
    if (missing) return;
    try {
      await update({ token, id: customer._id, ...form });
    } catch (err) {
      setError(failureText(err, "The details were not saved. Try again."));
    }
  };

  return (
    <form
      className="adm-split__side admin-card"
      aria-labelledby="customer-details"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 className="admin-card__title" id="customer-details">
        Details
      </h2>
      <div className="admin-fields">
        <Input
          label={company ? "Company name" : "Name"}
          hint="Prints at the top of their quotes, invoices and packing slips."
          value={form.name}
          onChange={set("name")}
          required
        />
        <Input
          label={company ? "Company address" : "Address"}
          hint="Prints under the name."
          value={form.address}
          onChange={set("address")}
        />
        <Input
          label={company ? "Main phone" : "Phone"}
          hint={
            company ? "Used when the contact has no phone of their own." : null
          }
          value={form.phone}
          onChange={set("phone")}
          inputMode="tel"
        />
        <Input
          label={company ? "Main email" : "Email"}
          hint={
            company ? "Used when the contact has no email of their own." : null
          }
          value={form.email}
          onChange={set("email")}
          inputMode="email"
        />
        <Input
          label="Notes"
          hint="For the shop only. Never prints."
          multiline
          rows={3}
          value={form.notes}
          onChange={set("notes")}
        />
      </div>
      <div className="admin-actions admin-actions--stack">
        <Button type="submit" block>
          Save details
        </Button>
        <Button
          variant="secondary"
          block
          onClick={async () => {
            setError("");
            try {
              await update({
                token,
                id: customer._id,
                status: customer.status === "active" ? "archived" : "active",
              });
            } catch (err) {
              setError(
                failureText(err, "Could not change the status. Try again."),
              );
            }
          }}
        >
          {customer.status === "active" ? "Archive" : "Restore"}
        </Button>
      </div>
      <FormError text={error} />
    </form>
  );
}

function ContactsCard({
  token,
  customer,
  contacts,
  canEdit,
}: {
  token: string;
  customer: Customer;
  contacts: Doc<"contacts">[];
  canEdit: boolean;
}) {
  const add = useMutation(api.customers.addContact);
  const [form, setForm] = useState(EMPTY_PERSON);
  const [editing, setEditing] = useState<Id<"contacts"> | null>(null);
  const [error, setError] = useState("");

  const submit = async () => {
    const missing = form.name.trim() === "";
    setError(missing ? "Add the contact's name." : "");
    if (missing) return;
    try {
      await add({ token, customerId: customer._id, ...form });
      setForm(EMPTY_PERSON);
    } catch (err) {
      setError(failureText(err, "The contact was not saved. Try again."));
    }
  };

  return (
    <section className="admin-card" aria-labelledby="customer-contacts">
      <h2 className="admin-card__title" id="customer-contacts">
        Contacts
      </h2>
      {contacts.length === 0 ? (
        <p className="admin-note admin-card__lede">Nobody on file yet.</p>
      ) : (
        <ul className="admin-list admin-list--contacts">
          {contacts.map((contact) =>
            editing === contact._id ? (
              <li key={contact._id} className="admin-row admin-row--editing">
                <ContactEditor
                  token={token}
                  customer={customer}
                  contact={contact}
                  onDone={() => setEditing(null)}
                />
              </li>
            ) : (
              <ContactRow
                key={contact._id}
                token={token}
                customer={customer}
                contact={contact}
                canEdit={canEdit}
                onEdit={() => setEditing(contact._id)}
                onError={setError}
              />
            ),
          )}
        </ul>
      )}

      {canEdit ? (
        <form
          aria-labelledby="customer-add-contact"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <h3 className="adm-subhead" id="customer-add-contact">
            Add a contact
          </h3>
          <PersonFields value={form} onChange={setForm} />
          <div className="admin-actions">
            <Button type="submit" variant="secondary">
              <Icon name="plus" /> Add contact
            </Button>
          </div>
        </form>
      ) : null}
      <FormError text={error} />
    </section>
  );
}

function ContactRow({
  token,
  customer,
  contact,
  canEdit,
  onEdit,
  onError,
}: {
  token: string;
  customer: Customer;
  contact: Doc<"contacts">;
  canEdit: boolean;
  onEdit: () => void;
  onError: (message: string) => void;
}) {
  const setPrimary = useMutation(api.customers.setPrimaryContact);
  const setActive = useMutation(api.customers.setContactActive);
  const isPrimary = customer.primaryContactId === contact._id;

  const run = async (call: () => Promise<unknown>) => {
    onError("");
    try {
      await call();
    } catch (err) {
      onError(failureText(err, "The contact was not changed. Try again."));
    }
  };

  return (
    <li className="admin-row">
      <span className="admin-row__avatar" aria-hidden="true">
        {monogram(contact.name)}
      </span>
      <span className="admin-row__main">
        <span className="admin-row__title">
          {contact.name}
          {contact.title ? ` · ${contact.title}` : ""}
        </span>
        <span className="admin-row__meta">
          {[contact.email, contact.phone].filter(Boolean).join(" · ") ||
            "No email or phone"}
        </span>
      </span>
      <span className="admin-row__marks">
        {isPrimary ? <StatusMark status="primary" /> : null}
        {customer.billingContactId === contact._id ? (
          <StatusMark status="billing" />
        ) : null}
        {!contact.active ? <StatusMark status="inactive" /> : null}
      </span>
      {canEdit ? (
        <span className="admin-row__actions">
          <Button
            variant="quiet"
            size="sm"
            ariaLabel={`Edit ${contact.name}`}
            onClick={onEdit}
          >
            Edit
          </Button>
          {!isPrimary && contact.active ? (
            <Button
              variant="quiet"
              size="sm"
              onClick={() =>
                void run(() =>
                  setPrimary({
                    token,
                    customerId: customer._id,
                    contactId: contact._id,
                  }),
                )
              }
            >
              Make primary
            </Button>
          ) : null}
          {!isPrimary ? (
            <Button
              variant="quiet"
              size="sm"
              onClick={() =>
                void run(() =>
                  setActive({
                    token,
                    id: contact._id,
                    active: !contact.active,
                  }),
                )
              }
            >
              {contact.active ? "Deactivate" : "Reactivate"}
            </Button>
          ) : null}
        </span>
      ) : null}
    </li>
  );
}

function ContactEditor({
  token,
  customer,
  contact,
  onDone,
}: {
  token: string;
  customer: Customer;
  contact: Doc<"contacts">;
  onDone: () => void;
}) {
  const update = useMutation(api.customers.updateContact);
  const setBilling = useMutation(api.customers.setBillingContact);
  const [form, setForm] = useState({
    name: contact.name,
    title: contact.title ?? "",
    email: contact.email ?? "",
    phone: contact.phone ?? "",
  });
  const wasBilling = customer.billingContactId === contact._id;
  const [billing, setBillingBox] = useState(wasBilling);
  const [error, setError] = useState("");

  const save = async () => {
    const missing = form.name.trim() === "";
    setError(missing ? "Add the contact's name." : "");
    if (missing) return;
    try {
      await update({ token, id: contact._id, ...form });
      if (billing !== wasBilling) {
        await setBilling({
          token,
          customerId: customer._id,
          contactId: billing ? contact._id : null,
        });
      }
      onDone();
    } catch (err) {
      setError(failureText(err, "The contact was not saved. Try again."));
    }
  };

  return (
    <form
      className="adm-contact-editor"
      aria-label={`Edit ${contact.name}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <PersonFields value={form} onChange={setForm} />
      {contact.active ? (
        <Checkbox
          label="Send invoices to this person"
          checked={billing}
          onChange={setBillingBox}
        />
      ) : null}
      <div className="admin-actions">
        <Button type="submit" size="sm">
          Save contact
        </Button>
        <Button variant="quiet" size="sm" onClick={onDone}>
          Cancel
        </Button>
      </div>
      <FormError text={error} />
    </form>
  );
}

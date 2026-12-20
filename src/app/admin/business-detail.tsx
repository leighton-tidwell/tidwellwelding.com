"use client";

import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { Button, Icon, Input } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { formatDay, shownStatus } from "./figures";
import { monogram } from "./monogram";
import {
  EmptyState,
  LoadingState,
  Money,
  PageHeader,
  StatusMark,
  TitleBlock,
} from "./shell";

/**
 * A customer as a business: who to talk to there, who that used to be, and
 * everything billed or shipped to them. Edit controls show only with businesses.write,
 * and invoices and slips only when the server sends them; it refuses the
 * calls regardless.
 */
export default function BusinessDetail({
  token,
  customerId,
  onBack,
  onOpenInvoice,
  onOpenSlip,
  canEdit,
}: {
  token: string;
  customerId: Id<"customers">;
  canEdit: boolean;
  onBack: () => void;
  onOpenInvoice: (id: Id<"invoices">) => void;
  onOpenSlip: (id: Id<"packingSlips">) => void;
}) {
  const businessId = useQuery(api.businesses.forCustomer, {
    token,
    customerId,
  });
  const ensure = useMutation(api.businesses.ensureForCustomer);

  const back = { label: "All customers", onClick: onBack };

  // A customer the backfill has not reached yet gets its business on open,
  // and the query above then picks it up. Only someone who may write can.
  useEffect(() => {
    if (businessId === null && canEdit) void ensure({ token, customerId });
  }, [businessId, canEdit, ensure, token, customerId]);

  if (businessId === null && !canEdit)
    return (
      <>
        <PageHeader back={back} title="Customer" />
        <EmptyState title="This customer has no business page yet">
          Someone who can edit businesses opens it once to set it up.
        </EmptyState>
      </>
    );
  if (!businessId) return <LoadingState rows={4} />;
  return (
    <BusinessPage
      token={token}
      id={businessId}
      canEdit={canEdit}
      back={back}
      onOpenInvoice={onOpenInvoice}
      onOpenSlip={onOpenSlip}
    />
  );
}

function BusinessPage({
  token,
  id,
  canEdit,
  back,
  onOpenInvoice,
  onOpenSlip,
}: {
  token: string;
  id: Id<"businesses">;
  canEdit: boolean;
  back: { label: string; onClick: () => void };
  onOpenInvoice: (id: Id<"invoices">) => void;
  onOpenSlip: (id: Id<"packingSlips">) => void;
}) {
  const page = useQuery(api.businesses.get, { token, id });
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());
  if (page === undefined) return <LoadingState rows={4} />;
  if (page === null)
    return (
      <>
        <PageHeader back={back} title="Customer" />
        <EmptyState title="That business no longer exists" />
      </>
    );

  const { business, contacts, history, invoices, billedCents, packingSlips } =
    page;
  const primary = contacts.find((c) => c._id === business.primaryContactId);
  const main = (
    <div className="adm-split__main">
      <ContactsCard
        token={token}
        business={business}
        contacts={contacts}
        canEdit={canEdit}
      />

      {invoices === null ? null : (
        <section className="adm-stack" aria-labelledby="business-invoices">
          <h2 className="adm-section-title" id="business-invoices">
            Invoices
          </h2>
          {invoices.length === 0 ? (
            <EmptyState title="Nothing billed to this business yet" />
          ) : (
            <div className="admin-list admin-list--invoices admin-list--inset">
              {invoices.map((invoice) => (
                <button
                  key={invoice._id}
                  type="button"
                  className="admin-row"
                  onClick={() => onOpenInvoice(invoice._id)}
                >
                  <span className="admin-row__id">{invoice.number}</span>
                  <span className="admin-row__main">
                    <span className="admin-row__meta">
                      Issued {formatDay(invoice.issuedAt)}
                    </span>
                  </span>
                  <span className="admin-row__amount">
                    {invoice.amounts ? (
                      <Money cents={invoice.amounts.balanceCents} />
                    ) : null}
                  </span>
                  <StatusMark status={shownStatus(invoice, now)} />
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {packingSlips === null ? null : (
        <section className="adm-stack" aria-labelledby="business-slips">
          <h2 className="adm-section-title" id="business-slips">
            Packing slips
          </h2>
          {packingSlips.length === 0 ? (
            <EmptyState title="Nothing shipped to this business yet" />
          ) : (
            <div className="admin-list admin-list--slips">
              {packingSlips.map((slip) => (
                <button
                  key={slip._id}
                  type="button"
                  className="admin-row"
                  onClick={() => onOpenSlip(slip._id)}
                >
                  <span className="admin-row__id">{slip.number}</span>
                  <span className="admin-row__main">
                    <span className="admin-row__meta">
                      Shipped {formatDay(slip.shippedAt)}
                      {slip.invoiced ? " · Invoiced" : ""}
                    </span>
                  </span>
                  <Icon name="chevron-right" className="admin-row__chev" />
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="admin-card" aria-labelledby="business-history">
        <h2 className="admin-card__title" id="business-history">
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
    </div>
  );

  return (
    <>
      <PageHeader
        back={back}
        title={business.name}
        meta={
          primary ? `Primary contact: ${primary.name}` : "No primary contact"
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
        label="Business particulars"
        cells={[
          {
            label: "Status",
            value: <StatusMark status={business.status} />,
          },
          { label: "Phone", value: primary?.phone || "None" },
          { label: "Email", value: primary?.email || "None", wide: true },
          {
            label: "Billing address",
            value: business.address || "None",
            wide: true,
          },
          {
            label: "Active contacts",
            value: contacts.filter((c) => c.active).length,
          },
          ...(business.notes
            ? [{ label: "Notes", value: business.notes, wide: true }]
            : []),
        ]}
      />
      {/* Keyed on updatedAt so a save from elsewhere refills the form instead
          of being overwritten by stale values. */}
      {canEdit ? (
        <div className="adm-split">
          {main}
          <DetailsCard
            key={business.updatedAt}
            token={token}
            business={business}
          />
        </div>
      ) : (
        <div className="adm-stack">{main}</div>
      )}
    </>
  );
}

function DetailsCard({
  token,
  business,
}: {
  token: string;
  business: Doc<"businesses">;
}) {
  const update = useMutation(api.businesses.update);
  const [form, setForm] = useState({
    name: business.name,
    address: business.address ?? "",
    notes: business.notes ?? "",
  });
  const [error, setError] = useState("");
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  return (
    <aside
      className="adm-split__side admin-card"
      aria-labelledby="business-details"
    >
      <h2 className="admin-card__title" id="business-details">
        Details
      </h2>
      <div className="admin-fields">
        <Input label="Name" value={form.name} onChange={set("name")} required />
        <Input
          label="Billing address"
          value={form.address}
          onChange={set("address")}
        />
        <Input label="Notes" value={form.notes} onChange={set("notes")} />
      </div>
      <div className="admin-actions admin-actions--stack">
        <Button
          block
          onClick={async () => {
            setError("");
            try {
              await update({ token, id: business._id, ...form });
            } catch {
              setError("A business needs a name.");
            }
          }}
        >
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
                id: business._id,
                status: business.status === "active" ? "archived" : "active",
              });
            } catch {
              setError("Could not change the status. Try again.");
            }
          }}
        >
          {business.status === "active" ? "Archive" : "Restore"}
        </Button>
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </aside>
  );
}

const EMPTY_CONTACT = { name: "", title: "", email: "", phone: "" };

function ContactsCard({
  token,
  business,
  contacts,
  canEdit,
}: {
  token: string;
  business: Doc<"businesses">;
  contacts: Doc<"contacts">[];
  canEdit: boolean;
}) {
  const add = useMutation(api.businesses.addContact);
  const [form, setForm] = useState(EMPTY_CONTACT);
  const [editing, setEditing] = useState<Id<"contacts"> | null>(null);
  const [error, setError] = useState("");
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  return (
    <section className="admin-card" aria-labelledby="business-contacts">
      <h2 className="admin-card__title" id="business-contacts">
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
                  contact={contact}
                  onDone={() => setEditing(null)}
                />
              </li>
            ) : (
              <ContactRow
                key={contact._id}
                token={token}
                business={business}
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
        <>
          <h3 className="adm-subhead">Add a contact</h3>
          <div className="admin-grid-2">
            <Input
              label="Name"
              value={form.name}
              onChange={set("name")}
              required
            />
            <Input label="Title" value={form.title} onChange={set("title")} />
            <Input
              label="Email"
              value={form.email}
              onChange={set("email")}
              inputMode="email"
            />
            <Input
              label="Phone"
              value={form.phone}
              onChange={set("phone")}
              inputMode="tel"
            />
          </div>
          <div className="admin-actions">
            <Button
              variant="secondary"
              onClick={async () => {
                setError("");
                try {
                  await add({ token, businessId: business._id, ...form });
                  setForm(EMPTY_CONTACT);
                } catch {
                  setError("A contact needs at least a name.");
                }
              }}
            >
              <Icon name="plus" /> Add contact
            </Button>
          </div>
        </>
      ) : null}
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function ContactRow({
  token,
  business,
  contact,
  canEdit,
  onEdit,
  onError,
}: {
  token: string;
  business: Doc<"businesses">;
  contact: Doc<"contacts">;
  canEdit: boolean;
  onEdit: () => void;
  onError: (message: string) => void;
}) {
  const setPrimary = useMutation(api.businesses.setPrimaryContact);
  const setActive = useMutation(api.businesses.setContactActive);
  const isPrimary = business.primaryContactId === contact._id;

  const run = async (call: () => Promise<unknown>, message: string) => {
    onError("");
    try {
      await call();
    } catch {
      onError(message);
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
        {!contact.active ? <StatusMark status="inactive" /> : null}
      </span>
      {canEdit ? (
        <span className="admin-row__actions">
          <Button variant="quiet" size="sm" onClick={onEdit}>
            Edit
          </Button>
          {!isPrimary && contact.active ? (
            <Button
              variant="quiet"
              size="sm"
              onClick={() =>
                void run(
                  () =>
                    setPrimary({
                      token,
                      businessId: business._id,
                      contactId: contact._id,
                    }),
                  "Could not change the primary contact.",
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
                void run(
                  () =>
                    setActive({
                      token,
                      id: contact._id,
                      active: !contact.active,
                    }),
                  "Could not update that contact.",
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
  contact,
  onDone,
}: {
  token: string;
  contact: Doc<"contacts">;
  onDone: () => void;
}) {
  const update = useMutation(api.businesses.updateContact);
  const [form, setForm] = useState({
    name: contact.name,
    title: contact.title ?? "",
    email: contact.email ?? "",
    phone: contact.phone ?? "",
  });
  const [error, setError] = useState("");
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  return (
    <div className="adm-contact-editor">
      <div className="admin-grid-2">
        <Input label="Name" value={form.name} onChange={set("name")} required />
        <Input label="Title" value={form.title} onChange={set("title")} />
        <Input
          label="Email"
          value={form.email}
          onChange={set("email")}
          inputMode="email"
        />
        <Input
          label="Phone"
          value={form.phone}
          onChange={set("phone")}
          inputMode="tel"
        />
      </div>
      <div className="admin-actions">
        <Button
          size="sm"
          onClick={async () => {
            setError("");
            try {
              await update({ token, id: contact._id, ...form });
              onDone();
            } catch {
              setError("A contact needs at least a name.");
            }
          }}
        >
          Save contact
        </Button>
        <Button variant="quiet" size="sm" onClick={onDone}>
          Cancel
        </Button>
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

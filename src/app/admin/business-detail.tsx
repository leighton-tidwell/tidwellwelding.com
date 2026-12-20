"use client";

import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { Badge, Button, Icon, Input } from "@/components/ds";
import { formatMoney } from "@/lib/invoice-format";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";

/**
 * A customer as a business: who to talk to there, who that used to be, and
 * everything billed or shipped to them. Functional styling only; the admin
 * shell redesign restyles it. Edit controls show only with businesses.write,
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

  const back = (
    <div className="admin-actions" style={{ marginTop: 0, marginBottom: 12 }}>
      <Button variant="quiet" size="sm" onClick={onBack}>
        <Icon name="arrow-left" /> All customers
      </Button>
    </div>
  );

  // A customer the backfill has not reached yet gets its business on open,
  // and the query above then picks it up. Only someone who may write can.
  useEffect(() => {
    if (businessId === null && canEdit) void ensure({ token, customerId });
  }, [businessId, canEdit, ensure, token, customerId]);

  if (businessId === null && !canEdit)
    return (
      <>
        {back}
        <p className="admin-empty">
          This customer has no business page yet. Someone who can edit
          businesses opens it once to set it up.
        </p>
      </>
    );
  if (!businessId) return <p className="admin-note">Loading…</p>;
  return (
    <>
      {back}
      <BusinessPage
        token={token}
        id={businessId}
        canEdit={canEdit}
        onOpenInvoice={onOpenInvoice}
        onOpenSlip={onOpenSlip}
      />
    </>
  );
}

function BusinessPage({
  token,
  id,
  canEdit,
  onOpenInvoice,
  onOpenSlip,
}: {
  token: string;
  id: Id<"businesses">;
  canEdit: boolean;
  onOpenInvoice: (id: Id<"invoices">) => void;
  onOpenSlip: (id: Id<"packingSlips">) => void;
}) {
  const page = useQuery(api.businesses.get, { token, id });
  if (page === undefined) return <p className="admin-note">Loading…</p>;
  if (page === null)
    return <p className="admin-empty">That business no longer exists.</p>;

  const { business, contacts, history, invoices, billedCents, packingSlips } =
    page;
  return (
    <>
      <div className="admin-head">
        <div>
          <p className="admin-eyebrow">Business</p>
          <h1 className="admin-title">{business.name}</h1>
        </div>
        <span className="admin-actions" style={{ marginTop: 0 }}>
          {business.status === "archived" ? (
            <Badge variant="idle">Archived</Badge>
          ) : null}
          {billedCents !== null ? (
            <Badge>{formatMoney(billedCents)} billed</Badge>
          ) : null}
        </span>
      </div>

      {/* Keyed on updatedAt so a save from elsewhere refills the form instead
          of being overwritten by stale values. */}
      {canEdit ? (
        <DetailsCard
          key={business.updatedAt}
          token={token}
          business={business}
        />
      ) : (
        <DetailsView business={business} />
      )}
      <ContactsCard
        token={token}
        business={business}
        contacts={contacts}
        canEdit={canEdit}
      />

      <div className="admin-card">
        <h2 className="admin-card__title">Primary contact history</h2>
        {history.length === 0 ? (
          <p className="admin-note">No changes yet.</p>
        ) : (
          <ul className="admin-list">
            {history.map((row) => (
              <li key={row._id} className="admin-row">
                <span className="admin-row__main">
                  <span className="admin-row__title">
                    {row.from ? `${row.from} → ` : "Set to "}
                    {row.to ?? "nobody"}
                  </span>
                  <span className="admin-row__meta">
                    {new Date(row.changedAt).toLocaleDateString("en-US")}
                    {" · "}
                    {row.changedBy ?? "Imported"}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {invoices === null ? null : (
        <>
          <h2 className="admin-card__title">Invoices</h2>
          {invoices.length === 0 ? (
            <p className="admin-empty">Nothing billed to this business yet.</p>
          ) : (
            <div className="admin-list">
              {invoices.map((invoice) => (
                <button
                  key={invoice._id}
                  type="button"
                  className="admin-row"
                  onClick={() => onOpenInvoice(invoice._id)}
                >
                  <span className="admin-row__main">
                    <span className="admin-row__title">{invoice.number}</span>
                    <span className="admin-row__meta">
                      {new Date(invoice.issuedAt).toLocaleDateString("en-US")}
                    </span>
                  </span>
                  {invoice.amounts ? (
                    <span className="admin-row__amount">
                      {formatMoney(invoice.amounts.balanceCents)}
                    </span>
                  ) : null}
                  <span
                    className={`admin-status admin-status--${invoice.status}`}
                  >
                    {invoice.status}
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {packingSlips === null ? null : (
        <>
          <h2 className="admin-card__title" style={{ marginTop: 24 }}>
            Packing slips
          </h2>
          {packingSlips.length === 0 ? (
            <p className="admin-empty">Nothing shipped to this business yet.</p>
          ) : (
            <div className="admin-list">
              {packingSlips.map((slip) => (
                <button
                  key={slip._id}
                  type="button"
                  className="admin-row"
                  onClick={() => onOpenSlip(slip._id)}
                >
                  <span className="admin-row__main">
                    <span className="admin-row__title">{slip.number}</span>
                    <span className="admin-row__meta">
                      {new Date(slip.shippedAt).toLocaleDateString("en-US")}
                      {slip.invoiced ? " · Invoiced" : ""}
                    </span>
                  </span>
                  <Icon name="chevron-right" />
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

/** The details as text, for someone who may read a business but not edit it. */
function DetailsView({ business }: { business: Doc<"businesses"> }) {
  return (
    <div className="admin-card">
      <h2 className="admin-card__title">Details</h2>
      <p className="admin-note">{business.address ?? "No billing address"}</p>
      {business.notes ? <p className="admin-note">{business.notes}</p> : null}
    </div>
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
    <div className="admin-card">
      <h2 className="admin-card__title">Details</h2>
      <div className="admin-grid-2">
        <Input label="Name" value={form.name} onChange={set("name")} required />
        <Input
          label="Billing address"
          value={form.address}
          onChange={set("address")}
        />
      </div>
      <Input label="Notes" value={form.notes} onChange={set("notes")} />
      <div className="admin-actions">
        <Button
          variant="secondary"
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
          variant="quiet"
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
    </div>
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
    <div className="admin-card">
      <h2 className="admin-card__title">Contacts</h2>
      {contacts.length === 0 ? (
        <p className="admin-note">Nobody on file yet.</p>
      ) : (
        <ul className="admin-list">
          {contacts.map((contact) =>
            editing === contact._id ? (
              <li key={contact._id}>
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
          <h3 className="admin-eyebrow" style={{ marginTop: 16 }}>
            Add a contact
          </h3>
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
    </div>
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
    <li className="admin-row" style={{ cursor: "default" }}>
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
      {isPrimary ? <Badge variant="accent">Primary</Badge> : null}
      {!contact.active ? <Badge variant="idle">Inactive</Badge> : null}
      {canEdit ? (
        <>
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
        </>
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
    <div className="admin-card">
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

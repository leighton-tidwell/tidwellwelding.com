"use client";

import { useMutation, useQuery } from "convex/react";
import { type ReactNode, useMemo, useState } from "react";
import { Button, Icon, Input, Select } from "@/components/ds";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import { formatMoney } from "@/lib/invoice-format";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import {
  JOB_STATUS_LABELS,
  JOB_STATUSES,
  type JobStatus,
} from "../../../convex/lib/jobStatus";
import type { Permission } from "../../../convex/lib/permissions";

/**
 * Jobs: the list of work the signed-in person may see, and the job page that
 * gathers its crew, contact, quote, invoices and packing slips. The server
 * decides what comes back; sections it withholds (money, edit options) arrive
 * as null and are simply not drawn.
 */

const dateOf = (ms: number) => new Date(ms).toLocaleDateString("en-US");

function JobStatusPill({ status }: { status: JobStatus }) {
  return (
    <span className={`admin-status admin-status--job-${status}`}>
      {JOB_STATUS_LABELS[status]}
    </span>
  );
}

/* ----------------------------------------------------------------- list --- */

export function JobList({
  token,
  permissions,
  onOpen,
}: {
  token: string;
  permissions: readonly Permission[];
  onOpen: (id: Id<"jobs">) => void;
}) {
  const jobs = useQuery(api.jobs.list, { token });
  const [status, setStatus] = useState<JobStatus | "">("");
  const canCreate = permissions.includes("jobs.write");

  const counts = useMemo(() => {
    const tally: Partial<Record<JobStatus, number>> = {};
    for (const job of jobs ?? [])
      tally[job.status] = (tally[job.status] ?? 0) + 1;
    return tally;
  }, [jobs]);
  const shown = (jobs ?? []).filter(
    (j) => status === "" || j.status === status,
  );

  return (
    <>
      <div className="admin-head">
        <div>
          <h1 className="admin-title">Jobs</h1>
        </div>
      </div>

      {canCreate ? <NewJob token={token} onCreated={onOpen} /> : null}

      {jobs === undefined ? (
        <p className="admin-note">Loading…</p>
      ) : jobs.length === 0 ? (
        <p className="admin-empty">
          {canCreate
            ? "No jobs yet. Start one above, or save a quote request to a customer."
            : "No jobs assigned yet."}
        </p>
      ) : (
        <>
          {/* biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks to the flex row. */}
          <div
            className="admin-filters"
            role="group"
            aria-label="Filter by status"
          >
            <button
              type="button"
              className={`admin-filter${status === "" ? " admin-filter--on" : ""}`}
              aria-pressed={status === ""}
              onClick={() => setStatus("")}
            >
              All <span className="admin-filter__count">{jobs.length}</span>
            </button>
            {JOB_STATUSES.filter((s) => counts[s]).map((s) => (
              <button
                key={s}
                type="button"
                className={`admin-filter${status === s ? " admin-filter--on" : ""}`}
                aria-pressed={status === s}
                onClick={() => setStatus(s)}
              >
                {JOB_STATUS_LABELS[s]}{" "}
                <span className="admin-filter__count">{counts[s]}</span>
              </button>
            ))}
          </div>
          <div className="admin-list">
            {shown.map((job) => (
              <button
                key={job._id}
                type="button"
                className="admin-row"
                onClick={() => onOpen(job._id)}
              >
                <span className="admin-row__main">
                  <span className="admin-row__title">{job.title}</span>
                  <span className="admin-row__meta">
                    {job.number} · {job.businessName}
                    {job.crew.length > 0
                      ? ` · ${job.crew.join(", ")}`
                      : " · No crew"}
                  </span>
                </span>
                <JobStatusPill status={job.status} />
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function NewJob({
  token,
  onCreated,
}: {
  token: string;
  onCreated: (id: Id<"jobs">) => void;
}) {
  const businesses = useQuery(api.businesses.list, { token });
  const create = useMutation(api.jobs.create);
  const [businessId, setBusinessId] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!businessId || busy) return;
    setBusy(true);
    setError("");
    try {
      const id = await create({
        token,
        businessId: businessId as Id<"businesses">,
        title,
      });
      onCreated(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The job was not saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="admin-card"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 className="admin-card__title">New job</h2>
      <div className="admin-grid-2">
        <Select
          label="Business"
          placeholder="Pick a business"
          options={(businesses ?? [])
            .filter((b) => b.status === "active")
            .map((b) => ({ value: b._id, label: b.name }))}
          value={businessId}
          onChange={setBusinessId}
        />
        <Input label="Title" value={title} onChange={setTitle} />
      </div>
      <div className="admin-actions">
        <Button
          type="submit"
          size="sm"
          disabled={!businessId || title.trim() === "" || busy}
        >
          <Icon name="plus" /> Start job
        </Button>
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/* ----------------------------------------------------------------- page --- */

type Page = NonNullable<ReturnType<typeof useQuery<typeof api.jobs.get>>>;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="admin-field">
      <span className="admin-field__label">{label}</span>
      <span className="admin-field__value">{children}</span>
    </div>
  );
}

export function JobDetail({
  token,
  id,
  onBack,
  onOpenInvoice,
  onOpenSlip,
  onOpenQuote,
  onOpenCustomer,
}: {
  token: string;
  id: Id<"jobs">;
  onBack: () => void;
  onOpenInvoice: (id: Id<"invoices">) => void;
  onOpenSlip: (id: Id<"packingSlips">) => void;
  onOpenQuote: (id: Id<"quotes">) => void;
  onOpenCustomer: (id: Id<"customers">) => void;
}) {
  const page = useQuery(api.jobs.get, { token, id });
  const [editing, setEditing] = useState(false);

  const back = (
    <div className="admin-actions" style={{ marginTop: 0, marginBottom: 12 }}>
      <Button variant="quiet" size="sm" onClick={onBack}>
        <Icon name="arrow-left" /> All jobs
      </Button>
    </div>
  );
  if (page === undefined) return <p className="admin-note">Loading…</p>;
  if (page === null)
    return (
      <>
        {back}
        <p className="admin-empty">That job no longer exists.</p>
      </>
    );

  const { job, business, manager, quote, can } = page;

  return (
    <>
      {back}
      <div className="admin-head">
        <div>
          <p className="admin-eyebrow">
            {job.number} ·{" "}
            {can.openBusiness && business ? (
              <button
                type="button"
                className="admin-linkish"
                onClick={() => onOpenCustomer(business.customerId)}
              >
                {business.name}
              </button>
            ) : (
              (business?.name ?? "(deleted business)")
            )}
          </p>
          <h1 className="admin-title">{job.title}</h1>
        </div>
        <span className="admin-actions" style={{ marginTop: 0 }}>
          <JobStatusPill status={job.status} />
        </span>
      </div>

      {editing && page.contacts ? (
        <EditJob
          key={job.updatedAt}
          token={token}
          job={job}
          contacts={page.contacts}
          onDone={() => setEditing(false)}
        />
      ) : (
        <div className="admin-card">
          <h2 className="admin-card__title">Job</h2>
          <div className="admin-fields">
            <Field label="Manager">{manager?.name ?? "Not set"}</Field>
            <Field label="Site">{job.siteAddress ?? "Not set"}</Field>
            <Field label="PO">{job.po ?? "None"}</Field>
            <Field label="Dates">
              {job.startsAt
                ? `Starts ${dateOf(job.startsAt)}`
                : "No start date"}
              {job.dueAt ? ` · Due ${dateOf(job.dueAt)}` : ""}
            </Field>
          </div>
          {can.edit ? (
            <div className="admin-actions">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setEditing(true)}
              >
                Edit job
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <div className="admin-card">
        <h2 className="admin-card__title">Scope of work</h2>
        {job.scope ? (
          <p className="admin-quote-desc">{job.scope}</p>
        ) : (
          <p className="admin-note">No scope written down yet.</p>
        )}
      </div>

      <ContactCard page={page} />
      <CrewCard token={token} page={page} />

      <div className="admin-card">
        <h2 className="admin-card__title">Hours</h2>
        <p className="admin-note">
          Hours by person show here once the time clock is running.
        </p>
      </div>

      {quote ? (
        <div className="admin-card">
          <h2 className="admin-card__title">Quote request</h2>
          <div className="admin-fields">
            <Field label="Request">{quote.requestId}</Field>
            <Field label="Type">{quote.jobType}</Field>
          </div>
          <p className="admin-quote-desc" style={{ marginTop: 12 }}>
            {quote.jobDesc}
          </p>
          {can.openQuote ? (
            <div className="admin-actions">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onOpenQuote(quote._id)}
              >
                Open request
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {page.invoices !== null ? (
        <InvoicesSection
          token={token}
          page={page}
          canCreate={can.bill}
          onOpenInvoice={onOpenInvoice}
        />
      ) : null}
      <SlipsSection
        token={token}
        page={page}
        canCreate={can.edit}
        canOpen={can.openSlips}
        onOpenSlip={onOpenSlip}
      />

      {page.contactHistory.length > 0 ? (
        <div className="admin-card">
          <h2 className="admin-card__title">Contact history</h2>
          <ul className="admin-list">
            {page.contactHistory.map((row) => (
              <li key={row._id} className="admin-row">
                <span className="admin-row__main">
                  <span className="admin-row__title">
                    {row.from ? `${row.from} → ` : "Set to "}
                    {row.to ?? "nobody"}
                  </span>
                  <span className="admin-row__meta">
                    {dateOf(row.changedAt)} · {row.changedBy ?? "Imported"}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

function ContactCard({ page }: { page: Page }) {
  const c = page.contact;
  return (
    <div className="admin-card">
      <h2 className="admin-card__title">Site contact</h2>
      {c ? (
        <div className="admin-fields">
          <Field label="Name">
            {c.name}
            {c.title ? ` · ${c.title}` : ""}
          </Field>
          <Field label="Phone">
            {c.phone ? (
              <a href={`tel:${c.phone}`}>{c.phone}</a>
            ) : (
              "None on file"
            )}
          </Field>
          {c.email ? (
            <Field label="Email">
              <a href={`mailto:${c.email}`}>{c.email}</a>
            </Field>
          ) : null}
        </div>
      ) : (
        <p className="admin-note">No contact pinned to this job.</p>
      )}
    </div>
  );
}

function CrewCard({ token, page }: { token: string; page: Page }) {
  const unassign = useMutation(api.jobs.unassign);
  const { crew, pastCrew, can } = page;
  return (
    <div className="admin-card">
      <h2 className="admin-card__title">Crew</h2>
      {crew.length === 0 ? (
        <p className="admin-note">Nobody is on this job.</p>
      ) : (
        <ul className="admin-list">
          {crew.map((row) => (
            <li key={row._id} className="admin-row">
              <span className="admin-row__main">
                <span className="admin-row__title">{row.name}</span>
                <span className="admin-row__meta">
                  {row.title ? `${row.title} · ` : ""}On since{" "}
                  {dateOf(row.from)}
                  {row.assignedByName ? ` · by ${row.assignedByName}` : ""}
                </span>
              </span>
              {row.movable ? (
                <Button
                  variant="quiet"
                  size="sm"
                  onClick={() =>
                    void unassign({ token, assignmentId: row._id })
                  }
                >
                  Take off
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {can.assign ? <AssignCrew token={token} jobId={page.job._id} /> : null}
      {pastCrew.length > 0 ? (
        <>
          <h3 className="admin-card__title" style={{ marginTop: 18 }}>
            Past crew
          </h3>
          <ul className="admin-list">
            {pastCrew.map((row) => (
              <li key={row._id} className="admin-row">
                <span className="admin-row__main">
                  <span className="admin-row__title">{row.name}</span>
                  <span className="admin-row__meta">
                    {dateOf(row.from)} to {row.to ? dateOf(row.to) : "now"}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

function AssignCrew({ token, jobId }: { token: string; jobId: Id<"jobs"> }) {
  const people = useQuery(api.jobs.assignable, { token, jobId });
  const assign = useMutation(api.jobs.assign);
  const [userId, setUserId] = useState("");
  const [error, setError] = useState("");
  if (!people || people.length === 0) return null;
  return (
    <form
      className="admin-grid-2"
      style={{ marginTop: 12, alignItems: "end" }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!userId) return;
        setError("");
        assign({ token, jobId, userId: userId as Id<"adminUsers"> })
          .then(() => setUserId(""))
          .catch((e: unknown) =>
            setError(e instanceof Error ? e.message : "Not assigned."),
          );
      }}
    >
      <Select
        label="Add to crew"
        placeholder="Pick a person"
        options={people.map((p) => ({
          value: p._id,
          label: p.title ? `${p.name} · ${p.title}` : p.name,
        }))}
        value={userId}
        onChange={setUserId}
      />
      <div className="admin-actions" style={{ marginTop: 0 }}>
        <Button type="submit" size="sm" disabled={!userId}>
          <Icon name="plus" /> Assign
        </Button>
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function InvoicesSection({
  token,
  page,
  canCreate,
  onOpenInvoice,
}: {
  token: string;
  page: Page;
  canCreate: boolean;
  onOpenInvoice: (id: Id<"invoices">) => void;
}) {
  const create = useMutation(api.invoices.create);
  const invoices = page.invoices ?? [];
  const business = page.business;
  return (
    <div className="admin-card">
      <h2 className="admin-card__title">Invoices</h2>
      {invoices.length === 0 ? (
        <p className="admin-note">Nothing billed on this job yet.</p>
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
                  {dateOf(invoice.issuedAt)}
                </span>
              </span>
              {invoice.amounts ? (
                <span className="admin-row__amount">
                  {formatMoney(invoice.amounts.totalCents)}
                </span>
              ) : null}
              <span className={`admin-status admin-status--${invoice.status}`}>
                {invoice.status}
              </span>
            </button>
          ))}
        </div>
      )}
      {canCreate && business ? (
        <div className="admin-actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              void create({
                token,
                customerId: business.customerId,
                jobId: page.job._id,
              }).then(onOpenInvoice)
            }
          >
            <Icon name="plus" /> New invoice
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function SlipsSection({
  token,
  page,
  canCreate,
  canOpen,
  onOpenSlip,
}: {
  token: string;
  page: Page;
  canCreate: boolean;
  canOpen: boolean;
  onOpenSlip: (id: Id<"packingSlips">) => void;
}) {
  const create = useMutation(api.packingSlips.create);
  const business = page.business;
  const slips = page.packingSlips;
  const row = (slip: (typeof slips)[number]) => (
    <>
      <span className="admin-row__main">
        <span className="admin-row__title">{slip.number}</span>
        <span className="admin-row__meta">
          Shipped {dateOf(slip.shippedAt)}
          {slip.shippedVia ? ` · ${slip.shippedVia}` : ""}
        </span>
      </span>
      {canOpen ? <Icon name="chevron-right" /> : null}
    </>
  );
  return (
    <div className="admin-card">
      <h2 className="admin-card__title">Packing slips</h2>
      {slips.length === 0 ? (
        <p className="admin-note">Nothing shipped on this job yet.</p>
      ) : (
        <div className="admin-list">
          {slips.map((slip) =>
            canOpen ? (
              <button
                key={slip._id}
                type="button"
                className="admin-row"
                onClick={() => onOpenSlip(slip._id)}
              >
                {row(slip)}
              </button>
            ) : (
              <div key={slip._id} className="admin-row">
                {row(slip)}
              </div>
            ),
          )}
        </div>
      )}
      {canCreate && canOpen && business ? (
        <div className="admin-actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              void create({
                token,
                customerId: business.customerId,
                jobId: page.job._id,
              }).then(onOpenSlip)
            }
          >
            <Icon name="plus" /> New packing slip
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/* ----------------------------------------------------------------- edit --- */

function EditJob({
  token,
  job,
  contacts,
  onDone,
}: {
  token: string;
  job: Doc<"jobs">;
  contacts: { _id: Id<"contacts">; name: string }[];
  onDone: () => void;
}) {
  const managers = useQuery(api.jobs.managerOptions, { token });
  const update = useMutation(api.jobs.update);
  const [form, setForm] = useState({
    title: job.title,
    scope: job.scope ?? "",
    status: job.status as string,
    managerId: (job.managerId ?? "") as string,
    primaryContactId: (job.primaryContactId ?? "") as string,
    siteAddress: job.siteAddress ?? "",
    po: job.po ?? "",
    startsAt: job.startsAt ? toDateInputValue(job.startsAt) : "",
    dueAt: job.dueAt ? toDateInputValue(job.dueAt) : "",
  });
  const [error, setError] = useState("");
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  const save = async () => {
    setError("");
    try {
      await update({
        token,
        id: job._id,
        title: form.title,
        scope: form.scope,
        status: form.status as JobStatus,
        managerId: form.managerId ? (form.managerId as Id<"adminUsers">) : null,
        primaryContactId: form.primaryContactId
          ? (form.primaryContactId as Id<"contacts">)
          : undefined,
        siteAddress: form.siteAddress,
        po: form.po,
        startsAt: fromDateInputValue(form.startsAt),
        dueAt: fromDateInputValue(form.dueAt),
      });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The job was not saved.");
    }
  };

  return (
    <form
      className="admin-card"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 className="admin-card__title">Edit job</h2>
      <div className="admin-grid-2">
        <Input label="Title" value={form.title} onChange={set("title")} />
        <Select
          label="Status"
          options={JOB_STATUSES.map((s) => ({
            value: s,
            label: JOB_STATUS_LABELS[s],
          }))}
          value={form.status}
          onChange={set("status")}
        />
        <Select
          label="Manager"
          options={[
            { value: "", label: "Not set" },
            ...(managers ?? []).map((m) => ({ value: m._id, label: m.name })),
          ]}
          value={form.managerId}
          onChange={set("managerId")}
        />
        <Select
          label="Site contact"
          placeholder="Pick a contact"
          options={contacts.map((c) => ({ value: c._id, label: c.name }))}
          value={form.primaryContactId}
          onChange={set("primaryContactId")}
        />
        <Input
          label="Site address"
          value={form.siteAddress}
          onChange={set("siteAddress")}
        />
        <Input label="PO" value={form.po} onChange={set("po")} />
        <Input
          label="Scope of work"
          multiline
          rows={4}
          value={form.scope}
          onChange={set("scope")}
        />
        <Input
          label="Starts"
          type="date"
          value={form.startsAt}
          onChange={set("startsAt")}
        />
        <Input
          label="Due"
          type="date"
          value={form.dueAt}
          onChange={set("dueAt")}
        />
      </div>
      <div className="admin-actions">
        <Button type="submit" size="sm">
          Save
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
    </form>
  );
}

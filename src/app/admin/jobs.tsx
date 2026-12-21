"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { type ReactNode, useMemo, useState } from "react";
import { Button, Icon, Input, Select } from "@/components/ds";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { dayProblem } from "../../../convex/lib/dates";
import {
  JOB_STATUS_LABELS,
  JOB_STATUSES,
  type JobStatus,
} from "../../../convex/lib/jobStatus";
import type { Permission } from "../../../convex/lib/permissions";
import DateField, { useDateGate } from "./date-field";
import { formatDay, shownStatus } from "./figures";
import { monogram } from "./monogram";
import {
  countOf,
  EmptyState,
  LoadingState,
  Money,
  PageHeader,
  StatStrip,
  StatusMark,
  TitleBlock,
} from "./shell";
import { JobHours } from "./time-clock";

/**
 * Jobs: the list of work the signed-in person may see, and the job page that
 * gathers its crew, contact, quote, invoices and packing slips. The server
 * decides what comes back; sections it withholds (money, edit options) arrive
 * as null and are simply not drawn.
 */

/** A job's status as a mark, with its label rather than the stored value
 * (in_progress reads "In progress"). */
function JobStatusMark({ status }: { status: JobStatus }) {
  return (
    <span className={`adm-status adm-status--job-${status}`}>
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

  const live = (counts.won ?? 0) + (counts.in_progress ?? 0);
  const open = (counts.lead ?? 0) + (counts.quoted ?? 0);
  const list =
    jobs === undefined ? (
      <LoadingState />
    ) : jobs.length === 0 ? (
      <EmptyState title="No jobs yet">
        {canCreate
          ? "Start one with the form, or save a quote request to a customer."
          : "Jobs this account is put on show up here."}
      </EmptyState>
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
        <div className="admin-list admin-list--jobs">
          {shown.map((job) => (
            <button
              key={job._id}
              type="button"
              className="admin-row"
              onClick={() => onOpen(job._id)}
            >
              <span className="admin-row__id">{job.number}</span>
              <span className="admin-row__main">
                <span className="admin-row__title">{job.title}</span>
                <span className="admin-row__meta">
                  {job.businessName}
                  {job.crew.length > 0
                    ? ` · ${job.crew.join(", ")}`
                    : " · No crew"}
                </span>
              </span>
              <JobStatusMark status={job.status} />
            </button>
          ))}
        </div>
      </>
    );

  return (
    <>
      <PageHeader
        title="Jobs"
        meta={
          jobs === undefined || jobs.length === 0
            ? canCreate
              ? "Every job the shop is on."
              : "The jobs this account can see."
            : countOf(jobs.length, "job")
        }
      />
      {jobs !== undefined && jobs.length > 0 ? (
        <StatStrip
          stats={[
            { label: "Won or under way", value: live },
            { label: "Leads and quoted", value: open },
            { label: "All jobs", value: jobs.length },
          ]}
        />
      ) : null}
      {canCreate ? (
        <div className="adm-split adm-split--list">
          <NewJob token={token} onCreated={onOpen} />
          <div className="adm-split__main">{list}</div>
        </div>
      ) : (
        list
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
      className="admin-card adm-split__side"
      aria-labelledby="new-job"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 className="admin-card__title" id="new-job">
        Start a job
      </h2>
      <div className="admin-fields">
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
          block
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

  const back = { label: "All jobs", onClick: onBack };
  if (page === undefined) return <LoadingState rows={4} />;
  if (page === null)
    return (
      <>
        <PageHeader back={back} title="Job" />
        <EmptyState title="That job no longer exists" />
      </>
    );

  const { job, business, manager, quote, can } = page;
  const businessName =
    can.openBusiness && business ? (
      <button
        type="button"
        className="admin-linkish"
        onClick={() => onOpenCustomer(business.customerId)}
      >
        {business.name}
      </button>
    ) : (
      (business?.name ?? "(deleted business)")
    );

  return (
    <>
      <PageHeader
        back={back}
        title={job.title}
        meta={businessName}
        aside={<JobStatusMark status={job.status} />}
      />
      <TitleBlock
        label="Job particulars"
        cells={[
          { label: "Job", value: job.number, mono: true },
          { label: "Manager", value: manager?.name ?? "Not set" },
          {
            label: "Starts",
            value: job.startsAt ? formatDay(job.startsAt) : "Not set",
          },
          {
            label: "Due",
            value: job.dueAt ? formatDay(job.dueAt) : "Not set",
          },
          { label: "PO", value: job.po ?? "None", mono: Boolean(job.po) },
          { label: "Site", value: job.siteAddress ?? "Not set", wide: true },
        ]}
      />

      {/* The contact comes first in the markup so a phone shows who to call
          before the scope and crew; from 1100px the grid puts it beside. */}
      <div className="adm-split">
        <ContactCard
          token={token}
          page={page}
          canEdit={can.edit && !editing}
          onEdit={() => setEditing(true)}
        />
        <div className="adm-split__main">
          {editing && page.contacts ? (
            <EditJob
              key={job.updatedAt}
              token={token}
              job={job}
              contacts={page.contacts}
              onDone={() => setEditing(false)}
            />
          ) : null}

          <section className="admin-card" aria-labelledby="job-scope">
            <h2 className="admin-card__title" id="job-scope">
              Scope of work
            </h2>
            {job.scope ? (
              <p className="admin-quote-desc">{job.scope}</p>
            ) : (
              <p className="admin-note">No scope written down yet.</p>
            )}
          </section>

          <CrewCard token={token} page={page} />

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

          {quote ? (
            <section className="admin-card" aria-labelledby="job-quote">
              <h2 className="admin-card__title" id="job-quote">
                Quote request
              </h2>
              <div className="admin-fields">
                <Field label="Request">{quote.requestId}</Field>
                <Field label="Type">{quote.jobType}</Field>
              </div>
              <p className="admin-quote-desc adm-job-quote">{quote.jobDesc}</p>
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
            </section>
          ) : null}

          {page.contactHistory.length > 0 ? (
            <section className="admin-card" aria-labelledby="job-history">
              <h2 className="admin-card__title" id="job-history">
                Contact history
              </h2>
              <ol className="adm-history">
                {page.contactHistory.map((row) => (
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
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** The side panel: who to call on site, the job's hours, and its edit
 * button. */
function ContactCard({
  token,
  page,
  canEdit,
  onEdit,
}: {
  token: string;
  page: Page;
  canEdit: boolean;
  onEdit: () => void;
}) {
  const c = page.contact;
  return (
    <aside className="adm-split__side admin-card" aria-labelledby="job-contact">
      <h2 className="admin-card__title" id="job-contact">
        Site contact
      </h2>
      {c ? (
        <div className="admin-fields admin-fields--stack">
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
      <JobHours token={token} jobId={page.job._id} />
      {canEdit ? (
        <div className="admin-actions admin-actions--stack">
          <Button variant="secondary" block onClick={onEdit}>
            Edit job
          </Button>
        </div>
      ) : null}
    </aside>
  );
}

function CrewCard({ token, page }: { token: string; page: Page }) {
  const unassign = useMutation(api.jobs.unassign);
  const { crew, pastCrew, can } = page;
  return (
    <section className="admin-card" aria-labelledby="job-crew">
      <h2 className="admin-card__title" id="job-crew">
        Crew
      </h2>
      {crew.length === 0 ? (
        <p className="admin-note">Nobody is on this job.</p>
      ) : (
        <ul className="admin-list admin-list--contacts">
          {crew.map((row) => (
            <li key={row._id} className="admin-row">
              <span className="admin-row__avatar" aria-hidden="true">
                {monogram(row.name)}
              </span>
              <span className="admin-row__main">
                <span className="admin-row__title">{row.name}</span>
                <span className="admin-row__meta">
                  {row.title ? `${row.title} · ` : ""}On since{" "}
                  {formatDay(row.from)}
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
          <h3 className="adm-subhead">Past crew</h3>
          <ol className="adm-history">
            {pastCrew.map((row) => (
              <li key={row._id} className="adm-history__item">
                <span className="adm-history__change">{row.name}</span>
                <span className="adm-history__meta">
                  {formatDay(row.from)} to {row.to ? formatDay(row.to) : "now"}
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </section>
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
      className="adm-assign"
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
      <Button type="submit" variant="secondary" disabled={!userId}>
        <Icon name="plus" /> Assign
      </Button>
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
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());
  return (
    <section className="adm-stack" aria-labelledby="job-invoices">
      <h2 className="adm-section-title" id="job-invoices">
        Invoices
      </h2>
      {invoices.length === 0 ? (
        <EmptyState title="Nothing billed on this job yet" />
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
                  <Money cents={invoice.amounts.totalCents} />
                ) : null}
              </span>
              <StatusMark status={shownStatus(invoice, now)} />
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
    </section>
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
      <span className="admin-row__id">{slip.number}</span>
      <span className="admin-row__main">
        <span className="admin-row__meta">
          Shipped {formatDay(slip.shippedAt)}
          {slip.shippedVia ? ` · ${slip.shippedVia}` : ""}
        </span>
      </span>
      {canOpen ? (
        <Icon name="chevron-right" className="admin-row__chev" />
      ) : null}
    </>
  );
  return (
    <section className="adm-stack" aria-labelledby="job-slips">
      <h2 className="adm-section-title" id="job-slips">
        Packing slips
      </h2>
      {slips.length === 0 ? (
        <EmptyState title="Nothing shipped on this job yet" />
      ) : (
        <div className="admin-list admin-list--slips">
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
    </section>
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
  const [initial] = useState({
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
  const [form, setForm] = useState(initial);
  const [error, setError] = useState("");
  const dates = useDateGate();

  // A date is checked once it is changed. One saved before the rules existed
  // is left alone and not sent, so it cannot block saving the rest of the job.
  const startsChanged = form.startsAt !== initial.startsAt;
  const dueChanged = form.dueAt !== initial.dueAt;
  const startsProblem = startsChanged ? dayProblem(form.startsAt) : null;
  const dueProblem =
    startsChanged || dueChanged
      ? dayProblem(
          form.dueAt,
          form.startsAt && dayProblem(form.startsAt) === null
            ? {
                notBefore: {
                  day: form.startsAt,
                  message:
                    "The due date cannot be before the start date. Pick the start date or later.",
                },
              }
            : {},
        )
      : null;
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  const save = async () => {
    setError("");
    const ready = dates.ready([
      { id: "job-starts", problem: startsProblem },
      { id: "job-due", problem: dueProblem },
    ]);
    if (!ready) return;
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
        // An empty box clears the date; an untouched one is not sent.
        ...(startsChanged
          ? { startsAt: fromDateInputValue(form.startsAt) }
          : {}),
        ...(dueChanged ? { dueAt: fromDateInputValue(form.dueAt) } : {}),
      });
      onDone();
    } catch (e) {
      setError(
        e instanceof ConvexError
          ? String(e.data)
          : e instanceof Error
            ? e.message
            : "The job was not saved.",
      );
    }
  };

  return (
    <form
      className="admin-card"
      aria-labelledby="job-edit"
      // The date boxes carry min and max for the picker. Without this the
      // browser's own bubble would run first and hide the app's message.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 className="admin-card__title" id="job-edit">
        Edit job
      </h2>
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
        <DateField
          id="job-starts"
          label="Starts"
          value={form.startsAt}
          onChange={set("startsAt")}
          problem={startsProblem}
          reveal={dates.attempt}
        />
        <DateField
          id="job-due"
          label="Due"
          value={form.dueAt}
          onChange={set("dueAt")}
          problem={dueProblem}
          reveal={dates.attempt}
        />
      </div>
      <div className="admin-actions">
        <Button type="submit">Save job</Button>
        <Button variant="quiet" onClick={onDone}>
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

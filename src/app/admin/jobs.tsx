"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button, Icon, Input, Select } from "@/components/ds";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { dayProblem } from "../../../convex/lib/dates";
import {
  invoiceStanding,
  quoteStanding,
} from "../../../convex/lib/documentStatus";
import {
  JOB_STATUS_LABELS,
  JOB_STATUSES,
  type JobStatus,
} from "../../../convex/lib/jobStatus";
import type { Permission } from "../../../convex/lib/permissions";
import {
  CustomerFields,
  type CustomerKind,
  contactCheck,
  customerArgs,
  customerChecks,
  EMPTY_CUSTOMER,
  EMPTY_PERSON,
  KindSelect,
  PersonFields,
} from "./customer-form";
import DateField, { useDateGate } from "./date-field";
import { formatDay } from "./figures";
import { focusScreenHeading, useFocusOnOpen } from "./focus";
import { monogram } from "./monogram";
import {
  countOf,
  Email,
  EmptyState,
  LoadingState,
  Money,
  PageHeader,
  StatStrip,
  StatusMark,
  TitleBlock,
} from "./shell";
import { JobHours, ReasonInput, reasonProblem } from "./time-clock";
import { leaveSafely, useUnsavedChanges } from "./unsaved-changes";
import { useWork } from "./use-work";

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
                  {job.customerName}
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
          <div className="adm-split__main">{list}</div>
          <NewJob token={token} onCreated={onOpen} />
        </div>
      ) : (
        list
      )}
    </>
  );
}

/** The choice that opens the boxes for somebody not on file yet. */
const NEW = "new";

/** Starts a job for a customer on file, or saves the customer on the way. */
function NewJob({
  token,
  onCreated,
}: {
  token: string;
  onCreated: (id: Id<"jobs">) => void;
}) {
  const customers = useQuery(api.customers.list, { token });
  const createJob = useMutation(api.jobs.create);
  const createCustomer = useMutation(api.customers.create);
  const addContact = useMutation(api.customers.addContact);
  const [kind, setKind] = useState<CustomerKind>("company");
  const [customerId, setCustomerId] = useState("");
  const [draft, setDraft] = useState(EMPTY_CUSTOMER);
  const [contactId, setContactId] = useState("");
  const [person, setPerson] = useState(EMPTY_PERSON);
  const [title, setTitle] = useState("");
  const { markEdited, startSave } = useUnsavedChanges();
  const { busy, error, run } = useWork();
  const gate = useDateGate();

  const saved = customerId !== "" && customerId !== NEW;
  const contacts = useQuery(
    api.customers.activeContacts,
    saved && kind === "company"
      ? { token, customerId: customerId as Id<"customers"> }
      : "skip",
  );
  const primaryContactId = customers?.find(
    (c) => c._id === customerId,
  )?.primaryContactId;
  // Nobody on file is the same as asking for somebody new.
  const contact =
    contactId || (contacts?.length === 0 ? NEW : (primaryContactId ?? ""));

  const pickCustomer = (next: string) => {
    setCustomerId(next);
    setContactId("");
    setPerson(EMPTY_PERSON);
  };

  const titleProblem = title.trim() === "" ? "Give the job a title." : null;
  const customerMissing =
    customerId !== ""
      ? null
      : kind === "company"
        ? "Pick a company."
        : "Pick a person.";
  const contactMissing =
    saved && kind === "company" && contact === ""
      ? "Pick a point of contact."
      : null;
  const newContact = contactCheck("new-contact", person);
  // Every box shows what it needs once Start job was refused.
  const shown = (problem: string | null) =>
    gate.attempt > 0 ? (problem ?? undefined) : undefined;

  const submit = async () => {
    const ready = gate.ready([
      { id: "new-job-title", problem: titleProblem },
      { id: "new-job-customer", problem: customerMissing },
      { id: "new-job-contact", problem: contactMissing },
      ...(customerId === NEW
        ? customerChecks("new-job-customer", { ...draft, kind })
        : contact === NEW
          ? [newContact]
          : []),
    ]);
    if (!ready) return;
    await run(async () => {
      const finish = startSave();
      let customer = customerId as Id<"customers">;
      let pointOfContact: Id<"contacts"> | undefined;
      if (customerId === NEW) {
        customer = await createCustomer({
          token,
          customer: customerArgs({ ...draft, kind }),
        });
        // Now on file. If the job itself fails, trying again reuses them.
        pickCustomer(customer);
        setDraft(EMPTY_CUSTOMER);
      } else if (contact === NEW) {
        pointOfContact = await addContact({
          token,
          customerId: customer,
          ...person,
        });
        setContactId(pointOfContact);
      } else if (kind === "company") {
        pointOfContact = contact as Id<"contacts">;
      }
      const id = await createJob({
        token,
        customerId: customer,
        primaryContactId: pointOfContact,
        title,
      });
      finish();
      onCreated(id);
    }, "The job was not saved. Try again.");
  };

  return (
    <form
      className="admin-card adm-split__side"
      aria-labelledby="new-job"
      noValidate
      onChange={markEdited}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 className="admin-card__title" id="new-job">
        Start a job
      </h2>
      <div className="admin-fields">
        <Input
          id="new-job-title"
          error={shown(titleProblem)}
          label="Job title"
          hint="What the work is. The crew sees this."
          value={title}
          onChange={setTitle}
          required
        />
      </div>
      <h3 className="adm-subhead">Who is this job for?</h3>
      <div className="admin-fields">
        <KindSelect
          value={kind}
          onChange={(next) => {
            setKind(next);
            pickCustomer("");
          }}
        />
        <Select
          id="new-job-customer"
          required
          error={shown(customerMissing)}
          label={kind === "company" ? "Company" : "Person"}
          placeholder="Pick one, or add new"
          options={[
            {
              value: NEW,
              label:
                kind === "company" ? "Add a new company" : "Add a new person",
            },
            ...(customers ?? [])
              .filter((c) => c.status === "active" && c.kind === kind)
              .map((c) => ({ value: c._id, label: c.name })),
          ]}
          value={customerId}
          onChange={pickCustomer}
        />
        {contacts && contacts.length > 0 ? (
          <Select
            id="new-job-contact"
            required
            error={shown(contactMissing)}
            label="Point of contact"
            placeholder="Pick a contact"
            options={[
              { value: NEW, label: "Add a new contact" },
              ...contacts.map((c) => ({
                value: c._id,
                label: c.title ? `${c.name} · ${c.title}` : c.name,
              })),
            ]}
            value={contact}
            onChange={setContactId}
          />
        ) : null}
      </div>
      {customerId === NEW ? (
        <CustomerFields
          id="new-job-customer"
          reveal={gate.attempt}
          value={{ ...draft, kind }}
          onChange={setDraft}
        />
      ) : contact === NEW ? (
        <PersonFields
          id="new-contact"
          nameProblem={shown(newContact.problem)}
          value={person}
          onChange={setPerson}
        />
      ) : null}
      <div className="admin-actions">
        <Button type="submit" block ariaBusy={busy}>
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

type Page = NonNullable<FunctionReturnType<typeof api.jobs.get>>;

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
  onOpenRequest,
  onOpenQuote,
  onOpenCustomer,
}: {
  token: string;
  id: Id<"jobs">;
  onBack: () => void;
  onOpenInvoice: (id: Id<"invoices">) => void;
  onOpenSlip: (id: Id<"packingSlips">) => void;
  onOpenRequest: (id: Id<"quoteRequests">) => void;
  onOpenQuote: (id: Id<"shopQuotes">) => void;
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

  const { job, customer, manager, request, can } = page;
  const customerName =
    can.openCustomer && customer ? (
      <button
        type="button"
        className="admin-linkish"
        onClick={() => onOpenCustomer(customer._id)}
      >
        {customer.name}
      </button>
    ) : (
      (customer?.name ?? "(deleted customer)")
    );

  return (
    <>
      <PageHeader
        back={back}
        title={job.title}
        meta={customerName}
        aside={<JobStatusMark status={job.status} />}
      />
      <TitleBlock
        label="Job particulars"
        cells={[
          { label: "Job #", value: job.number, mono: true },
          { label: "Manager", value: manager?.name ?? "Not set" },
          {
            label: "Starts",
            value: job.startsAt ? formatDay(job.startsAt) : "Not set",
          },
          {
            label: "Due",
            value: job.dueAt ? formatDay(job.dueAt) : "Not set",
          },
          { label: "Site", value: job.siteAddress ?? "Not set", wide: true },
        ]}
      />

      {/* The contact comes first in the markup so a phone shows who to call
          before the scope and crew; from 1100px the grid puts it beside. */}
      <div className="adm-split">
        <ContactCard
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
              onDone={() => {
                setEditing(false);
                focusScreenHeading();
              }}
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
          <JobHours token={token} jobId={job._id} />

          {page.quotes !== null ? (
            <QuotesSection
              token={token}
              page={page}
              canCreate={can.bill}
              onOpenQuote={onOpenQuote}
            />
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

          {request ? (
            <section className="admin-card" aria-labelledby="job-request">
              <h2 className="admin-card__title" id="job-request">
                Website request
              </h2>
              <div className="admin-fields">
                <Field label="Request">{request.requestId}</Field>
                <Field label="Type">{request.jobType}</Field>
              </div>
              <p className="admin-quote-desc adm-job-quote">
                {request.jobDesc}
              </p>
              {can.openRequest ? (
                <div className="admin-actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onOpenRequest(request._id)}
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

/** The side panel: who to call on site, and the job's edit button. */
function ContactCard({
  page,
  canEdit,
  onEdit,
}: {
  page: Page;
  canEdit: boolean;
  onEdit: () => void;
}) {
  const c = page.contact;
  return (
    <aside className="adm-split__side admin-card" aria-labelledby="job-contact">
      <h2 className="admin-card__title" id="job-contact">
        Point of contact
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
              <a href={`mailto:${c.email}`}>
                <Email address={c.email} />
              </a>
            </Field>
          ) : null}
        </div>
      ) : (
        <p className="admin-note">No contact on file.</p>
      )}
      {canEdit ? (
        <div className="admin-actions admin-actions--stack">
          <Button variant="secondary" block opensOnly onClick={onEdit}>
            Edit job
          </Button>
        </div>
      ) : null}
    </aside>
  );
}

/** The take-off form, of which only one is open at a time. */
const TAKE_OFF = Symbol("take off");
const takeOffForm = (id: Id<"jobAssignments">) => `take-off-form-${id}`;

function CrewCard({ token, page }: { token: string; page: Page }) {
  const unassign = useMutation(api.jobs.unassign);
  // One at a time, form or not, so a failure always has a place to show.
  const { busy, error, setError, run } = useWork();
  // Who that one is, so their failure is not shown as somebody else's.
  const [taking, setTaking] = useState<{
    id: Id<"jobAssignments">;
    name: string;
  } | null>(null);
  // Whose reason is being asked for before they come off.
  const [asking, setAsking] = useState<{
    id: Id<"jobAssignments">;
    name: string;
  } | null>(null);
  const [said, setSaid] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const cancelled = useRef("");
  const { crew, pastCrew, can } = page;

  // After Cancel, the focus goes back to the button once it is there again.
  useEffect(() => {
    if (asking !== null || !cancelled.current) return;
    document
      .getElementById(cancelled.current)
      ?.querySelector("button")
      ?.focus();
    cancelled.current = "";
  }, [asking]);

  // Their row and its button go away, so the focus moves to the heading. A
  // form open for someone else stays, and so does the focus of who types in it.
  const tookOff = useCallback((id: Id<"jobAssignments">, name: string) => {
    setAsking((now) => (now?.id === id ? null : now));
    setSaid(`${name} is off this job.`);
    const form = document.activeElement?.closest("form");
    if (!form || form.id === takeOffForm(id)) heading.current?.focus();
  }, []);
  // Someone else took them off while the form was open.
  const gone = asking && !crew.some((row) => row._id === asking.id);
  useEffect(() => {
    if (gone) tookOff(asking.id, asking.name);
  }, [gone, asking, tookOff]);

  const takeOff = async (row: Page["crew"][number], reason?: string) => {
    if (busy) {
      if (taking && taking.id !== row._id) {
        setSaid(`Still taking ${taking.name} off. Try again in a moment.`);
      }
      return false;
    }
    setSaid("");
    setTaking({ id: row._id, name: row.name });
    const done = await run(
      () => unassign({ token, assignmentId: row._id, reason }),
      `${row.name} was not taken off. Try again.`,
    );
    if (done) tookOff(row._id, row.name);
    else setSaid("");
    return done;
  };

  return (
    <section className="admin-card" aria-labelledby="job-crew">
      <h2
        className="admin-card__title adm-focus-start"
        id="job-crew"
        ref={heading}
        tabIndex={-1}
      >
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
              {row.movable && asking?.id !== row._id ? (
                <span id={`take-off-${row._id}`}>
                  <Button
                    variant="quiet"
                    size="sm"
                    // Not disabled: that would drop the focus, and a failure
                    // has to leave it here to try again.
                    ariaBusy={busy && taking?.id === row._id}
                    ariaLabel={`Take off ${row.name}`}
                    onClick={() => {
                      if (!row.needsReason) {
                        void takeOff(row);
                        return;
                      }
                      // Only one form is open; another one closes here.
                      leaveSafely(
                        () => {
                          setSaid("");
                          if (!busy) setError("");
                          setAsking({ id: row._id, name: row.name });
                        },
                        { only: TAKE_OFF },
                      );
                    }}
                  >
                    Take off
                  </Button>
                </span>
              ) : null}
              {asking?.id === row._id ? (
                <TakeOffReason
                  id={takeOffForm(row._id)}
                  name={row.name}
                  clockedIn={row.needsReason}
                  busy={busy && taking?.id === row._id}
                  error={taking?.id === row._id ? error : ""}
                  onTakeOff={(reason) => takeOff(row, reason)}
                  onCancel={() => {
                    if (taking?.id === row._id) setError("");
                    cancelled.current = `take-off-${row._id}`;
                    setAsking(null);
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <p className={said ? "admin-note" : "admin-sr-only"} role="status">
        {said}
      </p>
      <FailureNote text={asking && asking.id === taking?.id ? "" : error} />
      {can.assign ? (
        <AssignCrew
          token={token}
          jobId={page.job._id}
          onAssigned={(name) => {
            setSaid(`${name} is on this job.`);
            // The form goes away with the last person there is to add.
            heading.current?.focus();
          }}
        />
      ) : null}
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

/** Asked before someone else comes off a job their clock is running on: it
 * moves their time to shop time, and that change says why. */
function TakeOffReason({
  id,
  name,
  clockedIn,
  busy,
  error,
  onTakeOff,
  onCancel,
}: {
  id: string;
  name: string;
  /** Live: they may clock out or switch while the reason is being typed. */
  clockedIn: boolean;
  busy: boolean;
  error: string;
  /** True when it worked. */
  onTakeOff: (reason: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const heading = useFocusOnOpen<HTMLHeadingElement>();
  const { markEdited, startSave } = useUnsavedChanges(TAKE_OFF);
  const gate = useDateGate();
  const [reason, setReason] = useState("");
  // The reason box goes away when they clock out. Whoever was typing in it
  // starts again at the heading, not at the top of the page.
  useEffect(() => {
    if (!clockedIn && document.activeElement === document.body) {
      heading.current?.focus();
    }
  }, [clockedIn, heading]);
  return (
    <form
      id={id}
      className="time-edit"
      aria-labelledby="take-off-title"
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        const problem = clockedIn ? reasonProblem(reason) : null;
        if (!gate.ready([{ id: "take-off-reason", problem }])) return;
        const finishSave = startSave();
        if (await onTakeOff(reason)) finishSave();
      }}
    >
      <h3
        className="adm-subhead adm-focus-start"
        id="take-off-title"
        ref={heading}
        tabIndex={-1}
      >
        Take {name} off this job?
      </h3>
      <p className="admin-note" role="status">
        {clockedIn
          ? `${name} is clocked in to this job. They stay clocked in, but from now on their time counts as shop time.`
          : `${name} is no longer clocked in to this job. Their time does not change, so no reason is needed.`}
      </p>
      {clockedIn ? (
        <ReasonInput
          id="take-off-reason"
          label="Reason"
          example="needed at the shop"
          value={reason}
          onChange={(next) => {
            markEdited();
            setReason(next);
          }}
          reveal={gate.attempt > 0}
        />
      ) : null}
      <div className="admin-actions">
        <Button size="sm" type="submit" ariaBusy={busy}>
          Take off job
        </Button>
        <Button size="sm" variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <FailureNote text={error} />
    </form>
  );
}

function AssignCrew({
  token,
  jobId,
  onAssigned,
}: {
  token: string;
  jobId: Id<"jobs">;
  onAssigned: (name: string) => void;
}) {
  const people = useQuery(api.jobs.assignable, { token, jobId });
  const assign = useMutation(api.jobs.assign);
  const [userId, setUserId] = useState("");
  const { busy, error, run } = useWork();
  const gate = useDateGate();
  if (!people || people.length === 0) return null;
  const picked = people.find((p) => p._id === userId);
  const problem = picked ? null : "Pick a person to add.";
  return (
    <form
      className="adm-assign"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!gate.ready([{ id: "assign-person", problem }]) || !picked) return;
        void run(async () => {
          await assign({ token, jobId, userId: picked._id });
          setUserId("");
          gate.reset();
          onAssigned(picked.name);
        }, "They were not added. Try again.");
      }}
    >
      <Select
        id="assign-person"
        error={gate.attempt > 0 ? (problem ?? undefined) : undefined}
        label="Add to crew"
        placeholder="Pick a person"
        options={people.map((p) => ({
          value: p._id,
          label: p.title ? `${p.name} · ${p.title}` : p.name,
        }))}
        value={userId}
        onChange={setUserId}
      />
      <Button type="submit" variant="secondary" ariaBusy={busy}>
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

function QuotesSection({
  token,
  page,
  canCreate,
  onOpenQuote,
}: {
  token: string;
  page: Page;
  canCreate: boolean;
  onOpenQuote: (id: Id<"shopQuotes">) => void;
}) {
  const create = useMutation(api.shopQuotes.create);
  const { busy, error, run } = useWork();
  const quotes = page.quotes ?? [];
  // Read once per mount: "expired" only has to be right to the day.
  const [now] = useState(() => Date.now());
  return (
    <section className="adm-stack" aria-labelledby="job-quotes">
      <h2 className="adm-section-title" id="job-quotes">
        Quotes
      </h2>
      {quotes.length === 0 ? (
        <EmptyState title="Nothing quoted on this job yet">
          {canCreate ? "Start here if they want a price first." : null}
        </EmptyState>
      ) : (
        <div className="admin-list admin-list--invoices admin-list--inset">
          {quotes.map((quote) => (
            <button
              key={quote._id}
              type="button"
              className="admin-row"
              onClick={() => onOpenQuote(quote._id)}
            >
              <span className="admin-row__id">{quote.number}</span>
              <span className="admin-row__main">
                <span className="admin-row__meta">
                  Valid until {formatDay(quote.validUntil)}
                </span>
              </span>
              <span className="admin-row__amount">
                {quote.amounts ? (
                  <Money cents={quote.amounts.totalCents} />
                ) : null}
              </span>
              <StatusMark status={quoteStanding(quote, now)} />
            </button>
          ))}
        </div>
      )}
      {canCreate ? (
        <div className="admin-actions">
          <Button
            variant="secondary"
            size="sm"
            ariaBusy={busy}
            onClick={() =>
              void run(
                async () =>
                  onOpenQuote(await create({ token, jobId: page.job._id })),
                "The quote was not created. Try again.",
              )
            }
          >
            <Icon name="plus" /> New quote
          </Button>
          <FailureNote text={error} />
        </div>
      ) : null}
    </section>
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
  const { busy, error, run } = useWork();
  const invoices = page.invoices ?? [];
  // A blank invoice here would mean typing the quoted prices a second time.
  const quoted =
    invoices.length === 0 &&
    (page.quotes ?? []).some((quote) => quote.status !== "declined");
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());
  return (
    <section className="adm-stack" aria-labelledby="job-invoices">
      <h2 className="adm-section-title" id="job-invoices">
        Invoices
      </h2>
      {invoices.length === 0 ? (
        <EmptyState title="Nothing billed on this job yet">
          {!canCreate
            ? null
            : quoted
              ? "Already quoted? Open the quote and press Make invoice. The prices and PO copy over."
              : "Make this from the quote, or start a blank one."}
        </EmptyState>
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
              <StatusMark status={invoiceStanding(invoice, now)} />
            </button>
          ))}
        </div>
      )}
      {canCreate ? (
        <div className="admin-actions">
          <Button
            variant="secondary"
            size="sm"
            ariaBusy={busy}
            onClick={() =>
              void run(
                async () =>
                  onOpenInvoice(
                    await create({ token, for: { jobId: page.job._id } }),
                  ),
                "The invoice was not created. Try again.",
              )
            }
          >
            <Icon name="plus" /> New blank invoice
          </Button>
          <FailureNote text={error} />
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
  const { busy, error, run } = useWork();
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
        <EmptyState title="Nothing shipped on this job yet">
          {canCreate && canOpen
            ? "Make this from the invoice when something ships."
            : null}
        </EmptyState>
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
      {canCreate && canOpen ? (
        <div className="admin-actions">
          <Button
            variant="secondary"
            size="sm"
            ariaBusy={busy}
            onClick={() =>
              void run(
                async () =>
                  onOpenSlip(
                    await create({ token, for: { jobId: page.job._id } }),
                  ),
                "The packing slip was not created. Try again.",
              )
            }
          >
            <Icon name="plus" /> New packing slip
          </Button>
          <FailureNote text={error} />
        </div>
      ) : null}
    </section>
  );
}

function FailureNote({ text }: { text: string }) {
  return text ? (
    <p className="admin-gate__error" role="alert">
      {text}
    </p>
  ) : null;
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
    startsAt: job.startsAt ? toDateInputValue(job.startsAt) : "",
    dueAt: job.dueAt ? toDateInputValue(job.dueAt) : "",
  });
  const [form, setForm] = useState(initial);
  const { busy, error, run } = useWork();
  const { markEdited, startSave } = useUnsavedChanges();
  const heading = useFocusOnOpen<HTMLHeadingElement>();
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
  const titleProblem = form.title.trim() === "" ? "A job needs a title." : null;
  const set = (key: keyof typeof form) => (value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    markEdited();
  };

  const save = async () => {
    const ready = dates.ready([
      { id: "job-title", problem: titleProblem },
      { id: "job-starts", problem: startsProblem },
      { id: "job-due", problem: dueProblem },
    ]);
    if (!ready) return;
    await run(async () => {
      const finishSave = startSave();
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
        // An empty box clears the date; an untouched one is not sent.
        ...(startsChanged
          ? { startsAt: fromDateInputValue(form.startsAt) }
          : {}),
        ...(dueChanged ? { dueAt: fromDateInputValue(form.dueAt) } : {}),
      });
      finishSave();
      onDone();
    }, "The job was not saved. Try again.");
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
      <h2
        className="admin-card__title"
        id="job-edit"
        ref={heading}
        tabIndex={-1}
      >
        Edit job
      </h2>
      <div className="admin-grid-2">
        <Input
          id="job-title"
          label="Title"
          value={form.title}
          onChange={set("title")}
          required
          error={dates.attempt > 0 ? (titleProblem ?? undefined) : undefined}
        />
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
          label="Point of contact"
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
        <Button type="submit" ariaBusy={busy}>
          Save job
        </Button>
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

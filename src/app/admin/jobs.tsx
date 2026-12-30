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
import { mailtoHref } from "@/lib/mailto";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { formatPhone, telHref } from "../../../convex/emailTemplates";
import type { Root } from "../../../convex/lib/archiveAll";
import { dayOf, dayProblem } from "../../../convex/lib/dates";
import {
  daysLate,
  invoiceStanding,
  quoteStanding,
} from "../../../convex/lib/documentStatus";
import {
  isJobFinished,
  JOB_STATUS_LABELS,
  JOB_STATUSES,
  type JobStatus,
} from "../../../convex/lib/jobStatus";
import { moneyOn } from "../../../convex/lib/overview";
import type { Permission } from "../../../convex/lib/permissions";
import { HIDDEN_EDITS, listedOn, RootHeader } from "./archive";
import { MoneyBar } from "./charts";
import { SaveNews } from "./clashes";
import { ContactChanges } from "./contact-history";
import {
  CustomerFields,
  type CustomerKind,
  contactCheck,
  customerArgs,
  customerChecks,
  EMPTY_CUSTOMER,
  EMPTY_PERSON,
  isBlankCustomer,
  KindSelect,
  PersonFields,
} from "./customer-form";
import DateField, { useDateGate } from "./date-field";
import { formatDay, formatValidUntil } from "./figures";
import {
  ArchivedOn,
  FilteredList,
  type FilterProps,
  RowMarks,
} from "./filter-bar";
import { closeAndFocus, useFocusOnOpen } from "./focus";
import { ScreenLink } from "./links";
import { type Facts, textOf } from "./list-filters";
import { monogram } from "./monogram";
import { ReasonInput, reasonProblem, TIMESHEET_READERS } from "./reason-form";
import { RecordHistory } from "./record-history";
import {
  type Back,
  Dotted,
  Email,
  EmptyState,
  LoadingState,
  Money,
  RecordGone,
  StatStrip,
  StatusMark,
  TitleBlock,
} from "./shell";
import { JobHours } from "./time-clock";
import {
  leaveSafely,
  sameForm,
  trackSave,
  useHasUnsaved,
  useUnsavedChanges,
} from "./unsaved-changes";
import { SAVED_BEFORE, useBoxes, wereIn } from "./use-boxes";
import { useClearedOnceSaved, useWork } from "./use-work";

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

type JobRow = FunctionReturnType<typeof api.jobs.list>[number];

const jobFacts = (job: JobRow & { late?: number }): Omit<Facts, "row"> => ({
  text: textOf([
    job.number,
    job.title,
    job.customerName,
    job.managerName,
    job.siteAddress,
    ...job.crew,
  ]),
  status: job.status,
  customer: job.customerId,
  day: job.dueAt === null ? undefined : dayOf(job.dueAt),
  due: isJobFinished(job.status) ? null : job.dueAt,
  late: job.late,
  name: job.customerName,
  archived: job.archived,
});

export function JobList({
  token,
  permissions,
  onOpen,
  ...filtering
}: FilterProps & {
  token: string;
  permissions: readonly Permission[];
  onOpen: (id: Id<"jobs">) => void;
}) {
  const jobs = useQuery(api.jobs.list, { token });
  // The form picks from the customers, which the server refuses, and the screen
  // with them, to someone without `businesses.read`.
  const canCreate =
    permissions.includes("jobs.write") &&
    permissions.includes("businesses.read");
  // Read once per mount: due dates only have to be right to the day.
  const [now] = useState(() => Date.now());
  const rows = useMemo(
    () =>
      jobs?.map((job) => ({
        ...job,
        late:
          job.dueAt === null || isJobFinished(job.status)
            ? undefined
            : Math.max(0, daysLate(job.dueAt, now)),
      })),
    [jobs, now],
  );

  const live = (jobs ?? []).filter((job) => !job.archived);
  const count = (...statuses: JobStatus[]) =>
    live.filter((job) => statuses.includes(job.status)).length;

  return (
    <FilteredList
      {...filtering}
      rows={rows}
      facts={jobFacts}
      meta={
        jobs?.length === 0
          ? canCreate
            ? "Every job the shop is on."
            : "The jobs this account can see."
          : undefined
      }
      stats={
        jobs?.length ? (
          <StatStrip
            stats={[
              {
                label: "Won or under way",
                value: count("won", "in_progress"),
              },
              {
                label: "Leads and quoted",
                value: count("lead", "quoted"),
              },
            ]}
          />
        ) : null
      }
      side={canCreate ? <NewJob token={token} onCreated={onOpen} /> : null}
      empty={
        <EmptyState title="No jobs yet">
          {canCreate
            ? "Start one with the form, or save a quote request to a customer."
            : permissions.includes("jobs.read.all")
              ? "Jobs show up here once one is started."
              : "Jobs this account is put on show up here."}
        </EmptyState>
      }
    >
      {(shown) => (
        <div className="admin-list admin-list--jobs">
          {shown.map((job) => (
            <ScreenLink
              key={job._id}
              to={{ name: "job", id: job._id }}
              className="admin-row"
              onOpen={() => onOpen(job._id)}
            >
              <span className="admin-row__id">{job.number}</span>
              <span className="admin-row__main">
                <span className="admin-row__title">{job.title}</span>
                <span className="admin-row__meta">
                  <Dotted
                    parts={[
                      job.customerName,
                      job.crew.length > 0 ? job.crew.join(", ") : "No crew",
                    ]}
                  />
                </span>
                <ArchivedOn away={job.putAway} />
              </span>
              <RowMarks archived={job.archived}>
                <JobStatusMark status={job.status} />
              </RowMarks>
            </ScreenLink>
          ))}
        </div>
      )}
    </FilteredList>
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
  const { markEdited, sendEdits } = useUnsavedChanges({
    same:
      customerId === "" &&
      title.trim() === "" &&
      isBlankCustomer(draft) &&
      sameForm(person, EMPTY_PERSON),
  });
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
    const create = async () => {
      let customer = customerId as Id<"customers">;
      let pointOfContact: Id<"contacts"> | undefined;
      if (customerId === NEW) {
        customer = await trackSave(() =>
          createCustomer({ token, customer: customerArgs({ ...draft, kind }) }),
        );
        // Now on file. If the job itself fails, trying again reuses them.
        pickCustomer(customer);
        setDraft(EMPTY_CUSTOMER);
      } else if (contact === NEW) {
        pointOfContact = await trackSave(() =>
          addContact({ token, customerId: customer, ...person }),
        );
        setContactId(pointOfContact);
      } else if (kind === "company") {
        pointOfContact = contact as Id<"contacts">;
      }
      return await createJob({
        token,
        customerId: customer,
        primaryContactId: pointOfContact,
        title,
      });
    };
    await run(
      async () => onCreated(await sendEdits(create)),
      "The job was not saved. Try again.",
    );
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
  canArchive,
  back,
  onOpenInvoice,
  onOpenSlip,
  onOpenRequest,
  onOpenQuote,
  onOpenProposal,
  onOpenCustomer,
  onArchive,
  onOpenRoot,
}: {
  token: string;
  id: Id<"jobs">;
  canArchive: boolean;
  back: Back;
  onOpenInvoice: (id: Id<"invoices">) => void;
  onOpenSlip: (id: Id<"packingSlips">) => void;
  onOpenRequest: (id: Id<"quoteRequests">) => void;
  onOpenQuote: (id: Id<"shopQuotes">) => void;
  onOpenProposal: (id: Id<"shopQuotes">) => void;
  onOpenCustomer: (id: Id<"customers">) => void;
  onArchive: () => void;
  onOpenRoot: (root: Root) => void;
}) {
  const loaded = useQuery(api.jobs.get, { token, id });
  const [editing, setEditing] = useState(false);
  // Counts the times the edit form was started over with the newest details.
  const [fresh, setFresh] = useState(0);
  const unsaved = useHasUnsaved();

  const archived = loaded?.job.archivedAt !== undefined;
  const page = loaded && archived ? readOnly(loaded) : loaded;
  if (page === undefined) return <LoadingState rows={4} />;
  if (page === null) return <RecordGone noun="job" back={back} />;

  const { job, customer, manager, request, can } = page;
  const customerName =
    can.openCustomer && customer ? (
      <ScreenLink
        className="admin-linkish"
        to={{ name: "customer", id: customer._id }}
        onOpen={() => onOpenCustomer(customer._id)}
      >
        {customer.name}
      </ScreenLink>
    ) : (
      (customer?.name ?? "(deleted customer)")
    );

  return (
    <>
      <RootHeader
        token={token}
        root={{ kind: "job", id }}
        archived={archived}
        canArchive={canArchive}
        archivedNote={`It is off the lists and totals, and nobody can clock in to it.${unsaved ? HIDDEN_EDITS : ""}`}
        onArchive={onArchive}
        onOpenRoot={onOpenRoot}
        back={back}
        title={job.title}
        meta={customerName}
        status={
          <>
            {archived ? (
              <StatusMark status="archived" />
            ) : (
              <JobStatusMark status={job.status} />
            )}
            {can.edit && !editing ? (
              <span id="edit-job">
                <Button
                  variant="secondary"
                  size="sm"
                  harmless
                  onClick={() => setEditing(true)}
                >
                  Edit job
                </Button>
              </span>
            ) : null}
          </>
        }
      />
      <TitleBlock
        label="Job particulars"
        cells={[
          { label: "Job #", value: job.number, mono: true },
          { label: "Manager", value: manager?.name ?? "Not set", wide: true },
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
        <ContactCard page={page} />
        <div className="adm-split__main">
          {/* Stays, out of sight, when somebody else archives the job, so what
              was typed is there again once it is restored. */}
          {editing && page.contacts ? (
            <div className={archived ? "" : "adm-forms"} hidden={archived}>
              <EditJob
                key={fresh}
                token={token}
                job={job}
                contacts={page.contacts}
                onReload={() => setFresh((n) => n + 1)}
                onDone={() =>
                  closeAndFocus(() => setEditing(false), "edit-job")
                }
              />
            </div>
          ) : null}

          <JobMoney
            quotes={page.quotes}
            proposals={page.proposals}
            invoices={page.invoices}
          />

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

          {page.quotes ? (
            <QuotesSection
              kind="quote"
              token={token}
              job={job._id}
              quotes={page.quotes}
              canCreate={can.bill}
              onOpen={onOpenQuote}
            />
          ) : null}
          {page.proposals ? (
            <QuotesSection
              kind="proposal"
              token={token}
              job={job._id}
              quotes={page.proposals}
              canCreate={can.bill}
              onOpen={onOpenProposal}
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
          {listedOn(archived, page.packingSlips) ? (
            <SlipsSection
              token={token}
              page={page}
              canCreate={can.edit}
              canOpen={can.openSlips}
              onOpenSlip={onOpenSlip}
            />
          ) : null}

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
                  <ScreenLink
                    className="admin-linkish"
                    to={{ name: "request", id: request._id }}
                    onOpen={() => onOpenRequest(request._id)}
                  >
                    Open request
                  </ScreenLink>
                </div>
              ) : null}
            </section>
          ) : null}

          {page.contactHistory.length > 0 ? (
            <section className="admin-card" aria-labelledby="job-history">
              <h2 className="admin-card__title" id="job-history">
                Contact history
              </h2>
              <ContactChanges rows={page.contactHistory} />
            </section>
          ) : null}

          <RecordHistory
            token={token}
            record={{ kind: "job", id: page.job._id }}
          />
        </div>
      </div>
    </>
  );
}

/** An archived job: it can be read, and nothing on it can be changed. */
function readOnly(page: Page): Page {
  return {
    ...page,
    can: { ...page.can, edit: false, assign: false, bill: false },
    crew: page.crew.map((row) => ({ ...row, movable: false })),
    quotes: listedOn(true, page.quotes),
    proposals: listedOn(true, page.proposals),
    invoices: listedOn(true, page.invoices),
  };
}

/** The side panel: who to call on site. */
function ContactCard({ page }: { page: Page }) {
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
              <a href={telHref(c.phone)}>{formatPhone(c.phone)}</a>
            ) : (
              "None on file"
            )}
          </Field>
          {c.email ? (
            <Field label="Email">
              <a href={mailtoHref(c.email)}>
                <Email address={c.email} />
              </a>
            </Field>
          ) : null}
        </div>
      ) : (
        <p className="admin-note">No contact on file.</p>
      )}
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
                // Out of sight on an archived job, like the job's own form.
                <div
                  className="adm-take-off"
                  hidden={page.job.archivedAt !== undefined}
                >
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
                </div>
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
  const gate = useDateGate();
  const [reason, setReason] = useState("");
  const { markEdited, sendEdits, leaveForm } = useUnsavedChanges({
    id: TAKE_OFF,
    same: reason.trim() === "",
  });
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
        await sendEdits(() => onTakeOff(reason));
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
          value={reason}
          onChange={(next) => {
            markEdited();
            setReason(next);
          }}
          attempt={gate.attempt}
          hint={`For example: needed at the shop. ${TIMESHEET_READERS}`}
        />
      ) : null}
      <div className="admin-actions">
        <Button size="sm" type="submit" ariaBusy={busy}>
          Take off job
        </Button>
        <Button
          size="sm"
          variant="quiet"
          ariaDisabled={busy}
          onClick={() => {
            // While it saves there is nothing left to cancel.
            if (!busy) leaveForm(onCancel);
          }}
        >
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
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: userId === "",
  });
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
          await sendEdits(() => assign({ token, jobId, userId: picked._id }));
          // Unless another person was picked meanwhile.
          setUserId((now) => (now === picked._id ? "" : now));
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
        onChange={(next) => {
          setUserId(next);
          markEdited();
        }}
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

/** How far the money is on what the customer agreed to. */
function JobMoney({
  quotes,
  proposals,
  invoices,
}: Pick<Page, "quotes" | "proposals" | "invoices">) {
  if (!quotes || !proposals || !invoices) return null;
  const offers = [...quotes, ...proposals];
  if (offers.length + invoices.length === 0) return null;
  const agreedCents = offers
    .filter((quote) => quote.status === "accepted")
    .reduce((sum, { amounts }) => sum + (amounts?.totalCents ?? 0), 0);
  return (
    <MoneyBar
      money={moneyOn(
        agreedCents,
        invoices.flatMap(({ amounts, ...invoice }) =>
          amounts ? [{ ...invoice, totals: amounts }] : [],
        ),
      )}
      agreed="Quoted"
      over="Over the quote"
    />
  );
}

const QUOTE_SECTIONS = {
  quote: {
    title: "Quotes",
    empty: "Nothing quoted on this job yet",
    when: "Start here if they want a price first.",
  },
  proposal: {
    title: "Proposals",
    empty: "No proposal for this job yet",
    when: "For a big job that is paid in steps.",
  },
};

function QuotesSection({
  kind,
  token,
  job,
  quotes,
  canCreate,
  onOpen,
}: {
  kind: "quote" | "proposal";
  token: string;
  job: Id<"jobs">;
  quotes: NonNullable<Page["quotes"]>;
  canCreate: boolean;
  onOpen: (id: Id<"shopQuotes">) => void;
}) {
  const create = useMutation(
    kind === "quote" ? api.shopQuotes.create : api.shopQuotes.createProposal,
  );
  const { busy, error, run } = useWork();
  const { title, empty, when } = QUOTE_SECTIONS[kind];
  // Read once per mount: "expired" only has to be right to the day.
  const [now] = useState(() => Date.now());
  return (
    <section className="adm-stack" aria-labelledby={`job-${kind}s`}>
      <h2 className="adm-section-title" id={`job-${kind}s`}>
        {title}
      </h2>
      {quotes.length === 0 ? (
        <EmptyState title={empty}>{canCreate ? when : null}</EmptyState>
      ) : (
        <div className="admin-list admin-list--invoices admin-list--inset">
          {quotes.map((quote) => (
            <ScreenLink
              key={quote._id}
              to={{ name: kind, id: quote._id }}
              className="admin-row"
              onOpen={() => onOpen(quote._id)}
            >
              <span className="admin-row__id">{quote.number}</span>
              <span className="admin-row__main">
                <span className="admin-row__meta">
                  {formatValidUntil(quote.validUntil)}
                </span>
              </span>
              <span className="admin-row__amount">
                {quote.amounts ? (
                  <Money cents={quote.amounts.totalCents} />
                ) : null}
              </span>
              <StatusMark status={quoteStanding(quote, now)} />
            </ScreenLink>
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
                async () => onOpen(await create({ token, jobId: job })),
                `The ${kind} was not created. Try again.`,
              )
            }
          >
            <Icon name="plus" /> New {kind}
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
  const isLive = ({ status }: { status: string }) => status !== "declined";
  const billFrom = (page.quotes ?? []).some(isLive)
    ? "Already quoted? Open the quote and press Make invoice. The prices and PO copy over."
    : (page.proposals ?? []).some(isLive)
      ? "Have a proposal? Once it is accepted, open it and press Invoice this on a milestone. The price and PO copy over."
      : "Make this from the quote, or start a blank one.";
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());
  return (
    <section className="adm-stack" aria-labelledby="job-invoices">
      <h2 className="adm-section-title" id="job-invoices">
        Invoices
      </h2>
      {invoices.length === 0 ? (
        <EmptyState title="Nothing billed on this job yet">
          {canCreate ? billFrom : null}
        </EmptyState>
      ) : (
        <div className="admin-list admin-list--invoices admin-list--inset">
          {invoices.map((invoice) => (
            <ScreenLink
              key={invoice._id}
              to={{ name: "invoice", id: invoice._id }}
              className="admin-row"
              onOpen={() => onOpenInvoice(invoice._id)}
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
            </ScreenLink>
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
              <ScreenLink
                key={slip._id}
                to={{ name: "slip", id: slip._id }}
                className="admin-row"
                onOpen={() => onOpenSlip(slip._id)}
              >
                {row(slip)}
              </ScreenLink>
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

/** What the edit form holds for a job as it is saved now. */
const jobForm = (job: Doc<"jobs">) => ({
  title: job.title,
  scope: job.scope ?? "",
  status: job.status as string,
  managerId: (job.managerId ?? "") as string,
  primaryContactId: (job.primaryContactId ?? "") as string,
  siteAddress: job.siteAddress ?? "",
  startsAt: job.startsAt ? toDateInputValue(job.startsAt) : "",
  dueAt: job.dueAt ? toDateInputValue(job.dueAt) : "",
});

function EditJob({
  token,
  job,
  contacts,
  onReload,
  onDone,
}: {
  token: string;
  job: Doc<"jobs">;
  contacts: { _id: Id<"contacts">; name: string }[];
  /** Starts the form over with what is saved now. */
  onReload: () => void;
  onDone: () => void;
}) {
  const managers = useQuery(api.jobs.managerOptions, { token });
  const update = useMutation(api.jobs.update);
  const stored = jobForm(job);
  const {
    form,
    edits,
    set: setBox,
    save: saveBoxes,
    leaveForm,
    clashes,
    noteId,
    describedBy,
    elsewhere,
    saved,
  } = useBoxes(stored);
  const { busy, error, setError, run } = useWork();
  useClearedOnceSaved(saved, setError);
  const [said, setSaid] = useState("");
  const heading = useFocusOnOpen<HTMLHeadingElement>();
  const dates = useDateGate();

  // A date is checked once it is changed. One saved before the rules existed
  // is left alone and not sent, so it cannot block saving the rest of the job.
  const changed = (key: keyof typeof form) => edits[key] !== undefined;
  const startsChanged = changed("startsAt");
  const dueChanged = changed("dueAt");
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
    setBox(key, value);
    setSaid("");
  };

  const save = async () => {
    const ready = dates.ready([
      { id: "job-title", problem: titleProblem },
      { id: "job-starts", problem: startsProblem },
      { id: "job-due", problem: dueProblem },
    ]);
    if (!ready) return;
    await run(async () => {
      const all = await saveBoxes(() =>
        update({
          token,
          id: job._id,
          // An untouched box is not sent, so it cannot undo what somebody else
          // saved meanwhile. An empty one clears what was there.
          ...(changed("title") ? { title: form.title } : {}),
          ...(changed("scope") ? { scope: form.scope } : {}),
          ...(changed("status") ? { status: form.status as JobStatus } : {}),
          ...(changed("managerId")
            ? { managerId: (form.managerId as Id<"adminUsers">) || null }
            : {}),
          ...(changed("primaryContactId") && form.primaryContactId
            ? { primaryContactId: form.primaryContactId as Id<"contacts"> }
            : {}),
          ...(changed("siteAddress") ? { siteAddress: form.siteAddress } : {}),
          ...(startsChanged
            ? { startsAt: fromDateInputValue(form.startsAt) }
            : {}),
          ...(dueChanged ? { dueAt: fromDateInputValue(form.dueAt) } : {}),
          were: wereIn(job, Object.keys(edits) as (keyof typeof edits)[]),
        }),
      );
      if (all) onDone();
      else setSaid(SAVED_BEFORE);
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
      <div className="adm-form-news" role="status">
        {elsewhere ? (
          <p className="admin-note">
            This job changed while you were editing it. The boxes you did not
            edit show the new details, and saving changes only the ones you did.{" "}
            <button type="button" className="admin-linkish" onClick={onReload}>
              Drop my edits
            </button>
          </p>
        ) : null}
      </div>
      <div className="admin-grid-2">
        <Input
          id="job-title"
          label="Title"
          value={form.title}
          onChange={set("title")}
          describedBy={describedBy("title")}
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
          describedBy={describedBy("status")}
        />
        <Select
          label="Manager"
          options={[
            { value: "", label: "Not set" },
            ...(managers ?? []).map((m) => ({ value: m._id, label: m.name })),
          ]}
          value={form.managerId}
          onChange={set("managerId")}
          describedBy={describedBy("managerId")}
        />
        <Select
          label="Point of contact"
          placeholder="Pick a contact"
          options={contacts.map((c) => ({ value: c._id, label: c.name }))}
          value={form.primaryContactId}
          onChange={set("primaryContactId")}
          describedBy={describedBy("primaryContactId")}
        />
        <Input
          label="Site address"
          value={form.siteAddress}
          onChange={set("siteAddress")}
          describedBy={describedBy("siteAddress")}
        />
        <Input
          label="Scope of work"
          multiline
          rows={4}
          value={form.scope}
          onChange={set("scope")}
          describedBy={describedBy("scope")}
        />
        <DateField
          id="job-starts"
          label="Starts"
          value={form.startsAt}
          onChange={set("startsAt")}
          describedBy={describedBy("startsAt")}
          problem={startsProblem}
          reveal={dates.attempt}
        />
        <DateField
          id="job-due"
          label="Due"
          value={form.dueAt}
          onChange={set("dueAt")}
          describedBy={describedBy("dueAt")}
          problem={dueProblem}
          reveal={dates.attempt}
        />
      </div>
      <SaveNews
        error={error}
        noteId={noteId}
        clashes={clashes}
        stored={stored}
        names={{
          title: "Title",
          scope: "Scope of work",
          status: "Status",
          managerId: "Manager",
          primaryContactId: "Point of contact",
          siteAddress: "Site address",
          startsAt: "Starts",
          dueAt: "Due",
        }}
        say={{
          status: (status) => JOB_STATUS_LABELS[status as JobStatus],
          managerId: (id) =>
            id
              ? (managers?.find((m) => m._id === id)?.name ?? "someone else")
              : "nobody",
          primaryContactId: (id) =>
            contacts.find((c) => c._id === id)?.name ?? "someone else",
        }}
      />
      <div className="admin-actions">
        <Button type="submit" ariaBusy={busy}>
          {busy ? "Saving…" : "Save job"}
        </Button>
        <Button
          variant="quiet"
          ariaDisabled={busy}
          onClick={() => {
            // While it saves there is nothing left to cancel.
            if (!busy) leaveForm(onDone);
          }}
        >
          Cancel
        </Button>
      </div>
      <div role="status" className="admin-live">
        {said ? <p className="admin-note">{said}</p> : null}
      </div>
    </form>
  );
}

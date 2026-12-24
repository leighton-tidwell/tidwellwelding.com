"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Button, Checkbox, Icon, Input } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { formatPhone } from "../../../convex/emailTemplates";
import {
  invoiceStanding,
  isBilled,
  quoteStanding,
} from "../../../convex/lib/documentStatus";
import { JOB_STATUS_LABELS } from "../../../convex/lib/jobStatus";
import { owedOn } from "../../../convex/lib/overview";
import type { Reason } from "../../../convex/lib/reason";
import { ClosedNotice, useReopened } from "./archive";
import { recheckQuestions, useAskWhy } from "./ask";
import { SaveNews } from "./clashes";
import { ContactChanges } from "./contact-history";
import {
  CustomerFields,
  contactCheck,
  customerArgs,
  customerChecks,
  EMPTY_CUSTOMER,
  EMPTY_PERSON,
  isBlankCustomer,
  KindSelect,
  PersonFields,
} from "./customer-form";
import { useDateGate } from "./date-field";
import { formatDay } from "./figures";
import { FilteredList, type FilterProps, RowMarks } from "./filter-bar";
import { closeAndFocus, useFocusOnOpen } from "./focus";
import { ScreenLink, type View } from "./links";
import { type Facts, phoneText, textOf } from "./list-filters";
import { monogram } from "./monogram";
import { invoicesOf } from "./overview-links";
import { RecordHistory } from "./record-history";
import {
  countOf,
  Dotted,
  Email,
  EmptyState,
  LoadingState,
  Money,
  PageHeader,
  RecordGone,
  StatStrip,
  StatusMark,
  TitleBlock,
} from "./shell";
import {
  changedSince,
  leaveSafely,
  sameForm,
  useUnsavedChanges,
} from "./unsaved-changes";
import { SAVED_BEFORE, useBoxes, wereIn } from "./use-boxes";
import { useClearedOnceSaved, useWork } from "./use-work";

/* ----------------------------------------------------------------- list --- */

type CustomerRow = FunctionReturnType<typeof api.customers.list>[number] & {
  /** What they owe, in a word. Undefined for who may not see money. */
  balance?: "overdue" | "owes" | "clear";
};

/** Whether they are behind goes by the bill that was due first. */
function balanceOf(
  owed: CustomerRow["owed"],
  now: number,
): CustomerRow["balance"] {
  if (owed === null) return undefined;
  if (owed.cents <= 0) return "clear";
  const dueAt = owed.firstDueAt ?? undefined;
  return invoiceStanding({ status: "sent", dueAt }, now) === "overdue"
    ? "overdue"
    : "owes";
}

const customerFacts = (customer: CustomerRow): Omit<Facts, "row"> => ({
  text: textOf([
    customer.name,
    customer.contactName,
    phoneText(customer.phone),
    customer.email,
    customer.address,
  ]),
  status: customer.balance,
  name: customer.name,
  cents: customer.owed?.cents,
  archived: customer.status === "archived",
});

export function CustomerList({
  token,
  canAdd,
  onOpen,
  ...filtering
}: FilterProps & {
  token: string;
  canAdd: boolean;
  onOpen: (id: Id<"customers">) => void;
}) {
  const customers = useQuery(api.customers.list, { token });
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());
  const rows = useMemo(
    () =>
      customers?.map(
        (customer): CustomerRow => ({
          ...customer,
          balance: balanceOf(customer.owed, now),
        }),
      ),
    [customers, now],
  );

  return (
    <FilteredList
      {...filtering}
      rows={rows}
      facts={customerFacts}
      meta={
        customers?.length === 0 ? "Everyone the shop works for." : undefined
      }
      side={canAdd ? <NewCustomer token={token} onCreated={onOpen} /> : null}
      empty={
        <EmptyState title="No customers saved yet">
          {canAdd
            ? "Add one with the form, or save one straight from a quote request."
            : "Customers appear here once someone with edit access adds them."}
        </EmptyState>
      }
    >
      {(shown) => (
        <div className="admin-list admin-list--customers">
          {shown.map((customer) => (
            <ScreenLink
              key={customer._id}
              to={{ name: "customer", id: customer._id }}
              className="admin-row"
              onOpen={() => onOpen(customer._id)}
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
                    customer.phone && formatPhone(customer.phone),
                  ]
                    .filter(Boolean)
                    .join(" · ") || "No contact details"}
                </span>
              </span>
              <RowMarks archived={customer.status === "archived"}>
                {customer.owed && customer.owed.cents > 0 ? (
                  <span className="admin-row__amount">
                    Owes <Money cents={customer.owed.cents} />
                  </span>
                ) : null}
                {customer.balance === "overdue" ? (
                  <StatusMark status="overdue" />
                ) : null}
              </RowMarks>
              <Icon name="chevron-right" className="admin-row__chev" />
            </ScreenLink>
          ))}
        </div>
      )}
    </FilteredList>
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
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: isBlankCustomer(draft),
  });
  const { busy, error, run } = useWork();
  const gate = useDateGate();

  const submit = async () => {
    if (!gate.ready(customerChecks("new-customer", draft))) return;
    await run(async () => {
      const id = await sendEdits(() =>
        create({ token, customer: customerArgs(draft) }),
      );
      onCreated(id);
    }, "The customer was not saved. Try again.");
  };

  return (
    <form
      className="admin-card adm-split__side"
      aria-labelledby="new-customer"
      noValidate
      onChange={markEdited}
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
      <CustomerFields
        id="new-customer"
        reveal={gate.attempt}
        value={draft}
        onChange={setDraft}
      />
      <div className="admin-actions">
        <Button type="submit" block ariaBusy={busy}>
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
  onOpenProposal,
  onOpenInvoice,
  onOpenSlip,
  onOpenInvoices,
}: {
  token: string;
  id: Id<"customers">;
  canEdit: boolean;
  onBack: () => void;
  onOpenJob: (id: Id<"jobs">) => void;
  onOpenQuote: (id: Id<"shopQuotes">) => void;
  onOpenProposal: (id: Id<"shopQuotes">) => void;
  onOpenInvoice: (id: Id<"invoices">) => void;
  onOpenSlip: (id: Id<"packingSlips">) => void;
  onOpenInvoices: (filtered: View) => void;
}) {
  const page = useQuery(api.customers.get, { token, id });
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());
  const back = {
    label: "All customers",
    to: { name: "customers" as const },
    onOpen: onBack,
  };
  if (page === undefined) return <LoadingState rows={4} />;
  if (page === null) return <RecordGone noun="customer" back={back} />;

  const { customer, contacts, history, billedCents } = page;
  const company = customer.kind === "company";
  const primary = contacts.find((c) => c._id === customer.primaryContactId);
  const email = primary?.email || customer.email;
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
            to: { name: "job", id: job._id },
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
            to: { name: "quote", id: quote._id },
            open: () => onOpenQuote(quote._id),
          }))}
        />
      ) : null}

      {page.proposals ? (
        <Records
          id="customer-proposals"
          title="Proposals"
          empty="No proposals for this customer yet"
          kind="invoices"
          rows={page.proposals.map((proposal) => ({
            key: proposal._id,
            number: proposal.number,
            meta: `Issued ${formatDay(proposal.issuedAt)}`,
            cents: proposal.amounts?.totalCents,
            end: <StatusMark status={quoteStanding(proposal, now)} />,
            to: { name: "proposal", id: proposal._id },
            open: () => onOpenProposal(proposal._id),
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
            cents: invoice.amounts?.totalCents,
            end: <StatusMark status={invoiceStanding(invoice, now)} />,
            to: { name: "invoice", id: invoice._id },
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
            to: { name: "slip", id: slip._id },
            open: () => onOpenSlip(slip._id),
          }))}
        />
      ) : null}

      {company ? (
        <section className="admin-card" aria-labelledby="customer-history">
          <h2 className="admin-card__title" id="customer-history">
            Contact history
          </h2>
          {history.length === 0 ? (
            <p className="admin-note">No changes yet.</p>
          ) : (
            <ContactChanges
              rows={history.map((row) => ({
                ...row,
                ...(row.purpose === "invoice"
                  ? { about: "Gets the invoices", none: "each job's contact" }
                  : {
                      about:
                        row.subjectType === "job"
                          ? `Contact on ${row.jobNumber ?? "a job"}`
                          : "Primary contact",
                    }),
              }))}
            />
          )}
        </section>
      ) : null}

      <RecordHistory
        token={token}
        record={{ kind: "customer", id: customer._id }}
      />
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
      />
      <ArchivedNotice
        archived={customer.status === "archived"}
        canEdit={canEdit}
      />
      {page.invoices && billedCents !== null ? (
        <CustomerMoney
          customer={customer._id}
          invoices={page.invoices}
          billedCents={billedCents}
          now={now}
          onOpen={onOpenInvoices}
        />
      ) : null}
      <TitleBlock
        label="Customer particulars"
        cells={[
          { label: "Status", value: <StatusMark status={customer.status} /> },
          {
            label: "Phone",
            value: formatPhone(primary?.phone || customer.phone || "None"),
          },
          {
            label: "Email",
            value: email ? <Email address={email} /> : "None",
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
          <DetailsCard token={token} customer={customer} />
        </div>
      ) : (
        <div className="adm-stack">{main}</div>
      )}
    </>
  );
}

/** What they owe, how much of it is late and what they were billed. Each figure
 * opens the invoices it adds up. */
function CustomerMoney({
  customer,
  invoices,
  billedCents,
  now,
  onOpen,
}: {
  customer: Id<"customers">;
  invoices: NonNullable<Page["invoices"]>;
  billedCents: number;
  now: number;
  onOpen: (filtered: View) => void;
}) {
  const sent = invoices.filter(({ status }) => status === "sent");
  const late = sent.filter((one) => invoiceStanding(one, now) === "overdue");
  const billed = invoices.filter(({ status }) => isBilled(status));
  const balance = (rows: typeof invoices) =>
    rows.reduce(
      (sum, { status, amounts }) =>
        sum + (amounts ? owedOn({ status, totals: amounts }) : 0),
      0,
    );
  const figure = (cents: number, count: number, status: string[]) => {
    if (count === 0) return <Money cents={cents} />;
    const to = invoicesOf(customer, status);
    return (
      <ScreenLink className="adm-figure-link" to={to} onOpen={() => onOpen(to)}>
        <Money cents={cents} />{" "}
        <span className="adm-figure-link__count">
          {countOf(count, "invoice")}
        </span>
      </ScreenLink>
    );
  };
  return (
    <StatStrip
      stats={[
        {
          label: "Owes",
          value: figure(balance(sent), sent.length, ["sent", "overdue"]),
        },
        {
          label: "Overdue",
          value: figure(balance(late), late.length, ["overdue"]),
          tone: balance(late) > 0 ? "accent" : undefined,
        },
        {
          label: "Billed so far",
          value: figure(billedCents, billed.length, [
            "sent",
            "overdue",
            "paid",
          ]),
        },
      ]}
    />
  );
}

/** Unlike other archived records, a customer can still be edited. */
function ArchivedNotice({
  archived,
  canEdit,
}: {
  archived: boolean;
  canEdit: boolean;
}) {
  const [restored] = useReopened(archived);
  const wayBack = canEdit
    ? "Its details can still be changed. To use it again, press Restore at the bottom of Details."
    : "Ask someone who can edit it to restore it.";
  return (
    <ClosedNotice closed={archived}>
      {archived
        ? `This customer is archived. It is off the list and can't be picked for anything new. Jobs it already has can still be quoted and billed. ${wayBack}`
        : restored
          ? "This customer is restored."
          : null}
    </ClosedNotice>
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
    to: View;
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
            <ScreenLink
              key={row.key}
              to={row.to}
              className="admin-row"
              onOpen={row.open}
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
            </ScreenLink>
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
  const stored = {
    name: customer.name,
    address: customer.address ?? "",
    email: customer.email ?? "",
    phone: formatPhone(customer.phone ?? ""),
    notes: customer.notes ?? "",
  };
  const {
    form,
    set: setBox,
    save: saveBoxes,
    clashes,
    noteId,
    describedBy,
    saved,
  } = useBoxes(stored);
  const { busy, error, setError, run } = useWork();
  useClearedOnceSaved(saved, setError);
  const askWhy = useAskWhy();
  const gate = useDateGate();
  const [said, setSaid] = useState("");
  const set = (key: keyof typeof stored) => (value: string) => {
    setBox(key, value);
    // "Details saved." is no longer true of what is in the boxes.
    setSaid("");
    setTurned(false);
  };
  const company = customer.kind === "company";
  const nameProblem =
    form.name.trim() === "" ? "A customer needs a name." : null;

  const save = async () => {
    if (!gate.ready([{ id: "customer-name", problem: nameProblem }])) return;
    setSaid("");
    setTurned(false);
    await run(
      async () => {
        const all = await saveBoxes((edits) =>
          update({
            token,
            id: customer._id,
            ...edits,
            were: wereIn(
              customer,
              Object.keys(edits) as (keyof typeof edits)[],
            ),
          }),
        );
        setSaid(all ? "Details saved." : SAVED_BEFORE);
      },
      "The details were not saved. Try again.",
      "save",
    );
  };

  const active = customer.status === "active";
  // A question about it has no point once somebody else has done it.
  const activeNow = useRef(active);
  useEffect(() => {
    activeNow.current = active;
    recheckQuestions();
  }, [active]);
  // When somebody else turns the button round, it is a new one, as in
  // RecordHeader. Their own press keeps it, and the focus with it: the notice
  // is far up the page, and a screen reader reads it out from there.
  const [button, setButton] = useState({ active, id: 0 });
  // Not `busy`: that can end in the same draw as the new status comes in.
  const [own, setOwn] = useState(false);
  // Said under the button too, for the eyes: the notice may be out of view.
  // Not a live region, because the notice is read out already.
  const [turned, setTurned] = useState(false);
  if (button.active !== active) {
    setButton({ active, id: own ? button.id : button.id + 1 });
    setOwn(false);
    setTurned(own);
  }
  const changeStatus = async (reason: Reason) => {
    setSaid("");
    setTurned(false);
    // The notice over the page says when it is done.
    setOwn(true);
    try {
      await update({
        token,
        id: customer._id,
        status: active ? "archived" : "active",
        reason,
      });
    } catch (err) {
      setOwn(false);
      throw err;
    }
  };
  const askStatus = () =>
    askWhy({
      text: `Why are you ${active ? "archiving" : "restoring"} this customer?`,
      yes: active ? "Archive" : "Restore",
      holds: () => activeNow.current === active,
      why: {
        ...(active
          ? { kind: "pick" }
          : { kind: "words", example: "they called about new work" }),
        fallback: "Could not change the status. Try again.",
        send: changeStatus,
      },
    });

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
          id="customer-name"
          error={gate.attempt > 0 ? (nameProblem ?? undefined) : undefined}
          label={company ? "Company name" : "Name"}
          hint="Prints at the top of their quotes, invoices and packing slips."
          value={form.name}
          onChange={set("name")}
          describedBy={describedBy("name")}
          required
        />
        <Input
          label={company ? "Company address" : "Address"}
          hint="Prints under the name."
          value={form.address}
          onChange={set("address")}
          describedBy={describedBy("address")}
        />
        <Input
          label={company ? "Main phone" : "Phone"}
          hint={
            company ? "Used when the contact has no phone of their own." : null
          }
          value={form.phone}
          onChange={set("phone")}
          describedBy={describedBy("phone")}
          inputMode="tel"
        />
        <Input
          label={company ? "Main email" : "Email"}
          hint={
            company ? "Used when the contact has no email of their own." : null
          }
          value={form.email}
          onChange={set("email")}
          describedBy={describedBy("email")}
          inputMode="email"
        />
        <Input
          label="Notes"
          hint="For the shop only. Never prints."
          multiline
          rows={3}
          value={form.notes}
          onChange={set("notes")}
          describedBy={describedBy("notes")}
        />
      </div>
      <SaveNews
        error={error}
        noteId={noteId}
        clashes={clashes}
        stored={stored}
        names={{
          name: company ? "Company name" : "Name",
          address: company ? "Company address" : "Address",
          email: company ? "Main email" : "Email",
          phone: company ? "Main phone" : "Phone",
          notes: "Notes",
        }}
      />
      <div className="admin-actions admin-actions--stack">
        <Button type="submit" block ariaBusy={busy}>
          {busy ? "Saving…" : "Save details"}
        </Button>
        <Button
          key={`status-${button.id}`}
          variant="secondary"
          block
          ariaDisabled={busy}
          onClick={() => {
            if (!busy) askStatus();
          }}
        >
          {active ? "Archive" : "Restore"}
        </Button>
      </div>
      {turned ? (
        <p className="admin-note">
          This customer is {active ? "restored" : "archived"}.
        </p>
      ) : null}
      <p className="admin-note" role="status">
        {said}
      </p>
    </form>
  );
}

/** The open contact form, so opening another one can ask about it. */
const CONTACT_EDIT = Symbol("contact edit");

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
  // The one open now, for a save that ends after another was opened.
  const openNow = useRef(editing);
  const edit = (contactId: Id<"contacts"> | null) => {
    openNow.current = contactId;
    setEditing(contactId);
  };
  const { busy, error, run } = useWork();
  const gate = useDateGate();
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: sameForm(form, EMPTY_PERSON),
  });
  const [said, setSaid] = useState("");
  // Where the focus goes when the button it was on is gone.
  const heading = useRef<HTMLHeadingElement>(null);

  const submit = async () => {
    if (!gate.ready([contactCheck("add-contact", form)])) return;
    setSaid("");
    await run(async () => {
      await sendEdits(() => add({ token, customerId: customer._id, ...form }));
      // Unless something was typed meanwhile.
      setForm((now) => (now === form ? EMPTY_PERSON : now));
      gate.reset();
      setSaid(`${form.name.trim()} added.`);
    }, "The contact was not saved. Try again.");
  };

  const change = async (work: () => Promise<unknown>, done: string) => {
    setSaid("");
    if (await run(work, "The contact was not changed. Try again.")) {
      setSaid(done);
      heading.current?.focus();
    }
  };

  return (
    <section className="admin-card" aria-labelledby="customer-contacts">
      <h2
        className="admin-card__title"
        id="customer-contacts"
        ref={heading}
        tabIndex={-1}
      >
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
                  billed={contacts.find(
                    ({ _id }) => _id === customer.billingContactId,
                  )}
                  contact={contact}
                  onDone={() => {
                    if (openNow.current !== contact._id) return;
                    closeAndFocus(() => edit(null), `contact-${contact._id}`);
                  }}
                />
              </li>
            ) : (
              <ContactRow
                key={contact._id}
                token={token}
                customer={customer}
                contact={contact}
                canEdit={canEdit}
                onEdit={() =>
                  // Only one is open; another one closes here.
                  leaveSafely(() => edit(contact._id), { only: CONTACT_EDIT })
                }
                busy={busy}
                onChange={change}
              />
            ),
          )}
        </ul>
      )}

      {canEdit ? (
        <form
          aria-labelledby="customer-add-contact"
          noValidate
          onChange={markEdited}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <h3 className="adm-subhead" id="customer-add-contact">
            Add a contact
          </h3>
          <PersonFields
            id="add-contact"
            nameProblem={
              gate.attempt > 0
                ? contactCheck("add-contact", form).problem
                : null
            }
            value={form}
            onChange={setForm}
          />
          <div className="admin-actions">
            <Button type="submit" variant="secondary" ariaBusy={busy}>
              <Icon name="plus" /> Add contact
            </Button>
          </div>
        </form>
      ) : null}
      <p className={said ? "admin-note" : "admin-sr-only"} role="status">
        {said}
      </p>
      <FormError text={error} />
    </section>
  );
}

function ContactRow({
  token,
  customer,
  contact,
  canEdit,
  busy,
  onEdit,
  onChange,
}: {
  token: string;
  customer: Customer;
  contact: Doc<"contacts">;
  canEdit: boolean;
  busy: boolean;
  onEdit: () => void;
  /** Runs the change, then announces `done`. */
  onChange: (work: () => Promise<unknown>, done: string) => Promise<void>;
}) {
  const setPrimary = useMutation(api.customers.setPrimaryContact);
  const setActive = useMutation(api.customers.setContactActive);
  const isPrimary = customer.primaryContactId === contact._id;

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
          {contact.email || contact.phone ? (
            <Dotted
              parts={[
                contact.email ? (
                  <Email key="email" address={contact.email} />
                ) : null,
                contact.phone ? (
                  <span key="phone" className="adm-nowrap">
                    {formatPhone(contact.phone)}
                  </span>
                ) : null,
              ]}
            />
          ) : (
            "No email or phone"
          )}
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
        <span className="admin-row__actions" id={`contact-${contact._id}`}>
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
              ariaBusy={busy}
              ariaLabel={`Make primary: ${contact.name}`}
              onClick={() =>
                void onChange(
                  () =>
                    setPrimary({
                      token,
                      customerId: customer._id,
                      contactId: contact._id,
                    }),
                  `${contact.name} is the primary contact.`,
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
              ariaBusy={busy}
              ariaLabel={`${contact.active ? "Deactivate" : "Reactivate"} ${contact.name}`}
              onClick={() =>
                void onChange(
                  () =>
                    setActive({
                      token,
                      id: contact._id,
                      active: !contact.active,
                    }),
                  `${contact.name} is ${contact.active ? "inactive" : "active"}.`,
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

const DEACTIVATED =
  "Someone else deactivated this contact, so they can't be sent invoices.";

function ContactEditor({
  token,
  customer,
  billed: billedPerson,
  contact,
  onDone,
}: {
  token: string;
  customer: Customer;
  /** Who gets the customer's invoices, unless it is each job's contact. */
  billed: Doc<"contacts"> | undefined;
  contact: Doc<"contacts">;
  onDone: () => void;
}) {
  const update = useMutation(api.customers.updateContact);
  const stored = {
    name: contact.name,
    title: contact.title ?? "",
    email: contact.email ?? "",
    phone: formatPhone(contact.phone ?? ""),
    billing: customer.billingContactId === contact._id,
  };
  const {
    form,
    set,
    save: saveBoxes,
    leaveForm,
    clashes,
    noteId,
    describedBy,
    edits,
    saved,
  } = useBoxes(stored, CONTACT_EDIT);
  const { billing, ...person } = form;
  const { busy, error, setError, run } = useWork();
  useClearedOnceSaved(saved, setError);
  const [said, setSaid] = useState("");
  const saidBox = useRef<HTMLParagraphElement>(null);
  // Who got the invoices when this person was ticked.
  const billed = customer.billingContactId ?? null;
  const [tickedOver, setTickedOver] = useState(billed);
  const tickNote = `edit-contact-${contact._id}-billing`;
  const tickOvertaken =
    edits.billing === true && !stored.billing && tickedOver !== billed;
  const inTick = useRef(false);
  const gate = useDateGate();
  const nameCheck = contactCheck(`edit-contact-${contact._id}`, person);
  const opened = useFocusOnOpen<HTMLFormElement>();

  // Someone inactive has no tick, so one made before can't be saved, and would
  // keep the form open.
  const tickLost = !contact.active && !busy && edits.billing !== undefined;
  useEffect(() => {
    if (!tickLost) return;
    set("billing", stored.billing);
    // It says why a save of that tick was refused, too.
    setError("");
    setSaid(DEACTIVATED);
  });
  // Old news once somebody makes them active again.
  useEffect(() => {
    if (contact.active) setSaid((now) => (now === DEACTIVATED ? "" : now));
  }, [contact.active]);
  // The tick box goes with that, and the focus with it if it was there.
  useEffect(() => {
    if (contact.active || !inTick.current) return;
    inTick.current = false;
    setSaid(DEACTIVATED);
    opened.current
      ?.querySelector<HTMLElement>("[type=submit]")
      ?.focus({ preventScroll: true });
    setTimeout(() => saidBox.current?.scrollIntoView({ block: "nearest" }), 50);
  }, [contact.active, opened]);

  const save = async () => {
    if (!gate.ready([nameCheck])) return;
    await run(async () => {
      const all = await saveBoxes(async ({ billing: tick, ...boxes }) => {
        await update({
          token,
          id: contact._id,
          ...boxes,
          were: wereIn(contact, Object.keys(boxes) as (keyof typeof boxes)[]),
          ...(tick === undefined ? {} : { billing: { on: tick, was: billed } }),
        });
      });
      if (all) onDone();
      else setSaid(SAVED_BEFORE);
    }, "The contact was not saved. Try again.");
  };

  return (
    <form
      className="adm-contact-editor adm-focus-start"
      ref={opened}
      tabIndex={-1}
      aria-label={`Edit ${contact.name}`}
      noValidate
      onFocus={({ target }) => {
        inTick.current = target.matches("[type=checkbox]");
      }}
      onBlur={({ target }) => {
        // Not when the person only went to another window.
        if (document.activeElement !== target) inTick.current = false;
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <PersonFields
        id={`edit-contact-${contact._id}`}
        nameProblem={gate.attempt > 0 ? nameCheck.problem : null}
        describedBy={describedBy}
        value={person}
        onChange={(next) => {
          for (const [box, value] of Object.entries(changedSince(next, person)))
            set(box as keyof typeof next, value);
          // Why the tick box is gone stays true.
          setSaid((now) => (now === DEACTIVATED ? now : ""));
        }}
      />
      {contact.active ? (
        <Checkbox
          label="Send invoices to this person"
          checked={billing}
          describedBy={
            [describedBy("billing"), tickOvertaken ? tickNote : ""]
              .filter(Boolean)
              .join(" ") || undefined
          }
          onChange={(checked) => {
            set("billing", checked);
            setTickedOver(billed);
            setSaid("");
          }}
        />
      ) : null}
      <div className="admin-live" role="status">
        {tickOvertaken ? (
          <p className="admin-clash" id={tickNote}>
            <strong>
              Someone else{" "}
              {billedPerson
                ? `set invoices to go to ${billedPerson.name}`
                : "changed invoices to go to the job's contact"}{" "}
              while you were editing.
            </strong>{" "}
            Saving sends them to this person instead.
          </p>
        ) : null}
      </div>
      <SaveNews
        error={error}
        noteId={noteId}
        clashes={clashes}
        stored={stored}
        names={{
          name: "Contact name",
          title: "Their position",
          email: "Email",
          phone: "Phone",
          billing: "Send invoices to this person",
        }}
      />
      <div className="admin-actions">
        <Button type="submit" size="sm" ariaBusy={busy}>
          {busy ? "Saving…" : "Save contact"}
        </Button>
        <Button
          variant="quiet"
          size="sm"
          ariaDisabled={busy}
          onClick={() => {
            // While it saves there is nothing left to cancel.
            if (!busy) leaveForm(onDone);
          }}
        >
          Cancel
        </Button>
      </div>
      <p
        className={said ? "admin-note" : "admin-sr-only"}
        role="status"
        ref={saidBox}
      >
        {said}
        {said === DEACTIVATED && !saved
          ? " Press Save contact to save your other changes."
          : null}
      </p>
    </form>
  );
}

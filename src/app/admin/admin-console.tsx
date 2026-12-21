"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Icon, Input, Select } from "@/components/ds";
import { NAME } from "@/lib/business";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import { parseMoneyToCents } from "@/lib/invoice-format";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  defaultQuoteValidDay,
  QUOTE_PAST_MESSAGE,
} from "../../../convex/invoiceKind";
import { dayOf, dayProblem, dayToInstant } from "../../../convex/lib/dates";
import { INVOICE_NOTES } from "../../../convex/noteLines";
import BusinessDetail from "./business-detail";
import DateField, { useDateGate } from "./date-field";
import DownloadPdfButton from "./download-pdf-button";
import {
  formatDay,
  type InvoiceStatus,
  isOverdue,
  isSettled,
  shownStatus,
} from "./figures";
import { JobDetail, JobList } from "./jobs";
import LineItemEditor, { type EditorLine, emptyLine } from "./line-item-editor";
import {
  groupSections,
  type Section,
  type SectionId,
  visibleSections,
} from "./nav";
import NotesField from "./notes-field";
import { PackingSlipEditor, PackingSlipList } from "./packing-slips";
import People from "./people";
import QuoteDetail from "./quote-detail";
import {
  AdminShell,
  countOf,
  EmptyState,
  LoadingState,
  Money,
  monogram,
  PageHeader,
  Stamp,
  StatStrip,
  StatusMark,
  TitleBlock,
} from "./shell";
import TimeClock from "./time-clock";
import { useAdminSession } from "./use-admin-session";
import "./tokens.css";
import "./admin.css";

type View =
  | { name: "jobs" }
  | { name: "job"; id: Id<"jobs"> }
  | { name: "invoices" }
  | { name: "quotes" }
  | { name: "quote"; id: Id<"quotes"> }
  | { name: "customers" }
  | { name: "customer"; id: Id<"customers"> }
  | { name: "invoice"; id: Id<"invoices"> }
  | { name: "slips" }
  | { name: "slip"; id: Id<"packingSlips"> }
  | { name: "people" }
  | { name: "time" };

export default function AdminConsole() {
  const { token, ready, signIn, signOut } = useAdminSession();

  if (!ready) return <div className="adm adm-blank" />;
  if (!token) return <LoginScreen onSignedIn={signIn} />;
  return <Console token={token} onSignOut={signOut} />;
}

/* ---------------------------------------------------------------- login --- */

function LoginScreen({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const login = useMutation(api.auth.login);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await login({ email: email.trim(), password });
      if (result.ok && result.token) {
        onSignedIn(result.token);
      } else {
        // The server's message is deliberately vague about which field was
        // wrong; the rate-limit case is the one place it says more.
        setError(result.error ?? "That email and password did not match.");
      }
    } catch {
      setError("Could not reach the server. Check your connection.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="adm admin-gate">
      <form
        className="admin-gate__plate"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="admin-gate__ws">
          <span className="adm-ws__mark" aria-hidden="true">
            {monogram(NAME)}
          </span>
          {NAME}
        </p>
        <h1 className="admin-gate__title">Shop admin</h1>
        <p className="admin-gate__sub">
          Sign in to quotes, invoices and slips.
        </p>

        <div className="admin-gate__fields">
          <Input
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            autoComplete="username"
          />
          <Input
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
          <Button type="submit" block disabled={busy} ariaBusy={busy}>
            {busy ? "Checking…" : "Sign in"}
          </Button>
        </div>

        {error ? (
          <p className="admin-gate__error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}

/* -------------------------------------------------------------- console --- */

/** Which nav section a screen belongs to, so detail screens keep their
 * section lit. */
const SECTION_OF: Record<View["name"], SectionId> = {
  jobs: "jobs",
  job: "jobs",
  invoices: "invoices",
  invoice: "invoices",
  quotes: "quotes",
  quote: "quotes",
  customers: "customers",
  customer: "customers",
  slips: "slips",
  slip: "slips",
  people: "people",
  time: "time",
};

/** Where each section's nav item lands. A section with no screen yet is never
 * visible (see nav.ts), so it needs no entry. */
const HOME_OF: Partial<Record<SectionId, View>> = {
  jobs: { name: "jobs" },
  invoices: { name: "invoices" },
  quotes: { name: "quotes" },
  customers: { name: "customers" },
  slips: { name: "slips" },
  people: { name: "people" },
  time: { name: "time" },
};

/** The screen the console opens on: Invoices when the viewer can see it,
 * since that is the owner's daily screen, otherwise the first section in nav
 * order, which is Jobs for anyone who can read one. Null when no section is open to this account. */
function landingView(sections: Section[]): View | null {
  const ids = groupSections(sections).flatMap((g) =>
    g.sections.map((s) => s.id),
  );
  const id = ids.includes("invoices") ? "invoices" : ids[0];
  return id ? (HOME_OF[id] ?? null) : null;
}

function Console({
  token,
  onSignOut,
}: {
  token: string;
  onSignOut: () => void;
}) {
  const me = useQuery(api.people.me, { token });
  const [picked, setView] = useState<View | null>(null);

  // The session ended under us (deactivated, role changed, expired).
  useEffect(() => {
    if (me === null) onSignOut();
  }, [me, onSignOut]);

  const sections = useMemo(() => {
    const held = new Set(me?.permissions ?? []);
    return visibleSections((p) => held.has(p));
  }, [me]);

  if (!me) return <div className="adm adm-blank" />;
  const view = picked ?? landingView(sections);

  return (
    <AdminShell
      workspace={NAME}
      sections={sections}
      current={view ? SECTION_OF[view.name] : undefined}
      onNavigate={(id) => {
        const home = HOME_OF[id];
        if (home) setView(home);
      }}
      onSignOut={onSignOut}
      screenKey={
        view === null
          ? "none"
          : "id" in view
            ? `${view.name}:${view.id}`
            : view.name
      }
    >
      {view === null && (
        <EmptyState title="No sections are open to this account yet">
          An owner or HR can change what this account sees under People.
        </EmptyState>
      )}
      {view?.name === "jobs" && (
        <JobList
          token={token}
          permissions={me.permissions}
          onOpen={(id) => setView({ name: "job", id })}
        />
      )}
      {view?.name === "job" && (
        <JobDetail
          token={token}
          id={view.id}
          onBack={() => setView({ name: "jobs" })}
          onOpenInvoice={(id) => setView({ name: "invoice", id })}
          onOpenSlip={(id) => setView({ name: "slip", id })}
          onOpenQuote={(id) => setView({ name: "quote", id })}
          onOpenCustomer={(id) => setView({ name: "customer", id })}
        />
      )}
      {view?.name === "people" && <People token={token} me={me} />}
      {view?.name === "time" && <TimeClock token={token} me={me} />}
      {view?.name === "invoices" && (
        <InvoiceList
          token={token}
          onOpen={(id) => setView({ name: "invoice", id })}
        />
      )}
      {view?.name === "quotes" && (
        <QuoteList
          token={token}
          onOpen={(id) => setView({ name: "quote", id })}
        />
      )}
      {view?.name === "quote" && (
        <QuoteInbox
          token={token}
          id={view.id}
          onBack={() => setView({ name: "quotes" })}
          onOpenCustomer={(id) => setView({ name: "customer", id })}
          onOpenInvoice={(id) => setView({ name: "invoice", id })}
        />
      )}
      {view?.name === "customers" && (
        <CustomerList
          token={token}
          canAdd={me.permissions.includes("businesses.write")}
          onOpen={(id) => setView({ name: "customer", id })}
        />
      )}
      {view?.name === "customer" && (
        <BusinessDetail
          token={token}
          customerId={view.id}
          canEdit={me.permissions.includes("businesses.write")}
          onBack={() => setView({ name: "customers" })}
          onOpenInvoice={(id) => setView({ name: "invoice", id })}
          onOpenSlip={(id) => setView({ name: "slip", id })}
        />
      )}
      {view?.name === "invoice" && (
        <InvoiceEditor
          token={token}
          id={view.id}
          onBack={() => setView({ name: "invoices" })}
          onOpenQuote={(id) => setView({ name: "quote", id })}
          onOpenSlip={(id) => setView({ name: "slip", id })}
        />
      )}
      {view?.name === "slips" && (
        <PackingSlipList
          token={token}
          onOpen={(id) => setView({ name: "slip", id })}
        />
      )}
      {view?.name === "slip" && (
        <PackingSlipEditor
          token={token}
          id={view.id}
          onBack={() => setView({ name: "slips" })}
          onOpenInvoice={(id) => setView({ name: "invoice", id })}
        />
      )}
    </AdminShell>
  );
}

/* ------------------------------------------------------------- invoices --- */

/** The figures over the invoice list. "Outstanding" is what has been sent
 * and not yet paid; drafts have not been billed and void ones never will be.
 * "Overdue" is the part of it past its due date, and is the one figure that
 * takes the accent, because it is the one that needs a phone call. */
function invoiceStats(
  invoices: {
    status: InvoiceStatus;
    dueAt?: number;
    totals: { balanceCents: number };
  }[],
  now: number,
) {
  const sum = (keep: (invoice: (typeof invoices)[number]) => boolean) =>
    invoices
      .filter(keep)
      .reduce((total, invoice) => total + invoice.totals.balanceCents, 0);
  const overdue = sum((invoice) => isOverdue(invoice, now));
  return [
    {
      label: "Outstanding",
      value: <Money cents={sum((invoice) => invoice.status === "sent")} />,
    },
    {
      label: "Overdue",
      value: <Money cents={overdue} />,
      tone: overdue > 0 ? ("accent" as const) : undefined,
    },
    {
      label: "In draft",
      value: <Money cents={sum((invoice) => invoice.status === "draft")} />,
    },
    {
      label: "Paid",
      value: invoices.filter((invoice) => invoice.status === "paid").length,
      tone: "ok" as const,
    },
  ];
}

const STATUS_FILTERS = [
  { value: "", label: "All" },
  { value: "draft", label: "Draft" },
  { value: "sent", label: "Sent" },
  { value: "paid", label: "Paid" },
  { value: "void", label: "Void" },
] as const;

function InvoiceList({
  token,
  onOpen,
}: {
  token: string;
  onOpen: (id: Id<"invoices">) => void;
}) {
  const [status, setStatus] = useState("");
  // Unfiltered: the counts on the chips have to reflect everything, not the
  // slice currently shown, or the filter would hide its own way back.
  const invoices = useQuery(api.invoices.list, { token });
  const customers = useQuery(api.customers.list, { token });
  const create = useMutation(api.invoices.create);
  const [customerId, setCustomerId] = useState("");
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());

  const options = useMemo(
    () => (customers ?? []).map((c) => ({ value: c._id, label: c.name })),
    [customers],
  );

  const counts = useMemo(() => {
    const tally: Record<string, number> = {};
    for (const invoice of invoices ?? []) {
      tally[invoice.status] = (tally[invoice.status] ?? 0) + 1;
    }
    return tally;
  }, [invoices]);

  const shown = useMemo(
    () =>
      status === ""
        ? (invoices ?? [])
        : (invoices ?? []).filter((invoice) => invoice.status === status),
    [invoices, status],
  );

  return (
    <>
      <PageHeader
        title="Invoices"
        meta={
          invoices === undefined || invoices.length === 0
            ? "Every bill the shop sends."
            : countOf(invoices.length, "invoice")
        }
      />

      {invoices !== undefined && invoices.length > 0 ? (
        <StatStrip stats={invoiceStats(invoices, now)} />
      ) : null}

      <div className="adm-split adm-split--list">
        <section
          className="admin-card adm-split__side"
          aria-labelledby="new-invoice"
        >
          <h2 className="admin-card__title" id="new-invoice">
            Start a new invoice
          </h2>
          {options.length === 0 ? (
            <p className="admin-note">
              Add a customer first, then bill them here.
            </p>
          ) : (
            <div className="admin-start">
              <Select
                label="Customer"
                options={options}
                placeholder="Pick a customer"
                value={customerId}
                onChange={setCustomerId}
              />
              <Button
                disabled={!customerId}
                onClick={async () => {
                  const id = await create({
                    token,
                    customerId: customerId as Id<"customers">,
                  });
                  onOpen(id);
                }}
              >
                <Icon name="plus" /> Create invoice
              </Button>
            </div>
          )}
        </section>

        <div className="adm-split__main">
          {invoices === undefined ? (
            <LoadingState />
          ) : invoices.length === 0 ? (
            <EmptyState title="No invoices yet">
              Pick a customer above to start the first one.
            </EmptyState>
          ) : (
            <>
              {/* biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks to the flex row. */}
              <div
                className="admin-filters"
                role="group"
                aria-label="Filter invoices by status"
              >
                {STATUS_FILTERS.map((filter) => {
                  const count =
                    filter.value === ""
                      ? invoices.length
                      : (counts[filter.value] ?? 0);
                  const active = status === filter.value;
                  return (
                    <button
                      key={filter.value || "all"}
                      type="button"
                      className={
                        active
                          ? "admin-filter admin-filter--on"
                          : "admin-filter"
                      }
                      aria-pressed={active}
                      onClick={() => setStatus(filter.value)}
                    >
                      {filter.label}
                      <span className="admin-filter__count">{count}</span>
                    </button>
                  );
                })}
              </div>

              {shown.length === 0 ? (
                <EmptyState title="Nothing with that status">
                  <button
                    type="button"
                    className="admin-linkish"
                    onClick={() => setStatus("")}
                  >
                    Show all invoices
                  </button>
                </EmptyState>
              ) : (
                <div className="admin-list admin-list--invoices">
                  <div className="admin-list__head" aria-hidden="true">
                    <span>Invoice</span>
                    <span>Customer</span>
                    <span className="admin-list__num">Balance</span>
                    <span>Status</span>
                  </div>
                  {shown.map((invoice) => (
                    <button
                      key={invoice._id}
                      type="button"
                      className={
                        invoice.status === "void"
                          ? "admin-row admin-row--void"
                          : "admin-row"
                      }
                      onClick={() => onOpen(invoice._id)}
                    >
                      <span className="admin-row__id">{invoice.number}</span>
                      <span className="admin-row__main">
                        <span className="admin-row__title">
                          {invoice.customerName}
                        </span>
                        <span className="admin-row__meta">
                          {countOf(invoice.lineItems.length, "line")}
                        </span>
                      </span>
                      <span className="admin-row__amount">
                        <Money cents={invoice.totals.balanceCents} />
                      </span>
                      <StatusMark status={shownStatus(invoice, now)} />
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

/* --------------------------------------------------------------- quotes --- */

function QuoteList({
  token,
  onOpen,
}: {
  token: string;
  onOpen: (id: Id<"quotes">) => void;
}) {
  const quotes = useQuery(api.adminQuotes.list, { token });
  const [status, setStatus] = useState("");

  // Statuses on quote rows are free-form strings set by the submit path, not a
  // fixed union like invoices', so the chips are built from what is actually
  // in the inbox instead of a hard-coded list that could go stale.
  const statuses = useMemo(() => {
    const tally = new Map<string, number>();
    for (const quote of quotes ?? []) {
      tally.set(quote.status, (tally.get(quote.status) ?? 0) + 1);
    }
    return [...tally.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [quotes]);

  const shown = useMemo(
    () =>
      status === ""
        ? (quotes ?? [])
        : (quotes ?? []).filter((quote) => quote.status === status),
    [quotes, status],
  );
  const newCount = (quotes ?? []).filter(
    (quote) => quote.status === "new",
  ).length;

  return (
    <>
      <PageHeader
        title="Quotes"
        meta={
          quotes === undefined || quotes.length === 0
            ? "Requests from the website's quote form."
            : `${countOf(quotes.length, "request")} from the website`
        }
      />

      {quotes !== undefined && quotes.length > 0 ? (
        <StatStrip
          stats={[
            {
              label: "New",
              value: newCount,
              tone: newCount > 0 ? "accent" : undefined,
            },
            {
              label: "Invoiced",
              value: quotes.filter((quote) => quote.invoiceNumber !== undefined)
                .length,
            },
            { label: "All requests", value: quotes.length },
          ]}
        />
      ) : null}

      {quotes === undefined ? (
        <LoadingState />
      ) : quotes.length === 0 ? (
        <EmptyState title="No quote requests yet">
          Requests sent from the website&rsquo;s quote form land here, with
          their photos and the draft estimate.
        </EmptyState>
      ) : (
        <>
          {statuses.length > 1 ? (
            // biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks to the flex row.
            <div
              className="admin-filters"
              role="group"
              aria-label="Filter quotes by status"
            >
              <button
                type="button"
                className={
                  status === ""
                    ? "admin-filter admin-filter--on"
                    : "admin-filter"
                }
                aria-pressed={status === ""}
                onClick={() => setStatus("")}
              >
                All<span className="admin-filter__count">{quotes.length}</span>
              </button>
              {statuses.map(([name, count]) => (
                <button
                  key={name}
                  type="button"
                  className={
                    status === name
                      ? "admin-filter admin-filter--on"
                      : "admin-filter"
                  }
                  aria-pressed={status === name}
                  onClick={() => setStatus(name)}
                >
                  {name}
                  <span className="admin-filter__count">{count}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="admin-list admin-list--quotes">
            <div className="admin-list__head" aria-hidden="true">
              <span>Came in</span>
              <span>From</span>
              <span className="admin-list__num">Estimate</span>
              <span>Status</span>
            </div>
            {shown.map((quote) => (
              <button
                key={quote._id}
                type="button"
                className="admin-row"
                onClick={() => onOpen(quote._id)}
              >
                <span className="admin-row__id">
                  {new Date(quote.createdAt).toLocaleDateString("en-US")}
                </span>
                <span className="admin-row__main">
                  <span className="admin-row__title">
                    {quote.name}
                    {quote.company ? ` · ${quote.company}` : ""}
                  </span>
                  <span className="admin-row__meta">
                    {quote.jobType} · {quote.slot}
                    {quote.fileCount > 0
                      ? ` · ${countOf(quote.fileCount, "file")}`
                      : ""}
                    {quote.invoiceNumber !== undefined
                      ? ` · ${quote.invoiceNumber}`
                      : ""}
                  </span>
                </span>
                <span className="admin-row__amount">
                  {quote.dollarsLow !== undefined &&
                  quote.dollarsHigh !== undefined ? (
                    <>
                      <Money cents={quote.dollarsLow * 100} />–
                      <Money cents={quote.dollarsHigh * 100} />
                    </>
                  ) : (
                    "—"
                  )}
                </span>
                <StatusMark status={quote.status} />
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

/** Loads one quote (with its download links) and hands it to the presentational
 * detail view, which is where the layout and its tests live. The two mutations
 * are driven from here so the detail view stays free of queries. */
function QuoteInbox({
  token,
  id,
  onBack,
  onOpenCustomer,
  onOpenInvoice,
}: {
  token: string;
  id: Id<"quotes">;
  onBack: () => void;
  onOpenCustomer: (id: Id<"customers">) => void;
  onOpenInvoice: (id: Id<"invoices">) => void;
}) {
  const quote = useQuery(api.adminQuotes.get, { token, id });
  const createCustomer = useMutation(api.adminQuotes.createCustomerFromQuote);
  const createInvoice = useMutation(api.adminQuotes.createInvoiceFromQuote);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [nameConflict, setNameConflict] = useState<{
    customerId: string;
    customerName: string;
  } | null>(null);

  /** The mutation answers "nameTaken" without writing anything when the name
   * is already in the book; that answer becomes the question on screen. */
  const saveCustomer = useCallback(
    async (choice?: { linkTo?: string; createAnyway?: boolean }) => {
      if (busy) return;
      setBusy(true);
      setError("");
      try {
        const result = await createCustomer({
          token,
          id,
          ...(choice?.linkTo === undefined
            ? {}
            : { linkTo: choice.linkTo as Id<"customers"> }),
          ...(choice?.createAnyway === true ? { createAnyway: true } : {}),
        });
        if (result.outcome === "nameTaken") {
          setNameConflict({
            customerId: result.customerId,
            customerName: result.customerName,
          });
        } else {
          setNameConflict(null);
        }
      } catch {
        setError("Could not save that customer. Try again.");
      } finally {
        setBusy(false);
      }
    },
    [busy, createCustomer, token, id],
  );

  const raiseInvoice = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      onOpenInvoice(await createInvoice({ token, id }));
    } catch {
      setError("Could not raise an invoice from this quote.");
    } finally {
      setBusy(false);
    }
  }, [busy, createInvoice, token, id, onOpenInvoice]);

  if (quote === undefined) return <LoadingState rows={4} />;
  if (quote === null)
    return (
      <EmptyState title="That quote is gone">
        <button type="button" className="admin-linkish" onClick={onBack}>
          Back to quotes
        </button>
      </EmptyState>
    );
  return (
    <QuoteDetail
      quote={quote}
      onBack={onBack}
      actions={{
        busy,
        error,
        nameConflict,
        onCreateCustomer: () => void saveCustomer(),
        onLinkExistingCustomer: () =>
          void saveCustomer({ linkTo: nameConflict?.customerId }),
        onCreateSeparateCustomer: () =>
          void saveCustomer({ createAnyway: true }),
        onCreateInvoice: () => void raiseInvoice(),
        onOpenCustomer: (customerId) =>
          onOpenCustomer(customerId as Id<"customers">),
        onOpenInvoice: (invoiceId) =>
          onOpenInvoice(invoiceId as Id<"invoices">),
      }}
    />
  );
}

/* ------------------------------------------------------------ customers --- */

function CustomerList({
  token,
  canAdd,
  onOpen,
}: {
  token: string;
  canAdd: boolean;
  onOpen: (id: Id<"customers">) => void;
}) {
  const customers = useQuery(api.customers.list, { token });
  const create = useMutation(api.customers.create);
  const [form, setForm] = useState({
    name: "",
    company: "",
    contact: "",
    phone: "",
    email: "",
    address: "",
  });
  const [error, setError] = useState("");

  const set = (key: keyof typeof form) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  return (
    <>
      <PageHeader
        title="Customers"
        meta={
          customers === undefined || customers.length === 0
            ? "Everyone the shop bills."
            : `${customers.length} saved`
        }
      />

      <div className={canAdd ? "adm-split adm-split--list" : "adm-stack"}>
        {canAdd ? (
          <section
            className="admin-card adm-split__side"
            aria-labelledby="new-customer"
          >
            <h2 className="admin-card__title" id="new-customer">
              Add a customer
            </h2>
            <div className="admin-grid-2">
              <Input
                label="Name"
                value={form.name}
                onChange={set("name")}
                required
              />
              <Input
                label="Company"
                value={form.company}
                onChange={set("company")}
              />
              <Input
                label="Contact"
                value={form.contact}
                onChange={set("contact")}
              />
              <Input
                label="Phone"
                value={form.phone}
                onChange={set("phone")}
                inputMode="tel"
              />
              <Input
                label="Email"
                value={form.email}
                onChange={set("email")}
                inputMode="email"
              />
              <Input
                label="Address"
                value={form.address}
                onChange={set("address")}
              />
            </div>
            <div className="admin-actions">
              <Button
                onClick={async () => {
                  setError("");
                  try {
                    await create({ token, ...form });
                    setForm({
                      name: "",
                      company: "",
                      contact: "",
                      phone: "",
                      email: "",
                      address: "",
                    });
                  } catch {
                    setError("A customer needs at least a name.");
                  }
                }}
              >
                <Icon name="plus" /> Save customer
              </Button>
            </div>
            {error ? (
              <p className="admin-gate__error" role="alert">
                {error}
              </p>
            ) : null}
          </section>
        ) : null}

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
                      {[customer.company, customer.phone]
                        .filter(Boolean)
                        .join(" · ") || "No contact details"}
                    </span>
                  </span>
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

/* --------------------------------------------------------------- editor --- */

const STATUS_OPTIONS = [
  { value: "draft", label: "Draft" },
  { value: "sent", label: "Sent" },
  { value: "paid", label: "Paid" },
  { value: "void", label: "Void" },
];

function InvoiceEditor({
  token,
  id,
  onBack,
  onOpenQuote,
  onOpenSlip,
}: {
  token: string;
  id: Id<"invoices">;
  onBack: () => void;
  onOpenQuote: (id: Id<"quotes">) => void;
  onOpenSlip: (id: Id<"packingSlips">) => void;
}) {
  const invoice = useQuery(api.invoices.get, { token, id });
  // Read once per mount: "overdue" only has to be right to the day.
  const [now, setNow] = useState(() => Date.now());
  const laborRate = useQuery(api.settings.getLaborRateAdmin, { token });
  const update = useMutation(api.invoices.update);
  const setStatus = useMutation(api.invoices.setStatus);
  const generatePdf = useAction(api.invoicePdfAction.generate);
  const makeSlip = useMutation(api.packingSlips.createFromInvoice);

  const [lines, setLines] = useState<EditorLine[] | null>(null);
  const [saved, setSaved] = useState(true);
  const [jobPoEdit, setJobPoEdit] = useState<string | null>(null);
  const [dueDateEdit, setDueDateEdit] = useState<string | null>(null);
  const [validUntilEdit, setValidUntilEdit] = useState<string | null>(null);
  const dates = useDateGate();
  const [notesEdit, setNotesEdit] = useState<string | null>(null);

  // Seeded from the server until Eric types, same as the line items.
  const jobPo = jobPoEdit ?? invoice?.jobPo ?? "";
  const dueDate =
    dueDateEdit ??
    (invoice?.dueAt === undefined ? "" : toDateInputValue(invoice.dueAt));

  // Only a draft prints as a quote, so only a draft asks how long the price
  // holds. The date goes on that one PDF and is not saved with the invoice.
  const isQuote = invoice?.status === "draft";
  // Starts a week after the invoice was created, until Eric picks another day.
  const validUntil =
    validUntilEdit ??
    (invoice ? defaultQuoteValidDay(invoice.issuedAt, now) : "");

  const notes = notesEdit ?? invoice?.notes ?? "";

  // A due date is checked once Eric changes it. One saved before the rules
  // existed is left alone, so it cannot block saving the rest of the invoice.
  const dueDateChanged =
    dueDateEdit !== null &&
    dueDateEdit !==
      (invoice?.dueAt === undefined ? "" : toDateInputValue(invoice.dueAt));
  const dueDateProblem =
    invoice && dueDateChanged
      ? dayProblem(dueDate, {
          required: true,
          notBefore: {
            day: dayOf(invoice.issuedAt),
            message: `The due date cannot be before the invoice date, ${formatDay(invoice.issuedAt)}.`,
          },
        })
      : null;
  const validUntilProblem = isQuote
    ? dayProblem(validUntil, {
        required: true,
        notBefore: { day: dayOf(now), message: QUOTE_PAST_MESSAGE },
      })
    : null;

  const setJobPo = setJobPoEdit;
  const setDueDate = setDueDateEdit;

  // Seed the editor from the server exactly once, then it is the local source
  // of truth until saved — otherwise every keystroke would fight the query.
  const editorLines: EditorLine[] = useMemo(
    () =>
      lines ??
      (invoice
        ? invoice.lineItems.length > 0
          ? invoice.lineItems.map((line, i) => ({
              key: `seed-${i}`,
              qty: String(line.qty),
              unit: line.unit,
              description: line.description,
              rate: (line.rateCents / 100).toFixed(2),
              taxable: line.taxable,
            }))
          : [emptyLine("seed-0")]
        : []),
    [lines, invoice],
  );

  const dueDateCheck = { id: "invoice-due-date", problem: dueDateProblem };
  const validUntilCheck = {
    id: "quote-valid-until",
    problem: validUntilProblem,
  };
  /** For saving. The quote date is not saved, so it cannot hold a save up. */
  const dueDateReady = () => dates.ready([dueDateCheck]);
  /** For the PDF, which prints both dates. Checked against today as it is
   * now, since the editor may have been open since yesterday. */
  const datesReady = () => {
    setNow(Date.now());
    const today = dayOf(Date.now());
    return dates.ready([
      dueDateCheck,
      isQuote
        ? {
            ...validUntilCheck,
            problem: dayProblem(validUntil, {
              required: true,
              notBefore: { day: today, message: QUOTE_PAST_MESSAGE },
            }),
          }
        : validUntilCheck,
    ]);
  };

  const save = useCallback(async () => {
    const payload = editorLines
      .filter(
        (line) => line.description.trim() !== "" || line.rate.trim() !== "",
      )
      .map((line) => ({
        qty: Number(line.qty) || 0,
        unit: line.unit,
        description: line.description.trim(),
        rateCents: parseMoneyToCents(line.rate) ?? 0,
        taxable: line.taxable,
      }));
    await update({
      token,
      id,
      lineItems: payload,
      jobPo: jobPo.trim(),
      // Untouched notes stay as stored, so a note saved before the box had a
      // limit cannot block saving the rest of the invoice.
      ...(notesEdit === null ? {} : { notes: notesEdit.trim() }),
      // Sent only when changed, and datesReady has passed by then.
      ...(dueDateChanged && fromDateInputValue(dueDate) !== null
        ? { dueAt: fromDateInputValue(dueDate) as number }
        : {}),
    });
    setSaved(true);
  }, [
    editorLines,
    update,
    token,
    id,
    jobPo,
    notesEdit,
    dueDate,
    dueDateChanged,
  ]);

  const download = useCallback(async () => {
    // Save first so the PDF can never disagree with what is on screen.
    await save();
    const picked = isQuote ? fromDateInputValue(validUntil) : null;
    return await generatePdf({
      token,
      id,
      ...(picked === null ? {} : { validUntil: picked }),
    });
  }, [save, generatePdf, token, id, isQuote, validUntil]);

  if (invoice === undefined) return <LoadingState rows={5} />;
  if (invoice === null)
    return (
      <EmptyState title="That invoice is gone">
        <button type="button" className="admin-linkish" onClick={onBack}>
          Back to invoices
        </button>
      </EmptyState>
    );

  // Pulled out so the click handler closes over a value TypeScript has already
  // narrowed, rather than re-reading a nullable field.
  const fromQuote = invoice.quote;
  // Who the paperwork is addressed to, the same rule the PDF prints by.
  const billTo = invoice.customer.company ?? invoice.customer.name;

  return (
    <>
      <PageHeader
        back={{ label: "All invoices", onClick: onBack }}
        title={invoice.number}
        meta={invoice.customer.name}
      />

      <TitleBlock
        label="Invoice particulars"
        cells={[
          { label: "Bill to", value: billTo, wide: true },
          { label: "Issued", value: formatDay(invoice.issuedAt) },
          // A draft is a quote: it has no due date to meet yet, so the strip
          // shows how long the price holds, as the PDF will print it.
          isQuote
            ? {
                label: "Valid until",
                value:
                  validUntilProblem === null
                    ? formatDay(dayToInstant(validUntil) as number)
                    : "—",
              }
            : {
                label: "Due",
                value:
                  invoice.dueAt === undefined
                    ? "On receipt"
                    : formatDay(invoice.dueAt),
              },
          { label: "Job / PO", value: invoice.jobPo || "—", mono: true },
          {
            label: "Status",
            value: isSettled(invoice.status) ? (
              <Stamp status={invoice.status} />
            ) : (
              <StatusMark status={shownStatus(invoice, now)} />
            ),
          },
        ]}
      />

      <div className="adm-split adm-split--editor">
        <div className="adm-split__main">
          {fromQuote === null ? null : (
            <p className="admin-note admin-origin">
              Raised from quote request{" "}
              <button
                type="button"
                className="admin-linkish"
                onClick={() => onOpenQuote(fromQuote._id)}
              >
                {fromQuote.requestId}
              </button>{" "}
              · {fromQuote.name}
            </p>
          )}

          <div className="admin-card">
            <h2 className="admin-card__title">Job details</h2>
            <div className="admin-grid-2">
              <Input
                label="Job / PO #"
                value={jobPo}
                onChange={(value) => {
                  setJobPo(value);
                  setSaved(false);
                }}
              />
              <DateField
                id="invoice-due-date"
                label="Due date"
                value={dueDate}
                onChange={(value) => {
                  setDueDate(value);
                  setSaved(false);
                }}
                problem={dueDateProblem}
                reveal={dates.attempt}
              />
            </div>
          </div>

          <div className="admin-card">
            <h2 className="admin-card__title">Work and materials</h2>
            <LineItemEditor
              lines={editorLines}
              laborRate={laborRate ?? null}
              onChange={(next) => {
                setLines(next);
                setSaved(false);
              }}
            />
          </div>

          <div className="admin-card">
            <h2 className="admin-card__title">Notes</h2>
            <NotesField
              label="Notes / work performed"
              box={INVOICE_NOTES}
              value={notes}
              onChange={(value) => {
                setNotesEdit(value);
                setSaved(false);
              }}
            />
          </div>
        </div>

        <aside
          className="adm-split__side admin-summary"
          aria-label="Invoice summary"
        >
          <Select
            label="Status"
            options={STATUS_OPTIONS}
            value={invoice.status}
            onChange={(value) =>
              void setStatus({
                token,
                id,
                status: value as "draft" | "sent" | "paid" | "void",
              })
            }
          />
          <div className="admin-totals">
            <div className="admin-total-row">
              <span className="admin-total-row__label">Subtotal</span>
              <span className="admin-total-row__value">
                <Money cents={invoice.totals.subtotalCents} />
              </span>
            </div>
            <div className="admin-total-row">
              <span className="admin-total-row__label">
                Tax rate {(invoice.taxRateBasisPoints / 100).toFixed(2)}%
              </span>
              <span className="admin-total-row__value">
                <Money cents={invoice.totals.taxCents} />
              </span>
            </div>
            <div className="admin-total-row admin-total-row--balance">
              <span className="admin-total-row__label">Balance due</span>
              <span className="admin-total-row__value">
                <Money cents={invoice.totals.balanceCents} />
              </span>
            </div>
          </div>

          <div className="admin-actions admin-actions--stack">
            {isQuote ? (
              <DateField
                id="quote-valid-until"
                label="Quote valid until"
                hint="Prints on this PDF only. Starts 7 days after the Issued date."
                value={validUntil}
                onChange={setValidUntilEdit}
                min={dayOf(now)}
                problem={validUntilProblem}
                reveal={dates.attempt}
                required
              />
            ) : null}
            <DownloadPdfButton
              before={datesReady}
              generate={download}
              filename={`${invoice.number}.pdf`}
            />
            <Button
              variant="secondary"
              onClick={() => {
                if (dueDateReady()) void save();
              }}
              disabled={saved}
            >
              {saved ? "Saved" : "Save changes"}
            </Button>
            <Button
              variant="secondary"
              onClick={async () => {
                if (!dueDateReady()) return;
                await save();
                onOpenSlip(await makeSlip({ token, invoiceId: id }));
              }}
            >
              <Icon name="truck" /> Make packing slip
            </Button>
          </div>
        </aside>
      </div>

      <div className="admin-sticky-total">
        <span className="admin-sticky-total__label">Balance due</span>
        <span className="admin-sticky-total__value">
          <Money cents={invoice.totals.balanceCents} />
        </span>
      </div>
    </>
  );
}

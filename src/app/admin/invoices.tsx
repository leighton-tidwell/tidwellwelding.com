"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useMemo, useState } from "react";
import { Button, Icon, Select } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { hasPayment } from "../../../convex/lib/archive";
import type { Root } from "../../../convex/lib/archiveAll";
import { dayOf, dayProblem } from "../../../convex/lib/dates";
import {
  daysLate,
  type InvoiceStatus,
  invoiceStanding,
} from "../../../convex/lib/documentStatus";
import { owedOn } from "../../../convex/lib/overview";
import { useDateGate } from "./date-field";
import DocumentEditor from "./document-editor";
import { formatDay, isSettled } from "./figures";
import {
  ArchivedOn,
  FilteredList,
  type FilterProps,
  RowMarks,
} from "./filter-bar";
import { ScreenLink } from "./links";
import { type Facts, textOf } from "./list-filters";
import {
  type Back,
  countOf,
  Dotted,
  EmptyState,
  LoadingState,
  Money,
  RecordGone,
  Stamp,
  StatStrip,
  StatusMark,
} from "./shell";
import { useUnsavedChanges } from "./unsaved-changes";
import { useWork } from "./use-work";

const STATUS_OPTIONS: { value: InvoiceStatus; label: string }[] = [
  { value: "draft", label: "Draft" },
  { value: "sent", label: "Sent" },
  { value: "paid", label: "Paid" },
  { value: "void", label: "Void" },
];

type InvoiceRow = FunctionReturnType<typeof api.invoices.list>[number] & {
  standing: string;
  /** Whole days past its due date, while it is overdue. */
  late?: number;
};

export const invoiceFacts = (invoice: InvoiceRow): Omit<Facts, "row"> => ({
  text: textOf([
    invoice.number,
    invoice.customerName,
    invoice.jobTitle,
    invoice.customerPo,
  ]),
  status: invoice.standing,
  customer: invoice.customerId,
  name: invoice.customerName,
  day: dayOf(invoice.issuedAt),
  // Without a due date it is due on receipt.
  due: isSettled(invoice.status) ? null : (invoice.dueAt ?? invoice.issuedAt),
  late: invoice.late,
  cents: invoice.totals.totalCents,
  leftCents: owedOn(invoice),
  archived: invoice.archived,
});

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
  type Invoice = (typeof invoices)[number];
  const sum = (
    keep: (invoice: Invoice) => boolean,
    centsOf: (invoice: Invoice) => number = owedOn,
  ) =>
    invoices
      .filter(keep)
      .reduce((total, invoice) => total + centsOf(invoice), 0);
  const overdue = sum((invoice) => invoiceStanding(invoice, now) === "overdue");
  return [
    {
      label: "Outstanding",
      value: <Money cents={sum(() => true)} />,
    },
    {
      label: "Overdue",
      value: <Money cents={overdue} />,
      tone: overdue > 0 ? ("accent" as const) : undefined,
    },
    {
      label: "In draft",
      value: (
        <Money
          cents={sum(
            (invoice) => invoice.status === "draft",
            (invoice) => invoice.totals.balanceCents,
          )}
        />
      ),
    },
    {
      label: "Paid",
      value: invoices.filter((invoice) => invoice.status === "paid").length,
      tone: "ok" as const,
    },
  ];
}

/** Starts a blank invoice for a customer. Its own component, so the customers
 * are only asked for when it shows: the server refuses them, and the screen
 * with them, to someone without `businesses.read`. */
function NewInvoice({
  token,
  onOpen,
}: {
  token: string;
  onOpen: (id: Id<"invoices">) => void;
}) {
  const customers = useQuery(api.customers.list, { token });
  const create = useMutation(api.invoices.create);
  const { busy, error, run } = useWork();
  const [customerId, setCustomerId] = useState("");
  const gate = useDateGate();
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: customerId === "",
  });
  const problem = customerId === "" ? "Pick a customer." : null;
  const customerOptions = useMemo(
    () =>
      (customers ?? [])
        .filter((c) => c.status === "active")
        .map((c) => ({ value: c._id, label: c.name })),
    [customers],
  );

  return (
    <section
      className="admin-card adm-split__side"
      aria-labelledby="new-invoice"
    >
      <h2 className="admin-card__title" id="new-invoice">
        Start a new invoice
      </h2>
      <p className="admin-note admin-card__lede">
        For work on a job, start from the job or its quote instead, so the
        invoice shows up there.
      </p>
      {customers === undefined ? null : customerOptions.length === 0 ? (
        <p className="admin-note">Add a customer first, then bill them here.</p>
      ) : (
        <div className="admin-start">
          <Select
            id="new-invoice-customer"
            required
            error={gate.attempt > 0 ? (problem ?? undefined) : undefined}
            label="Customer"
            options={customerOptions}
            placeholder="Pick a customer"
            value={customerId}
            onChange={(next) => {
              setCustomerId(next);
              markEdited();
            }}
          />
          <Button
            ariaBusy={busy}
            onClick={() => {
              if (!gate.ready([{ id: "new-invoice-customer", problem }])) {
                return;
              }
              void run(async () => {
                const id = await sendEdits(() =>
                  create({
                    token,
                    for: { customerId: customerId as Id<"customers"> },
                  }),
                );
                onOpen(id);
              }, "The invoice was not created. Try again.");
            }}
          >
            <Icon name="plus" /> Create invoice
          </Button>
          {error ? (
            <p className="admin-gate__error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}

export function InvoiceList({
  token,
  onOpen,
  readsCustomers,
  ...filtering
}: FilterProps & {
  token: string;
  onOpen: (id: Id<"invoices">) => void;
  /** Holds `businesses.read`, which picking a customer to bill needs. */
  readsCustomers: boolean;
}) {
  const invoices = useQuery(api.invoices.list, { token });
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());

  const rows = useMemo(
    () =>
      invoices?.map((invoice): InvoiceRow => {
        const standing = invoiceStanding(invoice, now);
        return {
          ...invoice,
          standing,
          late:
            standing === "overdue" && invoice.dueAt !== undefined
              ? daysLate(invoice.dueAt, now)
              : undefined,
        };
      }),
    [invoices, now],
  );
  const live = rows?.filter(
    (invoice) => !invoice.archived && invoice.status !== "void",
  );

  return (
    <FilteredList
      {...filtering}
      rows={rows}
      facts={invoiceFacts}
      meta={invoices?.length === 0 ? "Every bill the shop sends." : undefined}
      stats={
        live && invoices?.length ? (
          <StatStrip stats={invoiceStats(live, now)} />
        ) : null
      }
      empty={
        <EmptyState title="No invoices yet">
          {readsCustomers
            ? "Make one from an accepted quote, or start a blank one here for a customer."
            : "Make one from an accepted quote."}
        </EmptyState>
      }
      side={
        readsCustomers ? (
          <NewInvoice token={token} onOpen={onOpen} />
        ) : undefined
      }
    >
      {(shown) => (
        <div className="admin-list admin-list--invoices admin-list--bills">
          <div className="admin-list__head" aria-hidden="true">
            <span>Invoice</span>
            <span>Customer</span>
            <span className="admin-list__num">Total</span>
            <span>Status</span>
          </div>
          {shown.map((invoice) => (
            <ScreenLink
              key={invoice._id}
              to={{ name: "invoice", id: invoice._id }}
              className={
                invoice.status === "void"
                  ? "admin-row admin-row--void"
                  : "admin-row"
              }
              onOpen={() => onOpen(invoice._id)}
            >
              <span className="admin-row__id">{invoice.number}</span>
              <span className="admin-row__main">
                <span className="admin-row__title">{invoice.customerName}</span>
                <span className="admin-row__meta">
                  <Dotted
                    parts={[
                      invoice.dueAt === undefined
                        ? "Due on receipt"
                        : `Due ${formatDay(invoice.dueAt)}${
                            invoice.late === undefined
                              ? ""
                              : `, ${countOf(invoice.late, "day")} late`
                          }`,
                      invoice.jobTitle ?? "No job",
                    ]}
                  />
                </span>
                <ArchivedOn away={invoice.putAway} />
              </span>
              <span
                className={
                  Math.abs(invoice.totals.totalCents) >= 100_000_000
                    ? "admin-row__amount admin-row__amount--long"
                    : "admin-row__amount"
                }
              >
                <Money cents={invoice.totals.totalCents} />
              </span>
              <RowMarks archived={invoice.archived}>
                <StatusMark status={invoice.standing} />
              </RowMarks>
            </ScreenLink>
          ))}
        </div>
      )}
    </FilteredList>
  );
}

export function InvoiceEditor({
  token,
  id,
  canArchive,
  onOpenRoot,
  canMakeSlip,
  back,
  onOpenQuote,
  onOpenProposal,
  onOpenSlip,
  onOpenJob,
  onOpenCustomer,
}: {
  token: string;
  id: Id<"invoices">;
  canArchive: boolean;
  onOpenRoot: (root: Root) => void;
  canMakeSlip: boolean;
  back: Back;
  onOpenQuote: (id: Id<"shopQuotes">) => void;
  onOpenProposal: (id: Id<"shopQuotes">) => void;
  onOpenSlip: (id: Id<"packingSlips">) => void;
  onOpenJob?: (id: Id<"jobs">) => void;
  onOpenCustomer?: (id: Id<"customers">) => void;
}) {
  const invoice = useQuery(api.invoices.get, { token, id });
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());
  const update = useMutation(api.invoices.update);
  const setStatus = useMutation(api.invoices.setStatus);
  const generatePdf = useAction(api.invoicePdfAction.generate);
  const makeSlip = useMutation(api.packingSlips.createFromInvoice);

  if (invoice === undefined) return <LoadingState rows={5} />;
  if (invoice === null) return <RecordGone noun="invoice" back={back} />;

  const { quote, milestone, milestoneName } = invoice;
  return (
    <DocumentEditor
      token={token}
      doc={invoice}
      noun="invoice"
      record={{ kind: "invoice", id }}
      canArchive={
        canArchive && (invoice.archivedAt !== undefined || !hasPayment(invoice))
      }
      onOpenRoot={onOpenRoot}
      personNote={`The person is whoever is ticked "Send invoices to this person" there.${invoice.job ? " If nobody is, it is the job's point of contact." : ""}`}
      back={back}
      cells={[
        { label: "Bill to", value: invoice.sendTo.name, wide: true },
        { label: "Issued", value: formatDay(invoice.issuedAt) },
        {
          label: "Due",
          value:
            invoice.dueAt === undefined
              ? "On receipt"
              : formatDay(invoice.dueAt),
        },
      ]}
      origin={
        quote ? (
          <p className="admin-note admin-origin">
            {!milestone
              ? "Made from quote"
              : milestoneName
                ? `Milestone: ${milestoneName}, from proposal`
                : "Milestone of proposal"}{" "}
            <ScreenLink
              className="admin-linkish adm-nowrap"
              to={{ name: milestone ? "proposal" : "quote", id: quote._id }}
              onOpen={() =>
                (milestone ? onOpenProposal : onOpenQuote)(quote._id)
              }
            >
              {quote.number}
            </ScreenLink>
          </p>
        ) : null
      }
      date={{
        id: "invoice-due-date",
        label: "Due date",
        hint: "When the customer should pay by. Prints on the invoice.",
        saved: invoice.dueAt,
        check: (day) =>
          dayProblem(day, {
            required: true,
            notBefore: {
              day: dayOf(invoice.issuedAt),
              message: `The due date cannot be before the invoice date, ${formatDay(invoice.issuedAt)}.`,
            },
          }),
      }}
      status={{
        value: invoice.status,
        mark: isSettled(invoice.status) ? (
          <Stamp status={invoice.status} />
        ) : (
          <StatusMark status={invoiceStanding(invoice, now)} />
        ),
        options: STATUS_OPTIONS,
        hint: hasPayment(invoice)
          ? "It has a payment on it, so it can't be archived."
          : undefined,
        set: (status, reason, totalCents) =>
          setStatus({
            token,
            id,
            status: status as InvoiceStatus,
            reason,
            was: invoice.status,
            totalCents,
          }),
      }}
      totalLabel="Balance due"
      save={({ date, were: { date: dateWas, ...were } = {}, ...patch }) =>
        update({
          token,
          id,
          ...patch,
          // Never null: its box can't be saved empty.
          ...(date ? { dueAt: date } : {}),
          were: { ...were, dueAt: dateWas },
        })
      }
      priceLocked={
        milestone
          ? "This invoice bills a proposal milestone, so its price can't be changed. Bill extra work on a new invoice."
          : undefined
      }
      generate={() => generatePdf({ token, id })}
      actions={
        // A milestone is a share of the price, not things to pack.
        canMakeSlip && !milestone && invoice.status !== "void"
          ? [
              {
                label: "Make packing slip",
                icon: "truck",
                run: async () =>
                  onOpenSlip(await makeSlip({ token, invoiceId: id })),
              },
            ]
          : []
      }
      onOpenJob={onOpenJob}
      onOpenCustomer={onOpenCustomer}
    />
  );
}

"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { Button, Icon, Select } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { dayOf, dayProblem } from "../../../convex/lib/dates";
import {
  type InvoiceStatus,
  invoiceStanding,
} from "../../../convex/lib/documentStatus";
import { useDateGate } from "./date-field";
import DocumentEditor from "./document-editor";
import { formatDay, isSettled } from "./figures";
import { ScreenLink } from "./links";
import {
  countShown,
  Dotted,
  EmptyState,
  FilterChips,
  Filtered,
  LoadingState,
  Money,
  PageHeader,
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

/** Whether it has gone to the customer and stands. */
const isBilled = (status: InvoiceStatus) =>
  status === "sent" || status === "paid";

const FILTERS = [
  { value: "", label: "All" },
  ...STATUS_OPTIONS.flatMap((option) =>
    option.value === "sent"
      ? [option, { value: "overdue", label: "Overdue" }]
      : [option],
  ),
  { value: "archived", label: "Archived" },
];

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
  const overdue = sum((invoice) => invoiceStanding(invoice, now) === "overdue");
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

export function InvoiceList({
  token,
  show,
  onShow,
  onOpen,
}: {
  token: string;
  /** The filter picked, "" for none. */
  show: string;
  onShow: (show: string) => void;
  onOpen: (id: Id<"invoices">) => void;
}) {
  const invoices = useQuery(api.invoices.list, { token });
  const customers = useQuery(api.customers.list, { token });
  const create = useMutation(api.invoices.create);
  const { busy, error, run } = useWork();
  const [customerId, setCustomerId] = useState("");
  const gate = useDateGate();
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: customerId === "",
  });
  const problem = customerId === "" ? "Pick a customer." : null;
  // Read once per mount: "overdue" only has to be right to the day.
  const [now] = useState(() => Date.now());

  const customerOptions = useMemo(
    () =>
      (customers ?? [])
        .filter((c) => c.status === "active")
        .map((c) => ({ value: c._id, label: c.name })),
    [customers],
  );
  const kept = (invoices ?? []).filter((invoice) => !invoice.archived);
  // Void ones are never money owed, so they show only when asked for.
  const live = kept.filter((invoice) => invoice.status !== "void");
  const under = (filter: string) => {
    if (filter === "") return live;
    if (filter === "archived") return invoices?.filter((i) => i.archived) ?? [];
    return kept.filter(
      (i) => i.status === filter || invoiceStanding(i, now) === filter,
    );
  };
  const shown = under(show);

  return (
    <>
      <PageHeader
        title="Invoices"
        meta={
          invoices === undefined || invoices.length === 0
            ? "Every bill the shop sends."
            : countShown(show, live.length, under("archived").length, "invoice")
        }
      />

      {invoices !== undefined && invoices.length > 0 ? (
        <StatStrip stats={invoiceStats(live, now)} />
      ) : null}

      <div className="adm-split adm-split--list">
        <div className="adm-split__main">
          {invoices === undefined ? (
            <LoadingState />
          ) : invoices.length === 0 ? (
            <EmptyState title="No invoices yet">
              Make one from an accepted quote, or start a blank one here for a
              customer.
            </EmptyState>
          ) : (
            <>
              <FilterChips
                label="Filter invoices by status"
                value={show}
                onChange={onShow}
                options={FILTERS.map((option) => ({
                  ...option,
                  count: under(option.value).length,
                }))}
              />

              <Filtered
                what="invoices"
                show={show}
                onShow={onShow}
                empty={shown.length === 0}
              >
                <div className="admin-list admin-list--invoices">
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
                        <span className="admin-row__title">
                          {invoice.customerName}
                        </span>
                        <span className="admin-row__meta">
                          <Dotted
                            parts={[
                              invoice.dueAt === undefined
                                ? "Due on receipt"
                                : `Due ${formatDay(invoice.dueAt)}`,
                              invoice.jobTitle ?? "No job",
                            ]}
                          />
                        </span>
                      </span>
                      <span className="admin-row__amount">
                        <Money cents={invoice.totals.totalCents} />
                      </span>
                      <StatusMark
                        status={
                          invoice.archived
                            ? "archived"
                            : invoiceStanding(invoice, now)
                        }
                      />
                    </ScreenLink>
                  ))}
                </div>
              </Filtered>
            </>
          )}
        </div>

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
            <p className="admin-note">
              Add a customer first, then bill them here.
            </p>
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
      </div>
    </>
  );
}

export function InvoiceEditor({
  token,
  id,
  canArchive,
  canMakeSlip,
  onBack,
  onOpenQuote,
  onOpenSlip,
  onOpenJob,
  onOpenCustomer,
}: {
  token: string;
  id: Id<"invoices">;
  canArchive: boolean;
  canMakeSlip: boolean;
  onBack: () => void;
  onOpenQuote: (id: Id<"shopQuotes">) => void;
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
  const back = {
    label: "All invoices",
    to: { name: "invoices" } as const,
    onOpen: onBack,
  };
  if (invoice === null) return <RecordGone noun="invoice" back={back} />;

  const quote = invoice.quote;
  return (
    <DocumentEditor
      token={token}
      doc={invoice}
      noun="invoice"
      record={{ kind: "invoice", id }}
      // A bill that went out stays on the books until it is void.
      canArchive={
        canArchive &&
        (invoice.archivedAt !== undefined ||
          invoice.status === "draft" ||
          invoice.status === "void")
      }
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
            Made from quote{" "}
            <ScreenLink
              className="admin-linkish"
              to={{ name: "quote", id: quote._id }}
              onOpen={() => onOpenQuote(quote._id)}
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
        hint: isBilled(invoice.status)
          ? "To take this off the lists, set the status to Void."
          : undefined,
        set: (status, reason) =>
          setStatus({
            token,
            id,
            status: status as InvoiceStatus,
            reason,
            was: invoice.status,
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
      generate={() => generatePdf({ token, id })}
      actions={
        canMakeSlip && invoice.status !== "void"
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

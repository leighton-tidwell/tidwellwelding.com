"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { type ComponentProps, useMemo, useState } from "react";
import { formatMoney } from "@/lib/invoice-format";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { Root } from "../../../convex/lib/archiveAll";
import { dayOf, dayProblem } from "../../../convex/lib/dates";
import {
  canMarkExpired,
  invoiceStanding,
  isQuoteOpen,
  type QuoteStatus,
  quoteStanding,
  validUntilMessage,
} from "../../../convex/lib/documentStatus";
import { type PricedFields, totalsFor } from "../../../convex/lib/financials";
import { type Terms, termsOf } from "../../../convex/lib/proposalTerms";
import {
  DEFAULT_DAYS_TO_PAY,
  type Schedule,
} from "../../../convex/proposalMath";
import { SplitBar } from "./charts";
import { HALF_TYPED } from "./date-field";
import DocumentEditor, { TotalRow } from "./document-editor";
import {
  formatDay,
  formatValidUntil,
  NO_END_DATE,
  percentsOf,
} from "./figures";
import {
  ArchivedOn,
  FilteredList,
  type FilterProps,
  RowMarks,
} from "./filter-bar";
import { ScreenLink } from "./links";
import { type Facts, textOf } from "./list-filters";
import { type MilestoneBilling, useMilestones } from "./milestones";
import {
  type Back,
  countOf,
  Dotted,
  EmptyState,
  LoadingState,
  Money,
  RecordGone,
  StatStrip,
  StatusMark,
} from "./shell";
import { useTerms } from "./terms-fields";

const STATUS_OPTIONS: { value: QuoteStatus; label: string }[] = [
  { value: "draft", label: "Draft" },
  { value: "sent", label: "Sent" },
  { value: "expired", label: "Expired" },
  { value: "accepted", label: "Accepted" },
  { value: "declined", label: "Declined" },
];

type QuoteRow = FunctionReturnType<typeof api.shopQuotes.list>[number] & {
  standing: string;
  open: boolean;
};

export const quoteFacts = (quote: QuoteRow): Omit<Facts, "row"> => ({
  text: textOf([
    quote.number,
    quote.customerName,
    quote.jobTitle,
    quote.customerPo,
  ]),
  status: quote.standing,
  customer: quote.customerId,
  name: quote.customerName,
  day: dayOf(quote.issuedAt),
  // One with no last day comes after those that have one.
  due: quote.open ? (quote.validUntil ?? Number.MAX_SAFE_INTEGER) : null,
  cents: quote.totals.balanceCents,
  archived: quote.archived,
});

/** A proposal is a quote for a big job, with milestones. Both are kept in
 * `shopQuotes` and use these screens. */
type Kind = "quote" | "proposal";

const KINDS = {
  quote: {
    title: "Quote",
    list: "quotes",
    about: "Every price the shop gives a customer.",
    when: "Start here if they want a price first. Open a job and press New quote.",
  },
  proposal: {
    title: "Proposal",
    list: "proposals",
    about: "Prices for big jobs, paid in steps.",
    when: "Start here for a big job that is paid in steps. Open a job and press New proposal.",
  },
} as const;

/** The prices the shop has given out. What the website sends in is the Quote
 * requests screen. */
export function QuoteList({
  kind,
  token,
  onOpen,
  onOpenJobs,
  ...filtering
}: FilterProps & {
  kind: Kind;
  token: string;
  onOpen: (id: Id<"shopQuotes">) => void;
  onOpenJobs?: () => void;
}) {
  const { title, list, about, when } = KINDS[kind];
  const quotes = useQuery(
    kind === "quote" ? api.shopQuotes.list : api.shopQuotes.listProposals,
    { token },
  );
  // Read once per mount: "expired" only has to be right to the day.
  const [now] = useState(() => Date.now());

  const rows = useMemo(
    () =>
      quotes?.map((quote) => ({
        ...quote,
        standing: quoteStanding(quote, now),
        open: isQuoteOpen(quote, now),
      })),
    [quotes, now],
  );
  const live = (rows ?? []).filter((row) => !row.archived);
  const standing = (as: string) => live.filter((row) => row.standing === as);
  const count = (as: string) => standing(as).length;
  const waiting = standing("sent").reduce(
    (total, row) => total + row.totals.balanceCents,
    0,
  );

  return (
    <FilteredList
      {...filtering}
      rows={rows}
      facts={quoteFacts}
      meta={quotes?.length === 0 ? about : undefined}
      stats={
        quotes?.length ? (
          <StatStrip
            stats={[
              { label: "Waiting on them", value: <Money cents={waiting} /> },
              {
                label: "Expired",
                value: count("expired"),
                tone: count("expired") > 0 ? "accent" : undefined,
              },
              { label: "In draft", value: count("draft") },
              { label: "Accepted", value: count("accepted"), tone: "ok" },
            ]}
          />
        ) : null
      }
      empty={
        <EmptyState title={`No ${list} yet`}>
          {when}{" "}
          {onOpenJobs ? (
            <ScreenLink
              className="admin-linkish"
              to={{ name: "jobs" }}
              onOpen={onOpenJobs}
            >
              Go to jobs
            </ScreenLink>
          ) : null}
        </EmptyState>
      }
    >
      {(shown) => (
        <div className="admin-list admin-list--invoices admin-list--quotes">
          <div className="admin-list__head" aria-hidden="true">
            <span>{title}</span>
            <span>Customer</span>
            <span className="admin-list__num">Total</span>
            <span>Status</span>
          </div>
          {shown.map((quote) => (
            <ScreenLink
              key={quote._id}
              to={{ name: kind, id: quote._id }}
              className="admin-row"
              onOpen={() => onOpen(quote._id)}
            >
              <span className="admin-row__id">{quote.number}</span>
              <span className="admin-row__main">
                <span className="admin-row__title">{quote.customerName}</span>
                <span className="admin-row__meta">
                  {/* The date first: a phone cuts off the end. */}
                  <Dotted
                    parts={[formatValidUntil(quote.validUntil), quote.jobTitle]}
                  />
                </span>
                <ArchivedOn away={quote.putAway} />
              </span>
              <span className="admin-row__amount">
                <Money cents={quote.totals.balanceCents} />
              </span>
              <RowMarks archived={quote.archived}>
                <StatusMark status={quote.standing} />
              </RowMarks>
            </ScreenLink>
          ))}
        </div>
      )}
    </FilteredList>
  );
}

export function QuoteEditor({
  kind,
  token,
  id,
  onOpenRoot,
  back,
  onOpenInvoice,
  onOpenRequest,
  onOpenJob,
  onOpenCustomer,
}: {
  /** What the address calls it. Once it is loaded, it says so itself. */
  kind: Kind;
  token: string;
  id: Id<"shopQuotes">;
  onOpenRoot: (root: Root) => void;
  back: (list: "quotes" | "proposals") => Back;
  onOpenInvoice: (id: Id<"invoices">) => void;
  onOpenRequest: (id: Id<"quoteRequests">) => void;
  onOpenJob?: (id: Id<"jobs">) => void;
  onOpenCustomer?: (id: Id<"customers">) => void;
}) {
  const quote = useQuery(api.shopQuotes.get, { token, id });
  const [now] = useState(() => Date.now());
  const update = useMutation(api.shopQuotes.update);
  const setStatus = useMutation(api.shopQuotes.setStatus);
  const generatePdf = useAction(api.invoicePdfAction.generateQuote);
  const makeInvoice = useMutation(api.invoices.createFromQuote);
  const billMilestone = useMutation(api.invoices.createFromMilestone);

  if (quote === undefined) return <LoadingState rows={5} />;
  const noun = quote === null ? kind : quote.proposal ? "proposal" : "quote";
  const { title, list } = KINDS[noun];
  if (quote === null) return <RecordGone noun={noun} back={back(list)} />;

  const { request, invoice } = quote;
  // The price on the page when "Make invoice" is pressed. What is typed is saved
  // first, and `quote` is still the one from before that.
  let shown: PricedFields = quote;
  const form: ComponentProps<typeof DocumentEditor> = {
    token,
    doc: quote,
    noun,
    record: { kind: "quote", id },
    canEdit: quote.canEdit,
    canArchive: quote.canEdit,
    onOpenRoot,
    personNote: "The person is this job's point of contact.",
    back: back(list),
    cells: [
      { label: `${title} for`, value: quote.sendTo.name, wide: true },
      { label: `${title} date`, value: formatDay(quote.issuedAt) },
      {
        label: "Valid until",
        value:
          quote.validUntil === undefined
            ? NO_END_DATE
            : formatDay(quote.validUntil),
      },
    ],
    date: {
      id: "quote-valid-until",
      label: "Valid until",
      hint: "The last day this price holds. Leave empty for no end date, and the PDF prints N/A.",
      empty: NO_END_DATE,
      remove: "Remove end date",
      saved: quote.validUntil,
      check: (day) =>
        day === HALF_TYPED
          ? "Enter a full date, like 03/14/2027, or clear it for no end date."
          : dayProblem(day, {
              notBefore: {
                day: dayOf(quote.issuedAt),
                message: validUntilMessage(noun),
              },
            }),
    },
    status: {
      value: quote.status,
      mark: <StatusMark status={quoteStanding(quote, now)} />,
      options: STATUS_OPTIONS.filter(
        ({ value }) => value !== "expired" || canMarkExpired(quote),
      ),
      hint:
        quote.status === "sent" && quote.validUntil !== undefined
          ? "To mark it Expired by hand, first save it with no end date."
          : undefined,
      dropped: `Expired was not saved. Only a sent ${noun} with no Valid until date can be set to Expired.`,
      set: (status, reason, totalCents) =>
        setStatus({
          token,
          id,
          status: status as QuoteStatus,
          reason,
          was: quote.status,
          totalCents,
        }),
    },
    totalLabel: `${title} total`,
    save: async (
      { date, were: { date: dateWas, ...were } = {}, ...patch },
      seen,
    ) => {
      await update({
        token,
        id,
        ...patch,
        ...(date === undefined ? {} : { validUntil: date }),
        were: { ...were, validUntil: dateWas },
        was: seen as QuoteStatus,
      });
      if (patch.lineItems) shown = { ...quote, lineItems: patch.lineItems };
      // A date that has passed leaves it reading as expired.
      return quote.status === "expired" &&
        date &&
        quoteStanding({ status: "sent", validUntil: date }, Date.now()) ===
          "sent"
        ? { text: `Saved. This ${noun} is Sent again.`, about: "sent" }
        : null;
    },
    generate: () => generatePdf({ token, id }),
    onOpenJob,
    onOpenCustomer,
  };
  const { proposal, billing } = quote;
  if (proposal) {
    return (
      <ProposalEditor
        form={form}
        proposal={proposal}
        defaultDaysToPay={quote.defaultDaysToPay ?? DEFAULT_DAYS_TO_PAY}
        billing={
          billing && quote.status === "accepted"
            ? {
                ...billing,
                locked: billing.milestones.some(({ invoice }) => invoice),
                invoiceOf: (milestoneId) => {
                  const bill = billing.milestones.find(
                    ({ id }) => id === milestoneId,
                  )?.invoice;
                  return bill
                    ? { ...bill, standing: invoiceStanding(bill, now) }
                    : null;
                },
                bill: async (milestoneId, cents) =>
                  onOpenInvoice(
                    await billMilestone({ token, id, milestoneId, cents }),
                  ),
                onOpen: onOpenInvoice,
              }
            : null
        }
      />
    );
  }

  return (
    <DocumentEditor
      {...form}
      origin={
        request ? (
          <p className="admin-note admin-origin">
            From website request{" "}
            <ScreenLink
              className="admin-linkish"
              to={{ name: "request", id: request._id }}
              onOpen={() => onOpenRequest(request._id)}
            >
              {request.requestId}
            </ScreenLink>
          </p>
        ) : null
      }
      actions={
        invoice
          ? [
              {
                label: "Open invoice",
                number: invoice.number,
                icon: "receipt",
                run: async () => onOpenInvoice(invoice._id),
              },
            ]
          : quote.canEdit
            ? [
                {
                  label: "Make invoice",
                  icon: "receipt",
                  run: async () =>
                    onOpenInvoice(
                      await makeInvoice({
                        token,
                        quoteId: id,
                        totalCents: totalsFor(shown).totalCents,
                      }),
                    ),
                },
              ]
            : []
      }
      aside={
        request?.estimate ? (
          <WebsiteEstimate estimate={request.estimate} />
        ) : null
      }
    />
  );
}

type Billed = {
  billedCents: number;
  paidCents: number;
  leftCents: number;
  drafts: { count: number; cents: number };
};

/** The quote form with terms, and milestones, which must add up before it can be
 * sent and are billed one by one once it is accepted. */
function ProposalEditor({
  form,
  proposal,
  billing,
  defaultDaysToPay,
}: {
  form: ComponentProps<typeof DocumentEditor>;
  proposal: Schedule & { terms?: Terms };
  billing: (MilestoneBilling & Billed) | null;
  defaultDaysToPay: number;
}) {
  const closed = form.doc.archivedAt !== undefined || !form.canEdit;
  const locked = billing?.locked ?? false;
  const milestones = useMilestones(proposal, closed, billing, defaultDaysToPay);
  const terms = useTerms(termsOf(proposal), closed || locked);
  return (
    <DocumentEditor
      {...form}
      status={{
        ...form.status,
        needsReady: ["sent", "accepted"],
        options: locked
          ? form.status.options.filter(
              ({ value }) => value === form.status.value,
            )
          : form.status.options,
        dropped: locked
          ? "The status was not changed. A milestone has an invoice now."
          : form.status.dropped,
        hint: locked
          ? "To change the status, void or archive its invoices first."
          : form.status.hint,
      }}
      priceLocked={
        locked
          ? "A milestone has an invoice, so the price, milestones and terms are locked. Void or archive its invoices to change them."
          : undefined
      }
      extras={[milestones, terms]}
      aside={billing ? <BillingCard {...billing} /> : null}
    />
  );
}

/** How far the proposal has been billed and paid. */
function BillingCard({ billedCents, paidCents, leftCents, drafts }: Billed) {
  const parts = [
    { tone: "paid", label: "Paid", cents: paidCents },
    { tone: "open", label: "Billed, not paid", cents: billedCents - paidCents },
    { tone: "left", label: "Left to bill", cents: leftCents },
  ] as const;
  const shares = percentsOf(parts.map(({ cents }) => cents));
  return (
    <section className="admin-card adm-strip" aria-labelledby="billing">
      <h2 className="admin-card__title" id="billing">
        Billing
      </h2>
      <SplitBar parts={parts} />
      <div className="admin-totals">
        {parts.map(({ tone, label, cents }, i) => (
          <TotalRow
            key={tone}
            tone={tone}
            label={`${label} (${shares[i]})`}
            cents={cents}
          />
        ))}
      </div>
      {drafts.count > 0 && (
        <p className="admin-note">
          {countOf(drafts.count, "draft invoice")} for{" "}
          {formatMoney(drafts.cents)} not counted until sent.
        </p>
      )}
    </section>
  );
}

/** What the website told the customer, and what it could not tell from the
 * request, beside the price a person is about to put their name to. */
function WebsiteEstimate({
  estimate,
}: {
  estimate: { dollarsLow: number; dollarsHigh: number; questions: string[] };
}) {
  return (
    <section className="admin-card" aria-labelledby="website-estimate">
      <h2 className="admin-card__title" id="website-estimate">
        Website estimate
      </h2>
      <p className="admin-sendto">
        <strong>
          <Money cents={estimate.dollarsLow * 100} />–
          <Money cents={estimate.dollarsHigh * 100} />
        </strong>
      </p>
      <p className="admin-note">
        A rough range from the website, not a price. The lines started from it,
        so check each one before you send this.
      </p>
      {estimate.questions.length > 0 ? (
        <>
          <h3 className="adm-subhead">Worth asking</h3>
          <ul className="admin-quote-lines">
            {estimate.questions.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

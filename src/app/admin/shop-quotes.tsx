"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { dayOf, dayProblem } from "../../../convex/lib/dates";
import {
  canMarkExpired,
  type QuoteStatus,
  quoteStanding,
  VALID_UNTIL_MESSAGE,
} from "../../../convex/lib/documentStatus";
import { HALF_TYPED } from "./date-field";
import DocumentEditor from "./document-editor";
import { formatDay, formatValidUntil, NO_END_DATE } from "./figures";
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
  StatStrip,
  StatusMark,
} from "./shell";

const STATUS_OPTIONS: { value: QuoteStatus; label: string }[] = [
  { value: "draft", label: "Draft" },
  { value: "sent", label: "Sent" },
  { value: "expired", label: "Expired" },
  { value: "accepted", label: "Accepted" },
  { value: "declined", label: "Declined" },
];

const FILTERS = [
  { value: "", label: "All" },
  ...STATUS_OPTIONS,
  { value: "archived", label: "Archived" },
];

/** The prices the shop has given out. What the website sends in is the Quote
 * requests screen. */
export function QuoteList({
  token,
  show,
  onShow,
  onOpen,
  onOpenJobs,
}: {
  token: string;
  /** The filter picked, "" for none. */
  show: string;
  onShow: (show: string) => void;
  onOpen: (id: Id<"shopQuotes">) => void;
  onOpenJobs?: () => void;
}) {
  const quotes = useQuery(api.shopQuotes.list, { token });
  // Read once per mount: "expired" only has to be right to the day.
  const [now] = useState(() => Date.now());

  const rows = (quotes ?? []).map((quote) => ({
    ...quote,
    standing: quoteStanding(quote, now),
  }));
  const live = rows.filter((row) => !row.archived);
  const under = (filter: string) => {
    if (filter === "") return live;
    if (filter === "archived") return rows.filter((row) => row.archived);
    return live.filter((row) => row.standing === filter);
  };
  const count = (filter: string) => under(filter).length;
  const waiting = under("sent").reduce(
    (total, row) => total + row.totals.balanceCents,
    0,
  );
  const shown = under(show);

  return (
    <>
      <PageHeader
        title="Quotes"
        meta={
          rows.length === 0
            ? "Every price the shop gives a customer."
            : countShown(show, live.length, count("archived"), "quote")
        }
      />

      {quotes === undefined ? (
        <LoadingState />
      ) : rows.length === 0 ? (
        <EmptyState title="No quotes yet">
          Start here if they want a price first. Open a job and press New quote.{" "}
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
      ) : (
        <>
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
          <FilterChips
            label="Filter quotes by status"
            value={show}
            onChange={onShow}
            options={FILTERS.map((option) => ({
              ...option,
              count: count(option.value),
            }))}
          />
          <Filtered
            what="quotes"
            show={show}
            onShow={onShow}
            empty={shown.length === 0}
          >
            <div className="admin-list admin-list--invoices">
              <div className="admin-list__head" aria-hidden="true">
                <span>Quote</span>
                <span>Customer</span>
                <span className="admin-list__num">Total</span>
                <span>Status</span>
              </div>
              {shown.map((quote) => (
                <ScreenLink
                  key={quote._id}
                  to={{ name: "quote", id: quote._id }}
                  className="admin-row"
                  onOpen={() => onOpen(quote._id)}
                >
                  <span className="admin-row__id">{quote.number}</span>
                  <span className="admin-row__main">
                    <span className="admin-row__title">
                      {quote.customerName}
                    </span>
                    <span className="admin-row__meta">
                      {/* The date first: a phone cuts off the end. */}
                      <Dotted
                        parts={[
                          formatValidUntil(quote.validUntil),
                          quote.jobTitle,
                        ]}
                      />
                    </span>
                  </span>
                  <span className="admin-row__amount">
                    <Money cents={quote.totals.balanceCents} />
                  </span>
                  <StatusMark
                    status={quote.archived ? "archived" : quote.standing}
                  />
                </ScreenLink>
              ))}
            </div>
          </Filtered>
        </>
      )}
    </>
  );
}

export function QuoteEditor({
  token,
  id,
  canArchive,
  onBack,
  onOpenInvoice,
  onOpenRequest,
  onOpenJob,
  onOpenCustomer,
}: {
  token: string;
  id: Id<"shopQuotes">;
  canArchive: boolean;
  onBack: () => void;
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

  if (quote === undefined) return <LoadingState rows={5} />;
  const back = {
    label: "All quotes",
    to: { name: "quotes" } as const,
    onOpen: onBack,
  };
  if (quote === null) return <RecordGone noun="quote" back={back} />;

  const { request, invoice } = quote;
  return (
    <DocumentEditor
      token={token}
      doc={quote}
      noun="quote"
      record={{ kind: "quote", id }}
      canArchive={canArchive}
      personNote="The person is this job's point of contact."
      back={back}
      cells={[
        { label: "Quote for", value: quote.sendTo.name, wide: true },
        { label: "Quote date", value: formatDay(quote.issuedAt) },
        {
          label: "Valid until",
          value:
            quote.validUntil === undefined
              ? NO_END_DATE
              : formatDay(quote.validUntil),
        },
      ]}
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
      date={{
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
                  message: VALID_UNTIL_MESSAGE,
                },
              }),
      }}
      status={{
        value: quote.status,
        mark: <StatusMark status={quoteStanding(quote, now)} />,
        options: STATUS_OPTIONS.filter(
          ({ value }) => value !== "expired" || canMarkExpired(quote),
        ),
        hint:
          quote.status === "sent" && quote.validUntil !== undefined
            ? "To mark it Expired by hand, first save it with no end date."
            : undefined,
        dropped:
          "Expired was not saved. Only a sent quote with no Valid until date can be set to Expired.",
        set: (status, reason) =>
          setStatus({
            token,
            id,
            status: status as QuoteStatus,
            reason,
            was: quote.status,
          }),
      }}
      totalLabel="Quote total"
      save={async ({
        date,
        were: { date: dateWas, ...were } = {},
        ...patch
      }) => {
        await update({
          token,
          id,
          ...patch,
          ...(date === undefined ? {} : { validUntil: date }),
          were: { ...were, validUntil: dateWas },
          was: quote.status,
        });
        // A date that has passed leaves it reading as expired.
        return quote.status === "expired" &&
          date &&
          quoteStanding({ status: "sent", validUntil: date }, Date.now()) ===
            "sent"
          ? { text: "Saved. This quote is Sent again.", about: "sent" }
          : null;
      }}
      generate={() => generatePdf({ token, id })}
      actions={[
        invoice
          ? {
              label: "Open invoice",
              number: invoice.number,
              icon: "receipt",
              run: async () => onOpenInvoice(invoice._id),
            }
          : {
              label: "Make invoice",
              icon: "receipt",
              run: async () =>
                onOpenInvoice(await makeInvoice({ token, quoteId: id })),
            },
      ]}
      aside={
        request?.estimate ? (
          <WebsiteEstimate estimate={request.estimate} />
        ) : null
      }
      onOpenJob={onOpenJob}
      onOpenCustomer={onOpenCustomer}
    />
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

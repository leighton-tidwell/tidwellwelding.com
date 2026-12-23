"use client";

import { useEffect, useRef } from "react";
import { Button, Icon } from "@/components/ds";
import { formatMoney } from "@/lib/invoice-format";
import { mailtoHref } from "@/lib/mailto";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatPhone } from "../../../convex/emailTemplates";
import { RecordForms, RecordHeader } from "./archive";
import DownloadPdfButton from "./download-pdf-button";
import { formatClock, formatDay } from "./figures";
import { useFocusOnOpen } from "./focus";
import { ScreenLink } from "./links";
import { Email, StatusMark, TitleBlock } from "./shell";

/** Mirrors what convex/adminQuotes.get returns. Kept as an explicit prop type
 * rather than inferred from the API so this stays a plain presentational
 * component: it never queries, which is what makes it testable with fixtures. */
export type QuoteFile = {
  name: string;
  contentType: string;
  size: number;
  competitor: boolean;
  url: string | null;
};

export type QuoteEstimate = {
  title: string;
  summary: string;
  lineItems: { task: string; crew: number; hours: number }[];
  hoursLow: number;
  hoursHigh: number;
  dollarsLow: number;
  dollarsHigh: number;
  confidence: "high" | "medium" | "low";
  questions: string[];
};

/** The request's two outward links, as the server reports them. Null means the
 * step has not happened — or that the linked row was deleted, which reads the
 * same way here: there is nothing to open. */
export type RequestCustomerLink = { _id: string; name: string };
export type RequestQuoteLink = {
  _id: string;
  number: string;
  status: string;
};

/**
 * What the operator can do with a request, handed in rather than queried so
 * this stays a presentational component. Omit it and the card still shows what
 * the request is linked to, just without the buttons.
 */
export type RequestActions = {
  /** Left out, like `onCreateQuote`, when this person's role may not. */
  onCreateCustomer?: () => void;
  onCreateQuote?: () => void;
  onOpenCustomer: (id: string) => void;
  onOpenQuote: (id: string) => void;
  /** A mutation is in flight; the buttons go quiet so it cannot double-fire. */
  busy?: boolean;
  error?: string;
  /** Someone with this request's name is already in the customer book, so the
   * operator has to say whether it is the same person. */
  nameConflict?: { customerId: string; customerName: string } | null;
  onLinkExistingCustomer?: () => void;
  onCreateSeparateCustomer?: () => void;
};

export type RequestDetailData = {
  requestId: string;
  name: string;
  company?: string;
  phone: string;
  email?: string;
  job: {
    type: string;
    material?: string;
    desc: string;
    dims?: string;
    thickness?: string;
    quantity?: string;
    timeline?: string;
    location?: string;
    compQuote?: string;
    photoNames?: string[];
  };
  files: QuoteFile[];
  estimate: QuoteEstimate | null;
  slot: string;
  status: string;
  archived: boolean;
  createdAt: number;
  customer: RequestCustomerLink | null;
  quote: RequestQuoteLink | null;
};

/** Human size for the attachment rows. Bytes are what storage reports. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="admin-field">
      <span className="admin-field__label">{label}</span>
      <span className="admin-field__value">{value}</span>
    </div>
  );
}

/** The estimate adds hours up, which can leave 10.799999999999999. */
function hoursText(hours: number): string {
  return String(Math.round(hours * 10) / 10);
}

/** Only the details the customer actually filled in, in the order the form
 * asks for them. Blank optional answers are left out rather than printed as
 * empty rows — a short request should read short, not full of holes. */
function jobFields(job: RequestDetailData["job"]): [string, string][] {
  const rows: [string, string][] = [["Job type", job.type]];
  const optional: [string, string | undefined][] = [
    ["Material", job.material],
    ["Dimensions", job.dims],
    ["Thickness", job.thickness],
    ["Quantity", job.quantity],
    ["Timeline", job.timeline],
    ["Location", job.location],
    ["Competitor quote", job.compQuote],
  ];
  for (const [label, value] of optional) {
    if (value !== undefined && value.trim() !== "") rows.push([label, value]);
  }
  return rows;
}

/**
 * Where a request stops being an inbox item. Shows what the request has already
 * been turned into, and offers the step that has not happened yet — a customer
 * first, because a quote needs somebody to send it to.
 */
function WorkCard({
  request,
  actions,
}: {
  request: RequestDetailData;
  actions?: RequestActions;
}) {
  const conflict = actions?.nameConflict ?? null;
  const busy = actions?.busy === true;
  // The buttons keep the focus while one works, so they can still be pressed.
  const unlessBusy = (act: (() => void) | undefined) => () => {
    if (!busy) act?.();
  };
  const onCreateCustomer =
    request.customer === null ? actions?.onCreateCustomer : undefined;
  const onCreateQuote =
    request.quote === null ? actions?.onCreateQuote : undefined;

  // Saving the customer removes the button that was pressed, so the focus
  // would fall back to the top of the page.
  const heading = useRef<HTMLHeadingElement>(null);
  const hadCustomer = useRef(request.customer !== null);
  useEffect(() => {
    const has = request.customer !== null;
    if (has && !hadCustomer.current) heading.current?.focus();
    hadCustomer.current = has;
  }, [request.customer]);

  return (
    <section
      className="admin-card admin-summary adm-split__side"
      aria-labelledby="turn-into-work"
    >
      <h2
        className="admin-card__title"
        id="turn-into-work"
        ref={heading}
        tabIndex={-1}
      >
        Turn this into work
      </h2>
      <p className="admin-sr-only" role="status">
        {request.customer === null
          ? ""
          : `${request.customer.name} is saved as the customer.`}
      </p>

      <div className="admin-fields">
        <div className="admin-field">
          <span className="admin-field__label">Customer</span>
          <span className="admin-field__value">
            {request.customer === null ? (
              "Not saved yet"
            ) : actions === undefined ? (
              request.customer.name
            ) : (
              <ScreenLink
                className="admin-linkish"
                to={{
                  name: "customer",
                  id: request.customer._id as Id<"customers">,
                }}
                onOpen={() =>
                  actions.onOpenCustomer(request.customer?._id ?? "")
                }
              >
                {request.customer.name}
              </ScreenLink>
            )}
          </span>
        </div>
        <div className="admin-field">
          <span className="admin-field__label">Quote</span>
          <span className="admin-field__value">
            {request.quote === null ? (
              "None made yet"
            ) : actions === undefined ? (
              request.quote.number
            ) : (
              <ScreenLink
                className="admin-linkish"
                to={{
                  name: "quote",
                  id: request.quote._id as Id<"shopQuotes">,
                }}
                onOpen={() => actions.onOpenQuote(request.quote?._id ?? "")}
              >
                {request.quote.number}
              </ScreenLink>
            )}
          </span>
        </div>
      </div>

      {conflict !== null ? (
        <NameConflict
          name={conflict.customerName}
          busy={busy}
          onSame={unlessBusy(() => actions?.onLinkExistingCustomer?.())}
          onDifferent={unlessBusy(() => actions?.onCreateSeparateCustomer?.())}
        />
      ) : onCreateCustomer || onCreateQuote ? (
        <div className="admin-actions">
          {onCreateCustomer ? (
            <Button
              size="sm"
              ariaBusy={busy}
              onClick={unlessBusy(onCreateCustomer)}
            >
              <Icon name="user" /> Save as customer
            </Button>
          ) : null}
          {onCreateQuote ? (
            <Button
              variant={request.customer === null ? "secondary" : "primary"}
              size="sm"
              ariaDisabled={request.customer === null}
              ariaDescribedBy={
                request.customer === null ? "quote-needs" : undefined
              }
              ariaBusy={busy}
              onClick={unlessBusy(
                request.customer === null ? undefined : onCreateQuote,
              )}
            >
              <Icon name="file-text" /> Make quote
            </Button>
          ) : null}
        </div>
      ) : null}

      {request.customer === null && conflict === null && onCreateQuote ? (
        <p className="admin-note" id="quote-needs">
          A quote needs somebody to send it to, so save the customer first. The
          estimate&rsquo;s tasks and hours come across as hourly lines for you
          to check.
        </p>
      ) : null}

      {actions?.error ? (
        <p className="admin-gate__error" role="alert">
          {actions.error}
        </p>
      ) : null}
    </section>
  );
}

/** Asked in place of the buttons, so it takes the focus from the one pressed. */
function NameConflict({
  name,
  busy,
  onSame,
  onDifferent,
}: {
  name: string;
  busy: boolean;
  onSame: () => void;
  onDifferent: () => void;
}) {
  const question = useFocusOnOpen<HTMLFieldSetElement>();
  return (
    <fieldset
      className="adm-plain-group adm-focus-start"
      aria-labelledby="name-conflict"
      ref={question}
      tabIndex={-1}
    >
      <p className="admin-note" id="name-conflict">
        A customer called {name} is already saved. Same customer, or a different
        one with the same name?
      </p>
      <div className="admin-actions">
        <Button size="sm" ariaBusy={busy} onClick={onSame}>
          <Icon name="user" /> Same customer, link them
        </Button>
        <Button
          variant="secondary"
          size="sm"
          ariaBusy={busy}
          onClick={onDifferent}
        >
          <Icon name="plus" /> Different, save a separate one
        </Button>
      </div>
    </fieldset>
  );
}

const CONFIDENCE = {
  high: "High confidence",
  medium: "Medium confidence",
  low: "Low confidence",
};

export default function RequestDetail({
  token,
  id,
  canArchive,
  request,
  onBack,
  actions,
}: {
  token: string;
  id: Id<"quoteRequests">;
  canArchive: boolean;
  request: RequestDetailData;
  onBack: () => void;
  actions?: RequestActions;
}) {
  // Names the browser listed at submit time that have no stored blob.
  // Requests taken before #17 are all of these; a newer one normally has none.
  const storedNames = new Set(request.files.map((file) => file.name));
  const unstoredNames = (request.job.photoNames ?? []).filter(
    (name) => !storedNames.has(name),
  );

  return (
    <>
      <RecordHeader
        token={token}
        record={{ kind: "request", id }}
        noun="request"
        archived={request.archived}
        canArchive={canArchive}
        status={<StatusMark status={request.status} />}
        back={{
          label: "All quote requests",
          to: { name: "requests" },
          onOpen: onBack,
        }}
        title={request.requestId}
        meta={`${request.job.type} · ${request.name}`}
      />

      <TitleBlock
        label="Request particulars"
        className="adm-tb--thirds"
        cells={[
          { label: "From", value: request.name },
          ...(request.company
            ? [{ label: "Company", value: request.company }]
            : []),
          { label: "Phone", value: formatPhone(request.phone) },
          ...(request.email
            ? [
                {
                  label: "Email",
                  value: <Email address={request.email} />,
                  wide: true,
                },
              ]
            : []),
          { label: "Callback", value: request.slot },
          {
            label: "Came in",
            value: `${formatDay(request.createdAt)}, ${formatClock(request.createdAt)}`,
          },
        ]}
      />

      <div className="adm-split adm-split--lead">
        {/* In the order a phone shows them: call them, turn it into work, then
            the rest. From 1100px the grid puts the work card beside. */}
        <div className="admin-card adm-split__lead">
          <h2 className="admin-card__title">Get back to {request.name}</h2>
          <div className="admin-actions admin-actions--flush adm-reach">
            {/* Digits only: a tel: href with the display formatting in it is
              not reliably dialable. */}
            <Button
              variant="secondary"
              size="sm"
              href={`tel:${request.phone.replace(/\D/g, "")}`}
            >
              <Icon name="phone" /> Call {formatPhone(request.phone)}
            </Button>
            {request.email ? (
              <Button
                variant="secondary"
                size="sm"
                href={mailtoHref(
                  request.email,
                  `Your quote request ${request.requestId}`,
                )}
              >
                <Icon name="mail" /> Email back
              </Button>
            ) : null}
          </div>
        </div>
        <RecordForms closed={request.archived}>
          <WorkCard request={request} actions={actions} />
        </RecordForms>
        <div className="adm-split__main">
          <div className="admin-card">
            <h2 className="admin-card__title">The job</h2>
            <p className="admin-quote-desc">{request.job.desc}</p>
            <div className="admin-fields">
              {jobFields(request.job).map(([label, value]) => (
                <Field key={label} label={label} value={value} />
              ))}
            </div>
          </div>

          <div className="admin-card">
            <h2 className="admin-card__title">Draft estimate</h2>
            {request.estimate === null ? (
              <p className="admin-note">
                No AI draft was saved with this request. Price it from the job
                details above.
              </p>
            ) : (
              <>
                <div className="admin-estimate">
                  <p className="admin-quote-range">
                    {formatMoney(request.estimate.dollarsLow * 100)} –{" "}
                    {formatMoney(request.estimate.dollarsHigh * 100)}
                  </p>
                  <span className="adm-tag">
                    {CONFIDENCE[request.estimate.confidence]}
                  </span>
                </div>
                <p className="admin-estimate__title">
                  {request.estimate.title}
                </p>
                <p className="admin-note">
                  {hoursText(request.estimate.hoursLow)}–
                  {hoursText(request.estimate.hoursHigh)} hours ·{" "}
                  {request.estimate.summary}
                </p>
                <ul className="admin-quote-lines">
                  {request.estimate.lineItems.map((line) => (
                    <li key={line.task}>
                      <span>{line.task}</span>
                      <span className="admin-row__amount">
                        {hoursText(line.hours)} hr
                        {line.crew > 1 ? ` × ${line.crew}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
                {request.estimate.questions.length > 0 ? (
                  <>
                    <h3 className="admin-card__title">Worth asking</h3>
                    <ul className="admin-quote-lines">
                      {request.estimate.questions.map((question) => (
                        <li key={question}>{question}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </>
            )}
          </div>

          <div className="admin-card">
            <h2 className="admin-card__title">Files</h2>
            {request.files.length === 0 ? (
              <p className="admin-note adm-file-names">
                {unstoredNames.length > 0
                  ? `This request listed ${unstoredNames.join(", ")}, but it came in before the site kept uploaded files. Ask for them again if you need them.`
                  : "No photos, video or drawings came with this request."}
              </p>
            ) : (
              <div className="admin-files">
                {request.files.map((file) => (
                  <div className="admin-file" key={file.name}>
                    <span className="admin-file__main">
                      <span className="admin-row__title">
                        <Icon name="paperclip" size={14} /> {file.name}
                        {file.competitor ? (
                          <>
                            {" "}
                            <span className="adm-tag">Competitor quote</span>
                          </>
                        ) : null}
                      </span>
                      <span className="admin-row__meta">
                        {file.contentType || "unknown type"} ·{" "}
                        {formatFileSize(file.size)}
                      </span>
                    </span>
                    {file.url === null ? (
                      <p className="admin-note">
                        That file is no longer in storage.
                      </p>
                    ) : (
                      <DownloadPdfButton
                        generate={fetchFile(file.url)}
                        filename={file.name}
                        label="Download"
                        what={file.name}
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
            {request.files.length > 0 && unstoredNames.length > 0 ? (
              <p className="admin-note">
                Also listed, but not stored: {unstoredNames.join(", ")}.
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}

/** Fetch a file the customer sent. The browser ignores a file name on a link to
 * another site, so the download button needs the file itself. */
function fetchFile(url: string): () => Promise<Blob> {
  return async () => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`file fetch: ${response.status}`);
    return await response.blob();
  };
}

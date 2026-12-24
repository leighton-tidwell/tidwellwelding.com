"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Root } from "../../../convex/lib/archiveAll";
import {
  type InvoiceStatus,
  invoiceStanding,
  type QuoteStatus,
  quoteStanding,
} from "../../../convex/lib/documentStatus";
import {
  JOB_STATUS_LABELS,
  type JobStatus,
} from "../../../convex/lib/jobStatus";
import type { Reason } from "../../../convex/lib/reason";
import { ParentNote } from "./archive";
import { RecordLinks } from "./customers";
import { ScreenLink, type View } from "./links";
import { NO_DRAFT, ReasonForm, type Why } from "./reason-form";
import {
  type Back,
  countOf,
  LoadingState,
  Money,
  PageHeader,
  RecordGone,
  StatusMark,
} from "./shell";

/**
 * The one screen before a customer or a job is archived, or restored, with
 * everything on it. It lists all that goes, and asks why. What goes, and what
 * stands in the way, is worked out on the server (convex/lib/archiveAll.ts).
 */

type Preview = NonNullable<FunctionReturnType<typeof api.archive.preview>>;
type Plan = Exclude<Preview["plan"], { refused: unknown }>;
type Listed = Plan["records"][number];

const GROUPS: { kind: Listed["kind"]; title: string; noun: string }[] = [
  { kind: "request", title: "Quote requests", noun: "quote request" },
  { kind: "job", title: "Jobs", noun: "job" },
  { kind: "quote", title: "Quotes", noun: "quote" },
  { kind: "proposal", title: "Proposals", noun: "proposal" },
  { kind: "invoice", title: "Invoices", noun: "invoice" },
  { kind: "slip", title: "Packing slips", noun: "packing slip" },
];

/** The server only lists what this person may open, so the id is a real one. */
const viewOf = ({ kind, id }: { kind: Listed["kind"]; id: string }) =>
  ({ name: kind, id }) as View;

/** Stands for what is on the list, or for there being none. */
const seenOf = ({ archived, plan }: Preview) =>
  `${archived} ${"refused" in plan ? "refused" : plan.seen}`;

export function ArchiveAll({
  token,
  root,
  onOpen,
  back,
  onDone,
}: {
  token: string;
  root: Root;
  onOpen: (view: View) => void;
  /** The way out when there is no such record. */
  back: Back;
  /** Runs once it is archived or restored, alone or with what was on it. */
  onDone: (done: { label: string; archived: boolean; alone: boolean }) => void;
}) {
  const live = useQuery(api.archive.preview, { token, root });
  const setAll = useMutation(api.archive.setAll);
  const [sending, setSending] = useState(false);
  const [now] = useState(() => Date.now());
  // The list must not change under the person who is reading it. One with
  // nothing to agree to yet always shows the latest.
  const [agreed, setAgreed] = useState<Preview | null>(null);
  // Where the reader goes on after asking for the new list, whichever it is.
  const list = useRef<HTMLElement>(null);
  const listRef = (node: HTMLElement | null) => {
    list.current = node;
  };
  const draft = useRef(NO_DRAFT);
  if (live && agreed === null && canGo(live)) setAgreed(live);
  const shown = agreed ?? live;
  if (live === null) return <RecordGone noun={root.kind} back={back} />;
  if (!live || !shown) return <LoadingState rows={4} />;

  const { label, archived, plan } = shown;
  const page = { name: root.kind, id: root.id } as View;
  const toRecord = {
    label: `${root.kind === "job" ? "Job" : "Customer"} ${label}`,
    to: page,
    onOpen: () => onOpen(page),
  };
  const verb = archived ? "Restore" : "Archive";
  const stuck = "refused" in plan || plan.blockers.length > 0;
  const header = (
    <PageHeader
      back={toRecord}
      title={
        <>
          {verb} {root.kind}{" "}
          {root.kind === "job" ? (
            <span className="adm-number">{label}</span>
          ) : (
            label
          )}
        </>
      }
      meta={
        stuck
          ? `Nothing has been ${verb.toLowerCase()}d.`
          : archived
            ? "Brings back everything that was archived with it."
            : "Everything on it goes with it. Nothing is deleted, and you can restore it later."
      }
    />
  );
  if ("refused" in plan) {
    return (
      <>
        {header}
        <p className="adm-archived" ref={listRef} tabIndex={-1}>
          {typeof plan.refused === "string" ? (
            plan.refused
          ) : (
            <ParentNote
              parent={plan.refused}
              onOpen={({ kind, id }) => onOpen({ name: kind, id } as View)}
            />
          )}
        </p>
      </>
    );
  }

  if (plan.blockers.length > 0) {
    return (
      <>
        {header}
        <section className="admin-card" aria-labelledby="archive-blockers">
          <h2
            className="admin-card__title"
            id="archive-blockers"
            ref={listRef}
            tabIndex={-1}
          >
            Can't be {verb.toLowerCase()}d yet
          </h2>
          <Blockers blockers={plan.blockers} onOpen={onOpen} />
        </section>
      </>
    );
  }

  const changed = !sending && seenOf(live) !== seenOf(shown);
  // By somebody else: this person's own leaves the page.
  const turned = live.archived !== archived;
  const words = {
    noun: root.kind,
    draft,
    fallback: `Nothing was ${verb.toLowerCase()}d. Try again.`,
  };
  const send = (reason: Reason) =>
    setAll({ token, root, archived: !archived, seen: plan.seen, reason });
  const why: Why = archived
    ? { ...words, kind: "words", example: "archived the wrong one", send }
    : { ...words, kind: "pick", send };

  return (
    <>
      {header}
      <div className="adm-split">
        <div className="adm-split__main">
          <section className="admin-card" aria-labelledby="archive-summary">
            <h2
              className="admin-card__title"
              id="archive-summary"
              ref={listRef}
              tabIndex={-1}
            >
              {archived ? "What comes back" : "What goes"}
            </h2>
            <Summary root={root} archived={archived} plan={plan} />
          </section>

          {GROUPS.map(({ kind, title }) => {
            const records = plan.records.filter((r) => r.kind === kind);
            if (records.length === 0) return null;
            return (
              <RecordLinks
                key={kind}
                id={`archive-${kind}`}
                title={`${title} (${records.length})`}
                kind="jobs"
                rows={records.map((record) => ({
                  key: record.id,
                  number: record.label,
                  title: record.about ?? undefined,
                  meta: record.files
                    ? countOf(record.files, "file")
                    : undefined,
                  end: <Status record={record} now={now} />,
                  to: viewOf(record),
                  open: () => onOpen(viewOf(record)),
                }))}
              />
            );
          })}
        </div>

        <section
          className="adm-split__side admin-card"
          aria-labelledby="archive-why"
        >
          <h2 className="admin-card__title" id="archive-why">
            Why are you {archived ? "restoring" : "archiving"} it?
          </h2>
          <div role="status">
            {changed ? (
              <p className="admin-note">
                {turned
                  ? `This ${root.kind} was ${live.archived ? "archived" : "restored"} since you opened the list. A reason typed here is not saved.`
                  : `Something on this ${root.kind} changed since you opened the list.`}
              </p>
            ) : null}
          </div>
          {changed ? (
            <div className="admin-actions">
              <Button
                variant="secondary"
                onClick={() => {
                  // A reason for archiving is not one for restoring.
                  if (turned) draft.current = NO_DRAFT;
                  flushSync(() => setAgreed(canGo(live) ? live : null));
                  list.current?.focus();
                }}
              >
                Show the new list
              </Button>
            </div>
          ) : null}
          <ReasonForm
            // Starts over when somebody else has archived it meanwhile.
            key={verb}
            why={why}
            yes={plan.records.length > 0 ? `${verb} all` : verb}
            no="Cancel"
            onCancel={toRecord.onOpen}
            onSend={async (work) => {
              setSending(true);
              if (await work()) {
                const alone = plan.records.length === 0;
                onDone({ label, archived: !archived, alone });
              } else setSending(false);
            }}
          />
        </section>
      </div>
    </>
  );
}

const canGo = ({ plan }: Preview) =>
  !("refused" in plan) && plan.blockers.length === 0;

/** What to deal with first. Records with the same thing in the way say it once. */
function Blockers({
  blockers,
  onOpen,
}: {
  blockers: Plan["blockers"];
  onOpen: (view: View) => void;
}) {
  const link = (blocker: Plan["blockers"][number]) => (
    <ScreenLink
      key={blocker.id}
      className="admin-linkish adm-number"
      to={viewOf(blocker)}
      onOpen={() => onOpen(viewOf(blocker))}
    >
      {blocker.label}
    </ScreenLink>
  );
  return [...new Set(blockers.map(({ why }) => why))].map((why) => {
    const links = blockers.filter((blocker) => blocker.why === why);
    return links.length === 1 ? (
      <p className="adm-blocker" key={why}>
        {links.map(link)} {why}
      </p>
    ) : (
      <div className="adm-blocker" key={why}>
        <p>Each of these {why}</p>
        <ul className="adm-goes">
          {links.map((blocker) => (
            <li key={blocker.id}>{link(blocker)}</li>
          ))}
        </ul>
      </div>
    );
  });
}

function Status({
  record: { kind, status, until },
  now,
}: {
  record: Listed;
  now: number;
}) {
  if (status === null) return null;
  const day = until ?? undefined;
  if (kind === "quote" || kind === "proposal") {
    const quote = { status: status as QuoteStatus, validUntil: day };
    return <StatusMark status={quoteStanding(quote, now)} />;
  }
  if (kind === "invoice") {
    const invoice = { status: status as InvoiceStatus, dueAt: day };
    return <StatusMark status={invoiceStanding(invoice, now)} />;
  }
  return kind === "job" ? (
    <span className={`adm-status adm-status--job-${status}`}>
      {JOB_STATUS_LABELS[status as JobStatus]}
    </span>
  ) : (
    <StatusMark status={status} />
  );
}

/** How much of each kind, the money, and who is working on it now. */
function Summary({
  root,
  archived,
  plan,
}: {
  root: Root;
  archived: boolean;
  plan: Plan;
}) {
  const counts = GROUPS.flatMap(({ kind, noun }) => {
    const count = plan.records.filter((r) => r.kind === kind).length;
    return count > 0 ? [countOf(count, noun)] : [];
  });
  const jobs =
    plan.records.filter((r) => r.kind === "job").length +
    (root.kind === "job" ? 1 : 0);
  const files = plan.records.reduce((sum, r) => sum + r.files, 0);
  if (files > 0) counts.push(countOf(files, "file"));
  const names = plan.clockedIn.map((name) => name ?? "Someone");
  return (
    <ul className="adm-goes">
      <li>
        {counts.length === 0
          ? `Only the ${root.kind} itself.`
          : `The ${root.kind}, with ${new Intl.ListFormat("en-US").format(counts)}.`}
      </li>
      {plan.unpaidCents > 0 ? (
        <li>
          <Money cents={plan.unpaidCents} />{" "}
          {archived
            ? "unpaid goes back into the totals."
            : "unpaid leaves the totals. It comes back if you restore this."}
        </li>
      ) : null}
      {names.length > 0 ? (
        <li>
          {new Intl.ListFormat("en-US").format(names)}{" "}
          {names.length === 1 ? "is" : "are"} clocked in now. They stay clocked
          in, and from then on their time counts as shop time.
        </li>
      ) : null}
      {!archived && jobs > 0 ? (
        <li>
          Hours already worked stay on the timesheets and in payroll. Nobody can
          clock in to {jobs === 1 ? "the job" : "the jobs"} until this is
          restored.
        </li>
      ) : null}
    </ul>
  );
}

"use client";

import { useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { ARCHIVE_REASONS, type Reason } from "../../../convex/lib/reason";
import { listed } from "./clashes";
import { FromTo, sentence } from "./contact-history";
import { formatClock, formatDay } from "./figures";
import { Money } from "./shell";

type History = FunctionReturnType<typeof api.history.list>;

/** How many a phone shows until the rest is asked for (admin.css). */
const ON_PHONE = 3;

/** What an invoice can be made from. */
const SOURCES = {
  quote: "quote",
  milestone: "proposal milestone",
  slip: "packing slip",
};

/** What was done to a record, who did it, and why. Nothing to tell, no card. */
export function RecordHistory({
  token,
  record,
  title = "History",
  className,
}: {
  token: string;
  record: FunctionArgs<typeof api.history.list>["record"];
  title?: string;
  className?: string;
}) {
  const history = useQuery(api.history.list, { token, record });
  const [all, setAll] = useState(false);
  const firstHidden = useRef<HTMLLIElement>(null);
  // The button goes, so the focus moves on to what it brought.
  useEffect(() => {
    if (all) firstHidden.current?.focus();
  }, [all]);
  if (!history || history.rows.length === 0) return null;
  const { rows, more } = history;
  const cut = rows.length > ON_PHONE && !all;
  return (
    <section
      className={["admin-card", cut ? "adm-history-cut" : null, className]
        .filter(Boolean)
        .join(" ")}
      aria-labelledby="record-history"
    >
      <h2 className="admin-card__title" id="record-history">
        {title}
      </h2>
      <ol className="adm-history">
        {rows.map((row, i) => (
          <li
            key={row._id}
            className="adm-history__item"
            {...(i === ON_PHONE ? { ref: firstHidden, tabIndex: -1 } : {})}
          >
            <span className="adm-history__change">
              <Change change={row.change} />
              {row.with
                ? ` with ${row.with.label ? `${row.with.kind} ${row.with.label}` : `its ${row.with.kind}`}`
                : null}
            </span>
            {row.reason === null ? null : (
              <span className="adm-history__reason">
                Reason: {reasonText(row.reason)}
              </span>
            )}
            <span className="adm-history__meta">
              <span className="adm-nowrap">
                {formatDay(row.at)}, {formatClock(row.at)} ·
              </span>{" "}
              {row.by ?? "Unknown person"}
            </span>
          </li>
        ))}
      </ol>
      {cut ? (
        <div className="adm-history__all">
          <Button variant="secondary" block onClick={() => setAll(true)}>
            {more ? "Show more changes" : `Show all ${rows.length} changes`}
          </Button>
        </div>
      ) : null}
      {more ? (
        <p className="admin-note adm-history__more">
          Only the newest changes are shown.
        </p>
      ) : null}
    </section>
  );
}

const NAMED = 3;

/** ": Deposit and Final", for the end of what changed. A long list is cut. */
export function whichOnes(names: string[]): string {
  if (names.length === 0) return "";
  const more = names.length - NAMED;
  return `: ${listed.format(
    more > 1 ? [...names.slice(0, NAMED), `${more} more`] : names,
  )}`;
}

function Change({ change }: { change: History["rows"][number]["change"] }) {
  switch (change.kind) {
    case "status":
      return <FromTo from={sentence(change.from)} to={sentence(change.to)} />;
    case "payments":
    case "price":
      return (
        <>
          {change.kind === "price" ? "Total" : "Amount paid"}{" "}
          <FromTo
            from={<Money cents={change.fromCents} />}
            to={<Money cents={change.toCents} />}
          />
        </>
      );
    case "created":
      return change.from ? `Created from a ${SOURCES[change.from]}` : "Created";
    case "discountTax":
      return "Discount or tax changed";
    case "lines":
      return "Lines changed";
    case "milestones":
    case "terms":
      return `${sentence(change.kind)} changed${whichOnes(change.which)}`;
    default:
      return sentence(change.kind);
  }
}

export function reasonText(reason: Reason): string {
  if (typeof reason === "string") return reason;
  // "Other" tells nobody anything that its note does not.
  if (reason.kind === "other" && reason.note) return reason.note;
  const label = ARCHIVE_REASONS[reason.kind];
  return reason.note ? `${label}. ${reason.note}` : label;
}

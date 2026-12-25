"use client";

import { useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { ARCHIVE_REASONS, type Reason } from "../../../convex/lib/reason";
import { listed } from "./clashes";
import { FromTo, sentence } from "./contact-history";
import { HistoryList } from "./history-list";
import { Money } from "./shell";

type History = FunctionReturnType<typeof api.history.list>;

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
  if (!history || history.rows.length === 0) return null;
  return (
    <HistoryList
      id="record-history"
      title={title}
      className={className}
      more={history.more}
      items={history.rows.map((row) => ({
        key: row._id,
        at: row.at,
        by: row.by,
        what: (
          <>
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
          </>
        ),
      }))}
    />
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

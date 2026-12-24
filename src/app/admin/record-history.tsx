"use client";

import { useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { ARCHIVE_REASONS, type Reason } from "../../../convex/lib/reason";
import { FromTo, sentence } from "./contact-history";
import { formatClock, formatDay } from "./figures";
import { Money } from "./shell";

type History = FunctionReturnType<typeof api.history.list>;

/** What was done to a record, who did it, and why. */
export function RecordHistory({
  token,
  record,
}: {
  token: string;
  record: FunctionArgs<typeof api.history.list>["record"];
}) {
  const history = useQuery(api.history.list, { token, record });
  if (!history) return null;
  return (
    <section className="admin-card" aria-labelledby="record-history">
      <h2 className="admin-card__title" id="record-history">
        History
      </h2>
      {history.rows.length === 0 ? (
        <p className="admin-note">No changes yet.</p>
      ) : (
        <ol className="adm-history">
          {history.rows.map((row) => (
            <li key={row._id} className="adm-history__item">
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
      )}
      {history.more ? (
        <p className="admin-note">Only the newest changes are shown.</p>
      ) : null}
    </section>
  );
}

function Change({ change }: { change: History["rows"][number]["change"] }) {
  switch (change.kind) {
    case "status":
      return <FromTo from={sentence(change.from)} to={sentence(change.to)} />;
    case "payments":
      return (
        <>
          Amount paid{" "}
          <FromTo
            from={<Money cents={change.fromCents} />}
            to={<Money cents={change.toCents} />}
          />
        </>
      );
    default:
      return sentence(change.kind);
  }
}

function reasonText(reason: Reason): string {
  if (typeof reason === "string") return reason;
  const label = ARCHIVE_REASONS[reason.kind];
  return reason.note ? `${label}. ${reason.note}` : label;
}

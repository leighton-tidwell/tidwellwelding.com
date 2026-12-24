import type { ReactNode } from "react";
import { formatDay } from "./figures";

type Change = {
  _id: string;
  /** What changed, for a list that holds several kinds. */
  about?: string;
  /** Null for nobody. */
  from: string | null;
  to: string | null;
  /** What no contact means, when that is not "nobody". */
  none?: string;
  changedAt: number;
  /** Null on rows from the one-time move to one record per customer. */
  changedBy: string | null;
};

export const sentence = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

export function FromTo({ from, to }: { from: ReactNode; to: ReactNode }) {
  return (
    <>
      {from} <span aria-hidden="true">→</span>
      <span className="admin-sr-only">to</span> {to}
    </>
  );
}

/** Who the contact was and became, newest first. */
export function ContactChanges({ rows }: { rows: Change[] }) {
  return (
    <ol className="adm-history">
      {rows.map((row) => {
        const from = row.from ?? (row.none ? sentence(row.none) : null);
        const to = row.to ?? row.none ?? "nobody";
        return (
          <li key={row._id} className="adm-history__item">
            <span className="adm-history__change">
              {from === null ? `Set to ${to}` : <FromTo from={from} to={to} />}
            </span>
            <span className="adm-history__meta">
              {row.about ? `${row.about} · ` : null}
              <span className="adm-nowrap">{formatDay(row.changedAt)} ·</span>{" "}
              {row.changedBy ?? "Imported"}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

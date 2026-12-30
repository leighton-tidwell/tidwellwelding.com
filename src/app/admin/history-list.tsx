"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ds";
import { formatClock, formatDay } from "./figures";

/** How many a phone shows until the rest is asked for (admin.css). */
const ON_PHONE = 3;

/** A card of changes, newest first, with who made each and when. */
export function HistoryList({
  id,
  title,
  className,
  items,
  more,
}: {
  /** Of the heading. */
  id: string;
  title: string;
  className?: string;
  /** `by`: null when we don't know who, left out when it isn't to be said. */
  items: { key: string; what: ReactNode; at: number; by?: string | null }[];
  /** There are older ones that are not in `items`. */
  more: boolean;
}) {
  const [all, setAll] = useState(false);
  const firstHidden = useRef<HTMLLIElement>(null);
  // The button goes, so the focus moves on to what it brought.
  useEffect(() => {
    if (all) firstHidden.current?.focus();
  }, [all]);
  const cut = items.length > ON_PHONE && !all;
  return (
    <section
      className={["admin-card", cut ? "adm-history-cut" : null, className]
        .filter(Boolean)
        .join(" ")}
      aria-labelledby={id}
    >
      <h2 className="admin-card__title" id={id}>
        {title}
      </h2>
      <ol className="adm-history">
        {items.map(({ key, what, at, by }, i) => (
          <li
            key={key}
            className="adm-history__item"
            {...(i === ON_PHONE ? { ref: firstHidden, tabIndex: -1 } : {})}
          >
            {what}
            <span className="adm-history__meta">
              <span className="adm-nowrap">
                {formatDay(at)}, {formatClock(at)}
                {by === undefined ? null : " ·"}
              </span>
              {by === undefined ? null : ` ${by ?? "Unknown person"}`}
            </span>
          </li>
        ))}
      </ol>
      {cut ? (
        <div className="adm-history__all">
          <Button variant="secondary" block onClick={() => setAll(true)}>
            {more ? "Show more changes" : `Show all ${items.length} changes`}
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

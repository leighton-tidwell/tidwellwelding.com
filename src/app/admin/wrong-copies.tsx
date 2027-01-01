"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { formatClock, formatDay } from "./figures";
import { ScreenLink } from "./links";

type Found = NonNullable<
  FunctionReturnType<typeof api.signedCopyOpens.foundWrong>
>;

const PROBLEM: Record<Found["rows"][number]["problem"], string> = {
  missing: "The file is missing.",
  changed: "The file has changed.",
  marked: "Somebody tried to open it, and the file was missing or had changed.",
};

/** The signed copies that the last daily check found wrong, for who may open
 * everybody's. Without any it isn't there. */
export function WrongCopies({
  token,
  onOpen,
}: {
  token: string;
  /** Opens the document's page. */
  onOpen: (id: string) => void;
}) {
  const found = useQuery(api.signedCopyOpens.foundWrong, { token });
  if (!found?.rows.length) return null;
  const { checkedAt, rows, more } = found;
  return (
    <section className="adm-stack">
      <h2 className="adm-section-title">Signed copies with a wrong file</h2>
      <p className="admin-note">
        Found by the daily check on {formatDay(checkedAt)},{" "}
        {formatClock(checkedAt)}. Don't delete anything. Tell whoever looks
        after the site.
      </p>
      <ul role="list" className="admin-list ob-tasks">
        {rows.map(({ person, paper, taskId, signedAt, problem }) => (
          <li key={`${taskId} ${signedAt} ${person}`}>
            <ScreenLink
              to={{ name: "paper", id: taskId }}
              className="admin-row"
              onOpen={() => onOpen(taskId)}
            >
              <span className="admin-row__main">
                <span className="admin-row__title">{person}</span>
                <span className="admin-row__meta">{paper}</span>
                <span className="admin-row__meta">
                  Signed {formatDay(signedAt)}, {formatClock(signedAt)}
                </span>
                <span className="admin-row__title ob-state">
                  <Icon name="triangle-alert" size={16} />
                  {PROBLEM[problem]}
                </span>
              </span>
              <Icon name="chevron-right" className="admin-row__chev" />
            </ScreenLink>
          </li>
        ))}
      </ul>
      {more ? (
        <p className="admin-note">There are more that aren't shown here.</p>
      ) : null}
    </section>
  );
}

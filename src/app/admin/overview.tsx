"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useRef } from "react";
import { formatMoney } from "@/lib/invoice-format";
import { api } from "../../../convex/_generated/api";
import { dayOf } from "../../../convex/lib/dates";
import type { InvoiceAge } from "../../../convex/lib/documentStatus";
import type { QuoteFigures } from "../../../convex/lib/overview";
import {
  BarColumns,
  BarRows,
  ChartCard,
  ChartTips,
  Headline,
  NoChart,
  type Row,
} from "./charts";
import { hoursAndMinutes, wholeDollars } from "./figures";
import { ScreenLink, type View } from "./links";
import { answeredWith, billedIn, jobsUnderWay, owedAt } from "./overview-links";
import {
  countOf,
  LoadingState,
  Money,
  PageHeader,
  ScreenBoundary,
} from "./shell";
import { useMinuteTick } from "./use-minute-tick";

type MoneyFigures = NonNullable<FunctionReturnType<typeof api.overview.money>>;
type HoursFigures = NonNullable<FunctionReturnType<typeof api.overview.hours>>;
type Open = (to: View) => void;

/** A shop day, "YYYY-MM-DD", in words. Noon UTC is that day everywhere it is
 * read back as UTC. */
const words = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    ...options,
    timeZone: "UTC",
  });
const monthName = (month: string) => words(`${month}-01`, { month: "long" });

/** The first screen for the owner: how the money and the hours stand. */
export default function Overview({
  token,
  readsJobs,
  onOpen,
}: {
  token: string;
  /** Whether a job on it may be opened. */
  readsJobs: boolean;
  onOpen: Open;
}) {
  const today = dayOf(useMinuteTick());
  return (
    <>
      <PageHeader
        title="Overview"
        meta={words(today, {
          weekday: "long",
          month: "short",
          day: "numeric",
          year: "numeric",
        })}
      />
      <div className="adm-charts">
        {/* A new day asks again by itself, also after a failure. */}
        <ScreenBoundary key={today} what="The money">
          <MoneyCards token={token} today={today} onOpen={onOpen} />
        </ScreenBoundary>
        <ScreenBoundary what="The hours">
          <HoursCard token={token} onOpen={readsJobs ? onOpen : undefined} />
        </ScreenBoundary>
      </div>
    </>
  );
}

function MoneyCards({
  token,
  today,
  onOpen,
}: {
  token: string;
  today: string;
  onOpen: Open;
}) {
  const cards = useRef<HTMLDivElement>(null);
  const money = useQuery(api.overview.money, { token, day: today });
  if (money === undefined) return <LoadingState />;
  if (money === null) return null;
  // One sentence beside a chart would leave most of its card blank.
  const apart = money.everBilled && money.owed.cents === 0;
  return (
    <div className="adm-charts__part" ref={cards}>
      <Billed money={money} wide={apart} onOpen={onOpen} />
      <Owed owed={money.owed} wide={apart} onOpen={onOpen} />
      <Answers
        year={today.slice(0, 4)}
        groups={[
          {
            title: "Quotes",
            noun: "quote",
            figures: money.quotes,
            list: "quotes",
          },
          {
            title: "Proposals",
            noun: "proposal",
            figures: money.proposals,
            list: "proposals",
          },
        ]}
        onOpen={onOpen}
      />
      <ChartTips within={cards} />
    </div>
  );
}

function HoursCard({ token, onOpen }: { token: string; onOpen?: Open }) {
  const card = useRef<HTMLDivElement>(null);
  const hours = useQuery(api.overview.hours, { token });
  if (hours === undefined) return <LoadingState />;
  if (hours === null) return null;
  return (
    <div className="adm-charts__part" ref={card}>
      <Hours hours={hours} onOpen={onOpen} />
      <ChartTips within={card} />
    </div>
  );
}

function Billed({
  money: { everBilled, billed },
  wide,
  onOpen,
}: {
  money: MoneyFigures;
  wide: boolean;
  onOpen: Open;
}) {
  const title = "Billed by month";
  if (!everBilled) {
    return (
      <ChartCard title={title}>
        <NoChart>
          No invoices sent yet. The first one you send shows here.
        </NoChart>
      </ChartCard>
    );
  }
  const { months, yearCents } = billed;
  const current = months.at(-1);
  return (
    <ChartCard
      title={title}
      wide={wide}
      foot="By invoice date, with drafts and void ones left out."
    >
      <p className="adm-chart__span">Last six months</p>
      {current && (
        <Headline figure={<Money cents={current.cents} />}>
          billed in {monthName(current.month)} so far. {formatMoney(yearCents)}{" "}
          this year.
        </Headline>
      )}
      {months.some(({ count }) => count > 0) ? (
        <BarColumns
          columns={months.map(({ month, count, cents }) => ({
            key: month,
            label: (
              <>
                {monthName(month).slice(0, 3)}{" "}
                <span className="admin-sr-only">{month.slice(0, 4)}</span>
              </>
            ),
            value: wholeDollars(cents),
            size: cents,
            to: count > 0 ? billedIn(month) : undefined,
            tip: `${monthName(month)}: ${formatMoney(cents)} on ${countOf(count, "invoice")}`,
          }))}
          onOpen={onOpen}
        />
      ) : (
        <NoChart>Nothing billed in the last six months.</NoChart>
      )}
    </ChartCard>
  );
}

const AGE_LABELS: Record<InvoiceAge, string> = {
  not_due: "Not due yet",
  "1-30": "1 to 30 days late",
  "31-60": "31 to 60 days late",
  "61-": "61 or more days late",
};

function Owed({
  owed: { ages, cents, lateCents },
  wide,
  onOpen,
}: {
  owed: MoneyFigures["owed"];
  wide: boolean;
  onOpen: Open;
}) {
  const title = "What is owed";
  if (cents === 0) {
    return (
      <ChartCard title={title} wide={wide}>
        <NoChart>Nobody owes the shop anything right now.</NoChart>
      </ChartCard>
    );
  }
  return (
    <ChartCard title={title}>
      <Headline figure={<Money cents={cents} />}>
        owed to the shop.{" "}
        {lateCents > 0
          ? `${formatMoney(lateCents)} of it is late.`
          : "None of it is late."}
      </Headline>
      <BarRows
        rows={ages.map(({ age, count, cents }) => ({
          key: age,
          label: AGE_LABELS[age],
          note: countOf(count, "invoice"),
          shortNote: true,
          value: wholeDollars(cents),
          size: cents,
          tone: age === "not_due" ? undefined : "late",
          to: count > 0 ? owedAt(age) : undefined,
          tip: `${AGE_LABELS[age]}: ${formatMoney(cents)} on ${countOf(count, "invoice")}`,
        }))}
        onOpen={onOpen}
      />
    </ChartCard>
  );
}

const ANSWER_ROWS: {
  key: keyof QuoteFigures;
  label: string;
  tone?: Row["tone"];
}[] = [
  { key: "accepted", label: "Accepted", tone: "ok" },
  { key: "waiting", label: "Waiting on them" },
  { key: "lost", label: "Declined or expired", tone: "mute" },
];

type Group = {
  title: string;
  noun: string;
  figures: QuoteFigures;
  /** Its own list, for the heading. */
  list: "quotes" | "proposals";
};

/** What became of what the shop offered this year, one group for each kind. */
function Answers({
  year,
  groups,
  onOpen,
}: {
  year: string;
  groups: Group[];
  onOpen: Open;
}) {
  const title = "Quotes and proposals";
  const sum = (key: keyof QuoteFigures, of: "count" | "cents") =>
    groups.reduce((total, { figures }) => total + figures[key][of], 0);
  const won = sum("accepted", "count");
  const closed = won + sum("lost", "count");
  if (closed + sum("waiting", "count") === 0) {
    return (
      <ChartCard title={title} wide>
        <NoChart>No quotes or proposals sent this year yet.</NoChart>
      </ChartCard>
    );
  }
  // Every row on one scale, so a bar means the same in either group.
  const max = Math.max(
    ...groups.flatMap(({ figures }) =>
      Object.values(figures).map(({ cents }) => cents),
    ),
  );
  return (
    <ChartCard title={title} wide foot={`Dated in ${year}. Bars show dollars.`}>
      <Headline figure={<Money cents={sum("accepted", "cents")} />}>
        accepted this year.
        <br />
        {closed > 0
          ? `${won} of ${closed} closed ${won === 1 ? "was" : "were"} accepted.`
          : "None has an answer yet."}
      </Headline>
      <div className="adm-chart__groups">
        {groups.map(({ title, noun, figures, list }) => (
          <div className="adm-chart__group" key={title}>
            <h3 className="adm-chart__group-title">
              <ScreenLink
                className="adm-chart__group-link"
                to={{ name: list }}
                onOpen={() => onOpen({ name: list })}
              >
                {title}
              </ScreenLink>
            </h3>
            {Object.values(figures).some(({ count }) => count > 0) ? (
              <BarRows
                max={max}
                rows={ANSWER_ROWS.map(({ key, label, tone }) => {
                  const { count, cents } = figures[key];
                  return {
                    key,
                    label,
                    tone,
                    value: (
                      <>
                        {count} <span aria-hidden="true">·</span>{" "}
                        {wholeDollars(cents)}
                      </>
                    ),
                    size: cents,
                    to: count > 0 ? answeredWith(list, key, year) : undefined,
                    tip: `${label}: ${countOf(count, noun)}, ${formatMoney(cents)}`,
                  };
                })}
                onOpen={onOpen}
              />
            ) : (
              <p className="admin-note">
                No {title.toLowerCase()} sent this year.
              </p>
            )}
          </div>
        ))}
      </div>
    </ChartCard>
  );
}

function Hours({
  hours: { jobCount, totalMinutes, most },
  onOpen,
}: {
  hours: HoursFigures;
  onOpen?: Open;
}) {
  const title = "Hours by job";
  if (most.length === 0) {
    return (
      <ChartCard title={title} wide>
        <NoChart>No hours on a job under way yet.</NoChart>
      </ChartCard>
    );
  }
  const leftOut =
    jobCount > most.length &&
    (most.length === 5
      ? "The five with the most hours."
      : "Jobs with no hours yet are left out.");
  return (
    <ChartCard
      title={title}
      wide
      foot={
        (leftOut || onOpen) && (
          <>
            {leftOut}
            {leftOut && " "}
            {onOpen && (
              <ScreenLink
                className="adm-chart__all"
                to={jobsUnderWay}
                onOpen={() => onOpen(jobsUnderWay)}
              >
                All jobs in progress
              </ScreenLink>
            )}
          </>
        )
      }
    >
      <Headline figure={hoursAndMinutes(totalMinutes)}>
        worked so far on {countOf(jobCount, "job")} under way.
      </Headline>
      <BarRows
        rows={most.map((job) => ({
          key: job._id,
          label: job.title,
          note: job.customerName,
          value: hoursAndMinutes(job.minutes),
          size: job.minutes,
          to: { name: "job", id: job._id },
          tip: `${job.number}: ${hoursAndMinutes(job.minutes)}`,
        }))}
        onOpen={onOpen}
      />
    </ChartCard>
  );
}

"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { Infer } from "convex/values";
import { Fragment, useEffect, useState } from "react";
import { Button, Icon, Input, Select } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  dayProblem,
  dayTimeProblem,
  dayTimeToInstant,
} from "../../../convex/lib/dates";
import type { Permission } from "../../../convex/lib/permissions";
import type { punchLocationValidator } from "../../../convex/lib/punchLocation";
import {
  nextWeekStart,
  SHOP_TIME_ZONE,
  shopWallTime,
  shopWeekStart,
  weekLabel,
} from "../../../convex/lib/timesheet";
import DateField, { useDateGate } from "./date-field";
import { failureText } from "./failure-text";
import { monogram } from "./monogram";
import type { Me } from "./people";
import { EmptyState, LoadingState, PageHeader, StatStrip } from "./shell";

/**
 * The time clock: the punch card everyone with time.own sees, and the weekly
 * timesheets for those who can read others' time. What is shown follows the
 * viewer's permissions; convex/timeClock.ts checks every call again.
 */

type Week = FunctionReturnType<typeof api.timeClock.week>;
type Entry = Week["entries"][number];

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: SHOP_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
});
const dayTime = new Intl.DateTimeFormat("en-US", {
  timeZone: SHOP_TIME_ZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** A stretch's end: just the time, or the day too when it ran past midnight. */
function endTime(startedAt: number, endedAt: number): string {
  const day = (ms: number) => toLocalInput(ms).slice(0, 10);
  return (day(startedAt) === day(endedAt) ? clock : dayTime).format(endedAt);
}

function hoursAndMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

/** Re-render once a minute so running totals tick without a refetch. */
function useMinuteTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** A time state in the shell's status-mark style. Tones are styled in
 * admin.css: working and approved read as settled, a break as neutral, a
 * reopened week as waiting on someone, a 12-hour shift as needing action. */
type MarkTone = "working" | "break" | "long" | "approved" | "reopened" | "gps";
function TimeMark({ tone, children }: { tone: MarkTone; children: string }) {
  return (
    <span className={`adm-status adm-status--time-${tone}`}>{children}</span>
  );
}

export default function TimeClock({ token, me }: { token: string; me: Me }) {
  const has = (p: Permission) => me.permissions.includes(p);
  return (
    <>
      <PageHeader
        title="Time clock"
        meta="Hours are kept in shop time. GPS is saved at clock-in and clock-out only."
      />
      {has("time.own") ? <PunchCard token={token} /> : null}
      {has("time.read.team") || has("time.read.all") ? (
        <Timesheets token={token} me={me} />
      ) : null}
    </>
  );
}

type PunchLocation = Infer<typeof punchLocationValidator>;

/**
 * Where the device is right now, for a punch. Never throws: a denied prompt,
 * no signal or an old browser becomes a reason, and the punch goes ahead.
 */
function currentLocation(): Promise<PunchLocation> {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    return Promise.resolve({ ok: false, reason: "Location not supported" });
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve({
          ok: true,
          lat: coords.latitude,
          lng: coords.longitude,
          accuracyM: Math.round(coords.accuracy),
        }),
      (err) =>
        resolve({
          ok: false,
          reason:
            err.code === err.PERMISSION_DENIED
              ? "Location permission denied"
              : err.code === err.TIMEOUT
                ? "Location timed out"
                : "Location unavailable",
        }),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  });
}

function PunchCard({ token }: { token: string }) {
  const day = useQuery(api.timeClock.myDay, { token });
  const jobs = useQuery(api.timeClock.myJobs, { token });
  const clockIn = useMutation(api.timeClock.clockIn);
  const clockOut = useMutation(api.timeClock.clockOut);
  const switchTo = useMutation(api.timeClock.switchTo);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // A pick that differs from the default below: the job ("" for shop time)
  // to clock in to, or to go back to from a break. Cleared after each punch.
  const [pick, setPick] = useState<string | null>(null);
  useMinuteTick();

  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    setBusy(true);
    try {
      await fn();
      setPick(null);
    } catch (err) {
      setError(failureText(err));
    } finally {
      setBusy(false);
    }
  };

  if (day === undefined || jobs === undefined) return <LoadingState />;
  const open = day.open;
  const onBreak = open?.kind === "break";
  // What is being worked on: "" is shop time, otherwise a job's id. On a
  // break, the server says where "Back to work" goes, so a reload or another
  // device resumes the same way.
  const workingOn = onBreak
    ? (day.resume?.job?._id ?? "")
    : (open?.job?._id ?? "");
  const target = pick ?? workingOn;
  const workOn = (jobId: string) =>
    jobId
      ? { kind: "job" as const, jobId: jobId as Id<"jobs"> }
      : { kind: "shop" as const };

  return (
    <section className="admin-card time-punch" aria-label="Punch clock">
      <p className="time-punch__status" aria-live="polite">
        {open === null
          ? "Not clocked in"
          : onBreak
            ? `On break since ${clock.format(open.since)}`
            : `Clocked in since ${clock.format(open.shiftStartedAt)}`}
      </p>
      {open && !onBreak ? (
        <p className="time-punch__on">
          {open.job
            ? `On ${open.job.number} · ${open.job.title} since ${clock.format(open.since)}`
            : `On shop time since ${clock.format(open.since)}`}
        </p>
      ) : null}
      {jobs.length > 0 ? (
        <div className="time-punch__job">
          <Select
            label={onBreak ? "Back to" : open ? "Switch to" : "Working on"}
            options={[
              { value: "", label: "Shop time" },
              ...jobs.map((j) => ({
                value: j._id,
                label: `${j.number} · ${j.title}`,
              })),
            ]}
            value={target}
            disabled={busy}
            onChange={(next) => {
              if (!open || onBreak) {
                setPick(next);
                return;
              }
              if (next !== workingOn) {
                void act(() => switchTo({ token, ...workOn(next) }));
              }
            }}
          />
        </div>
      ) : null}
      {day.longOpenShift ? (
        <p className="admin-gate__error" role="alert">
          This shift has been open over 12 hours. Clock out if the day is done;
          HR can set the time it really ended.
        </p>
      ) : null}

      <div className="time-punch__actions">
        {open === null ? (
          <Button
            size="lg"
            disabled={busy}
            onClick={() =>
              act(async () =>
                clockIn({
                  token,
                  ...(target ? { jobId: target as Id<"jobs"> } : {}),
                  location: await currentLocation(),
                }),
              )
            }
          >
            <Icon name="clock" /> Clock in
          </Button>
        ) : (
          <>
            <Button
              size="lg"
              variant="secondary"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await switchTo(
                    onBreak
                      ? { token, ...workOn(target) }
                      : { token, kind: "break" },
                  );
                })
              }
            >
              {onBreak ? "Back to work" : "Start break"}
            </Button>
            <Button
              size="lg"
              disabled={busy}
              onClick={() =>
                act(async () =>
                  clockOut({ token, location: await currentLocation() }),
                )
              }
            >
              <Icon name="log-out" /> Clock out
            </Button>
          </>
        )}
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}

      <StatStrip
        stats={[
          { label: "Today", value: hoursAndMinutes(day.todayWorkedMinutes) },
          {
            label: "Breaks today",
            value: hoursAndMinutes(day.todayBreakMinutes),
          },
          {
            label: "This week",
            value: hoursAndMinutes(day.weekWorkedMinutes),
          },
        ]}
      />
    </section>
  );
}

function Timesheets({ token, me }: { token: string; me: Me }) {
  const [weekStart, setWeekStart] = useState(() => shopWeekStart(Date.now()));
  const [openId, setOpenId] = useState<Id<"adminUsers"> | null>(null);
  const team = useQuery(api.timeClock.team, { token, weekStart });
  const canExport = me.permissions.includes("wages.read");
  const csv = useQuery(
    api.timeClock.payrollCsv,
    canExport ? { token, weekStart } : "skip",
  );
  const thisWeek = shopWeekStart(Date.now());

  const download = () => {
    if (!csv) return;
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `payroll-${weekLabel(weekStart)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section aria-label="Timesheets">
      <div className="time-week">
        <h2 className="admin-card__title">Week of {weekLabel(weekStart)}</h2>
        <div className="admin-actions time-week__nav">
          <Button
            variant="secondary"
            size="sm"
            ariaLabel="Previous week"
            onClick={() => {
              setOpenId(null);
              setWeekStart(shopWeekStart(weekStart - 1));
            }}
          >
            <Icon name="chevron-left" />
          </Button>
          <Button
            variant="secondary"
            size="sm"
            ariaLabel="Next week"
            disabled={weekStart >= thisWeek}
            onClick={() => {
              setOpenId(null);
              setWeekStart(nextWeekStart(weekStart));
            }}
          >
            <Icon name="chevron-right" />
          </Button>
          {canExport ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={!csv}
              onClick={download}
            >
              <Icon name="file-text" /> Payroll CSV
            </Button>
          ) : null}
        </div>
      </div>

      {team === undefined ? (
        <LoadingState />
      ) : team.length === 0 ? (
        <EmptyState title="No timesheets to show">
          People appear here once HR sets who reports to whom.
        </EmptyState>
      ) : (
        <div className="admin-list">
          {team.map((row) => (
            <Fragment key={row.userId}>
              <button
                type="button"
                className="admin-row"
                aria-expanded={row.userId === openId}
                onClick={() =>
                  setOpenId(row.userId === openId ? null : row.userId)
                }
              >
                <span className="admin-row__avatar" aria-hidden="true">
                  {monogram(row.name)}
                </span>
                <span className="admin-row__main">
                  <span className="admin-row__title">{row.name}</span>
                  <span className="admin-row__meta">
                    {hoursAndMinutes(row.totals.workedMinutes)} worked
                    {row.totals.overtimeMinutes
                      ? ` · ${hoursAndMinutes(row.totals.overtimeMinutes)} overtime`
                      : ""}
                    {row.totals.breakMinutes
                      ? ` · ${hoursAndMinutes(row.totals.breakMinutes)} breaks`
                      : ""}
                  </span>
                </span>
                <span className="admin-row__marks">
                  {row.longOpenShift ? (
                    <TimeMark tone="long">Open over 12h</TimeMark>
                  ) : row.now === "working" ? (
                    <TimeMark tone="working">Clocked in</TimeMark>
                  ) : row.now === "break" ? (
                    <TimeMark tone="break">On break</TimeMark>
                  ) : null}
                  {row.approval === "approved" ? (
                    <TimeMark tone="approved">Approved</TimeMark>
                  ) : row.approval === "reopened" ? (
                    <TimeMark tone="reopened">Reopened</TimeMark>
                  ) : null}
                </span>
                <Icon
                  className="admin-row__chev"
                  name={
                    row.userId === openId ? "chevron-down" : "chevron-right"
                  }
                />
              </button>
              {row.userId === openId ? (
                <PersonWeek
                  key={weekStart}
                  token={token}
                  me={me}
                  userId={row.userId}
                  weekStart={weekStart}
                />
              ) : null}
            </Fragment>
          ))}
        </div>
      )}
    </section>
  );
}

function PersonWeek({
  token,
  me,
  userId,
  weekStart,
}: {
  token: string;
  me: Me;
  userId: Id<"adminUsers">;
  weekStart: number;
}) {
  const week = useQuery(api.timeClock.week, { token, userId, weekStart });
  const approve = useMutation(api.timeClock.approveWeek);
  const reopen = useMutation(api.timeClock.reopenWeek);
  const [error, setError] = useState("");
  const [reopenReason, setReopenReason] = useState("");
  // The entry being corrected, or "new" while adding hours nobody punched.
  const [editing, setEditing] = useState<Id<"timeEntries"> | "new" | null>(
    null,
  );
  const has = (p: Permission) => me.permissions.includes(p);
  // Nobody corrects their own time; the server refuses it too.
  const canEdit = has("time.edit.all") && userId !== me.id;

  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(failureText(err));
    }
  };

  if (week === undefined) return <LoadingState />;
  const locked = week.approval?.status === "approved";
  // Approving locks the week, so it waits until the week is over.
  const ended = Date.now() >= nextWeekStart(weekStart);

  return (
    <section className="admin-card time-person" aria-label="Week detail">
      <StatStrip
        stats={[
          {
            label: "Regular",
            value: hoursAndMinutes(week.totals.regularMinutes),
          },
          {
            label: "Overtime",
            value: hoursAndMinutes(week.totals.overtimeMinutes),
            tone: week.totals.overtimeMinutes ? "accent" : undefined,
          },
          { label: "Breaks", value: hoursAndMinutes(week.totals.breakMinutes) },
        ]}
      />

      {week.shifts.length ? (
        <ul className="time-entries" aria-label="Shifts">
          {week.shifts.map((shift) => (
            <li key={shift._id} className="time-entry">
              <span>
                {dayTime.format(shift.startedAt)} –{" "}
                {shift.endedAt
                  ? endTime(shift.startedAt, shift.endedAt)
                  : "still open"}
              </span>
              {canEdit && !shift.endedAt && !locked ? (
                <CloseShift
                  token={token}
                  userId={userId}
                  since={shift.startedAt}
                />
              ) : null}
              <span className="time-shift__where">
                In: <Where location={shift.clockInLocation} />
                {shift.endedAt ? (
                  <>
                    {" "}
                    · Out: <Where location={shift.clockOutLocation} />
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {week.entries.length === 0 ? (
        <p className="admin-note">No time this week.</p>
      ) : (
        <ul className="time-entries">
          {week.entries.map((entry) => (
            <li key={entry._id}>
              {editing === entry._id ? (
                <CorrectTime
                  token={token}
                  userId={userId}
                  entry={entry}
                  onDone={() => setEditing(null)}
                />
              ) : (
                <div className="time-entry">
                  <span
                    className={`time-entry__kind time-entry__kind--${entry.kind}`}
                  >
                    {entry.kind === "break"
                      ? "Break"
                      : entry.job
                        ? entry.job.number
                        : "Shop"}
                  </span>
                  <span className="time-entry__what">
                    {entry.job ? (
                      <span className="time-entry__job">{entry.job.title}</span>
                    ) : null}
                    <span className="time-entry__when">
                      {dayTime.format(entry.startedAt)} –{" "}
                      {entry.endedAt
                        ? endTime(entry.startedAt, entry.endedAt)
                        : "now"}
                    </span>
                  </span>
                  {canEdit && !locked && entry.endedAt ? (
                    <Button
                      variant="quiet"
                      size="sm"
                      onClick={() => setEditing(entry._id)}
                    >
                      Edit
                    </Button>
                  ) : null}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {canEdit && !locked ? (
        editing === "new" ? (
          <CorrectTime
            token={token}
            userId={userId}
            onDone={() => setEditing(null)}
          />
        ) : (
          <div className="admin-actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setEditing("new")}
            >
              <Icon name="plus" /> Add hours
            </Button>
          </div>
        )
      ) : null}

      {week.edits.length ? (
        <div className="time-edits">
          <h3 className="adm-subhead">Corrections</h3>
          <ul>
            {week.edits.map((edit) => (
              <li key={`${edit.entryId}-${edit.at}`}>
                <Correction edit={edit} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="admin-actions">
        {has("time.approve.team") && userId !== me.id && ended && !locked ? (
          <Button
            onClick={() => act(() => approve({ token, userId, weekStart }))}
          >
            <Icon name="check" /> Approve week
          </Button>
        ) : null}
        {locked ? (
          <TimeMark tone="approved">Approved and locked</TimeMark>
        ) : null}
      </div>
      {locked && canEdit ? (
        <div className="admin-grid-2">
          <Input
            label="Reason to reopen"
            value={reopenReason}
            onChange={setReopenReason}
          />
          <div className="admin-actions">
            <Button
              variant="secondary"
              disabled={!reopenReason.trim()}
              onClick={() =>
                act(() =>
                  reopen({ token, userId, weekStart, reason: reopenReason }),
                )
              }
            >
              Reopen week
            </Button>
          </div>
        </div>
      ) : null}
      {week.approvalHistory.length ? (
        <div className="time-edits">
          <h3 className="adm-subhead">Approval history</h3>
          <ul>
            {week.approvalHistory.map((a) => (
              <li key={a.at}>
                {a.status === "approved" ? "Approved" : "Reopened"}{" "}
                {dayTime.format(a.at)}
                {a.reason ? (
                  <>
                    : <em>{a.reason}</em>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {has("wages.read") ? (
        <PayRates token={token} me={me} userId={userId} />
      ) : null}
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** One line of the trail: what changed, on which work, why, and who did it. */
function Correction({ edit }: { edit: Week["edits"][number] }) {
  const span = (side: NonNullable<typeof edit.before>) =>
    `${dayTime.format(side.startedAt)} – ${side.endedAt ? endTime(side.startedAt, side.endedAt) : "…"}`;
  const { before, after } = edit;
  const what =
    before && after ? "Changed" : after ? "Added" : before ? "Removed" : "";
  const times = [before, after].flatMap((side) => (side ? [span(side)] : []));
  return (
    <>
      <span className="time-edits__what">
        {what} {times.join(" → ")}
        {edit.work ? ` · ${edit.work}` : ""}
      </span>
      <span className="time-edits__why">Reason: {edit.reason}</span>
      <span className="time-edits__who">
        {edit.by}, {dayTime.format(edit.at)}
      </span>
    </>
  );
}

type ShiftLocation = Week["shifts"][number]["clockInLocation"];

/** A punch's location as a map link, or why it is missing. */
function Where({ location }: { location: ShiftLocation }) {
  if (location === null) return <span>not recorded</span>;
  if (!location.ok) return <TimeMark tone="gps">{location.reason}</TimeMark>;
  const q = `${location.lat.toFixed(5)},${location.lng.toFixed(5)}`;
  return (
    <a
      href={`https://www.google.com/maps?q=${q}`}
      target="_blank"
      rel="noreferrer"
    >
      Map (±{location.accuracyM} m)
    </a>
  );
}

/** datetime-local speaks wall-clock time with no zone; read it as shop time. */
function toLocalInput(ms: number): string {
  const p = shopWallTime(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}`;
}

/** Null for anything convex/lib/dates.ts would not call a date and time. */
const fromLocalInput = dayTimeToInstant;

/** HR's control for a shift nobody clocked out of: when it really ended, and why. */
function CloseShift({
  token,
  userId,
  since,
}: {
  token: string;
  userId: Id<"adminUsers">;
  since: number;
}) {
  const close = useMutation(api.timeClock.closeShift);
  const [open, setOpen] = useState(false);
  const [end, setEnd] = useState(() =>
    toLocalInput(since + 8 * 60 * 60 * 1000),
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const dates = useDateGate();
  const endProblem = dayTimeProblem(end);
  if (!open) {
    return (
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Close shift
      </Button>
    );
  }
  const save = async () => {
    const endedAt = fromLocalInput(end);
    const ready = dates.ready([{ id: "shift-ended", problem: endProblem }]);
    if (!ready || endedAt === null) return;
    try {
      await close({ token, userId, endedAt, reason });
      setOpen(false);
    } catch (err) {
      setError(failureText(err));
    }
  };
  return (
    <div className="time-edit">
      <DateField
        id="shift-ended"
        label="Shift ended"
        withTime
        value={end}
        onChange={setEnd}
        problem={endProblem}
        reveal={dates.attempt}
      />
      <Input label="Reason" value={reason} onChange={setReason} />
      <div className="admin-actions">
        <Button size="sm" disabled={!reason.trim()} onClick={save}>
          Close shift
        </Button>
        <Button size="sm" variant="quiet" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The form for time that is wrong: fix or remove `entry`, or, without one,
 * add hours nobody punched. Every way out of it needs a reason. */
function CorrectTime({
  token,
  userId,
  entry,
  onDone,
}: {
  token: string;
  userId: Id<"adminUsers">;
  entry?: Entry;
  onDone: () => void;
}) {
  const add = useMutation(api.timeClock.addEntry);
  const edit = useMutation(api.timeClock.editEntry);
  const remove = useMutation(api.timeClock.removeEntry);
  const isBreak = entry?.kind === "break";
  const jobs = useQuery(
    api.timeClock.jobsOf,
    isBreak ? "skip" : { token, userId },
  );
  const loading = !isBreak && jobs === undefined;
  // "" is shop time, otherwise a job's id. Breaks stay breaks.
  const [workedOn, setWorkedOn] = useState<string>(entry?.jobId ?? "");
  // A new entry starts blank: a made-up time is too easy to save by mistake.
  const [start, setStart] = useState(
    entry ? toLocalInput(entry.startedAt) : "",
  );
  const [end, setEnd] = useState(
    entry?.endedAt ? toLocalInput(entry.endedAt) : "",
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dates = useDateGate();
  const startProblem = dayTimeProblem(start);
  const endProblem =
    dayTimeProblem(end) ??
    (startProblem === null && end <= start
      ? "The end has to be after the start. Enter a later time."
      : null);

  const send = async (change: () => Promise<unknown>) => {
    setError("");
    setBusy(true);
    try {
      await change();
      onDone();
    } catch (err) {
      setError(failureText(err));
      setBusy(false);
    }
  };

  const save = async () => {
    // The boxes hold whole minutes. One left alone keeps the punch's seconds.
    const startedAt =
      entry && start === toLocalInput(entry.startedAt)
        ? entry.startedAt
        : fromLocalInput(start);
    const endedAt =
      entry?.endedAt && end === toLocalInput(entry.endedAt)
        ? entry.endedAt
        : fromLocalInput(end);
    const ready = dates.ready([
      { id: "entry-start", problem: startProblem },
      { id: "entry-end", problem: endProblem },
    ]);
    if (!ready || startedAt === null || endedAt === null) return;
    const work = workedOn
      ? { kind: "job" as const, jobId: workedOn as Id<"jobs"> }
      : { kind: "shop" as const };
    const times = { token, startedAt, endedAt, reason };
    await send(() =>
      entry
        ? edit({
            ...times,
            entryId: entry._id,
            ...(isBreak ? {} : { work }),
          })
        : add({ ...times, userId, work }),
    );
  };

  return (
    <div className="time-edit">
      {isBreak ? null : (
        <Select
          label="Worked on"
          options={
            jobs
              ? [
                  { value: "", label: "Shop time" },
                  ...jobs.map((j) => ({
                    value: j._id,
                    label: `${j.number} · ${j.title}`,
                  })),
                ]
              : [{ value: workedOn, label: "Loading jobs…" }]
          }
          value={workedOn}
          onChange={setWorkedOn}
          hint="Lists the jobs this person has been on. Add them to a job's crew first to put time on it."
        />
      )}
      <div className="admin-grid-2">
        <DateField
          id="entry-start"
          label="Start"
          withTime
          value={start}
          onChange={setStart}
          problem={startProblem}
          reveal={dates.attempt}
        />
        <DateField
          id="entry-end"
          label="End"
          withTime
          value={end}
          onChange={setEnd}
          problem={endProblem}
          reveal={dates.attempt}
        />
      </div>
      <Input
        label={entry ? "Reason for the change" : "Reason for adding hours"}
        value={reason}
        onChange={setReason}
        required
        hint="Kept with the timesheet, with your name and the time."
      />
      <div className="admin-actions">
        <Button
          size="sm"
          disabled={busy || loading || !reason.trim()}
          onClick={save}
        >
          {entry ? "Save correction" : "Add hours"}
        </Button>
        {entry ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !reason.trim()}
            onClick={() =>
              send(() => remove({ token, entryId: entry._id, reason }))
            }
          >
            Remove entry
          </Button>
        ) : null}
        <Button size="sm" variant="quiet" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const money = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

function PayRates({
  token,
  me,
  userId,
}: {
  token: string;
  me: Me;
  userId: Id<"adminUsers">;
}) {
  const rates = useQuery(api.timeClock.payRates, { token, userId });
  const setRate = useMutation(api.timeClock.setPayRate);
  const [dollars, setDollars] = useState("");
  const [from, setFrom] = useState(() => toLocalInput(Date.now()).slice(0, 10));
  const [error, setError] = useState("");
  const dates = useDateGate();
  const canWrite = me.permissions.includes("wages.write") && userId !== me.id;
  const fromProblem = dayProblem(from, { required: true });

  const save = async () => {
    setError("");
    const cents = Math.round(Number(dollars) * 100);
    const effectiveFrom = fromLocalInput(`${from}T00:00`);
    const ready = dates.ready([{ id: "rate-starting", problem: fromProblem }]);
    if (!ready || effectiveFrom === null) return;
    if (!Number.isFinite(cents)) {
      setError("Enter a rate and a start date.");
      return;
    }
    try {
      await setRate({ token, userId, centsPerHour: cents, effectiveFrom });
      setDollars("");
    } catch (err) {
      setError(failureText(err));
    }
  };

  return (
    <div className="time-rates">
      <h3 className="adm-subhead">Pay rate</h3>
      {rates === undefined ? null : rates.length === 0 ? (
        <p className="admin-note">No rate on file.</p>
      ) : (
        <ul>
          {rates.map((r) => (
            <li key={r.effectiveFrom}>
              {money(r.centsPerHour)}/hr from {weekLabelDay(r.effectiveFrom)}
            </li>
          ))}
        </ul>
      )}
      {canWrite ? (
        <div className="admin-grid-2">
          <Input
            label="New hourly rate ($)"
            value={dollars}
            onChange={setDollars}
            inputMode="decimal"
          />
          <DateField
            id="rate-starting"
            label="Starting"
            value={from}
            onChange={setFrom}
            problem={fromProblem}
            reveal={dates.attempt}
          />
          <div className="admin-actions">
            <Button size="sm" disabled={!dollars} onClick={save}>
              Set rate
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function weekLabelDay(ms: number): string {
  return toLocalInput(ms).slice(0, 10);
}

/**
 * A job's hours on the job page: the total, then each person's, which open to
 * the days and times behind them. Only people whose time the viewer may read
 * are listed or counted; the server decides who.
 */
export function JobHours({
  token,
  jobId,
}: {
  token: string;
  jobId: Id<"jobs">;
}) {
  const hours = useQuery(api.timeClock.jobHours, { token, jobId });
  return (
    <section className="admin-card" aria-labelledby="job-hours">
      <h2 className="admin-card__title" id="job-hours">
        Hours
      </h2>
      {hours === undefined ? (
        <LoadingState rows={2} />
      ) : hours.people.length === 0 ? (
        <p className="admin-note">No hours to show for this job.</p>
      ) : (
        <>
          <div className="time-job-hours">
            {hours.people.map((p) => (
              <details key={p.userId}>
                <summary>
                  <span>{p.name}</span>
                  <span>{hoursAndMinutes(p.minutes)}</span>
                </summary>
                <ul>
                  {p.entries.map((e) => (
                    <li key={e._id}>
                      <span>
                        {dayTime.format(e.startedAt)} –{" "}
                        {e.endedAt ? endTime(e.startedAt, e.endedAt) : "now"}
                      </span>
                      <span>{hoursAndMinutes(e.minutes)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </div>
          <p className="time-job-hours__total">
            <span>Total</span>
            <span>{hoursAndMinutes(hours.totalMinutes)}</span>
          </p>
        </>
      )}
    </section>
  );
}

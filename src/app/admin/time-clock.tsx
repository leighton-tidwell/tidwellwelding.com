"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { Infer } from "convex/values";
import {
  Fragment,
  type ReactNode,
  type SubmitEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button, Icon, Input, Select } from "@/components/ds";
import { parseMoneyToCents } from "@/lib/invoice-format";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  addDays,
  dayOf,
  dayProblem,
  dayTimeProblem,
  dayTimeToInstant,
  repeatedTime,
} from "../../../convex/lib/dates";
import { isPayRate } from "../../../convex/lib/payRate";
import type { Permission } from "../../../convex/lib/permissions";
import type { punchLocationValidator } from "../../../convex/lib/punchLocation";
import { MAX_REASON_CHARS, saysWhy } from "../../../convex/lib/reason";
import {
  nextWeekStart,
  SHOP_TIME_ZONE,
  shopWallTime,
  shopWeekStart,
  weekLabel,
} from "../../../convex/lib/timesheet";
import { ask, isAsking } from "./ask";
import { BarColumns, ChartCard, Headline, NoChart } from "./charts";
import DateField, { useDateGate } from "./date-field";
import { failureText } from "./failure-text";
import { formatClock, formatDay, hoursAndMinutes, unbroken } from "./figures";
import { useFocusOnOpen } from "./focus";
import { monogram } from "./monogram";
import type { Me } from "./people";
import { EmptyState, LoadingState, PageHeader, StatStrip } from "./shell";
import {
  currentSession,
  leaveSafely,
  sessionEnded,
  trackLocation,
  trackPunch,
  useLocationPending,
  usePunchPending,
  useUnsavedChanges,
} from "./unsaved-changes";
import { useSlow } from "./use-slow";
import { useWork } from "./use-work";

/**
 * The time clock: the punch card everyone with time.own sees, and the weekly
 * timesheets for those who can read others' time. What is shown follows the
 * viewer's permissions; convex/timeClock.ts checks every call again.
 */

type Week = FunctionReturnType<typeof api.timeClock.week>;
type Entry = Week["entries"][number];

const dayTime = unbroken(
  new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_TIME_ZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }),
);

/** A stretch's end: just the time, or the day too when it ran past midnight. */
function endTime(startedAt: number, endedAt: number): string {
  const day = (ms: number) => toLocalInput(ms).slice(0, 10);
  const sameDay = day(startedAt) === day(endedAt);
  return (
    (sameDay ? formatClock(endedAt) : dayTime.format(endedAt)) +
    whichOfTwo(endedAt)
  );
}

/** When something still going on began: with the day too, unless it is today. */
const since = (startedAt: number) => endTime(Date.now(), startedAt);

/** A location read longer than this before its punch was saved is read again. */
const STALE_LOCATION_MS = 60_000;

const BEFORE = "before clock change";
const AFTER = "after clock change";

/** The night the clocks go back, 1:30 AM comes twice, so say which it was. */
function whichOfTwo(ms: number): string {
  const twice = repeatedTime(toLocalInput(ms));
  if (!twice) return "";
  return ` (${ms < twice.second ? BEFORE : AFTER})`;
}

/** "Tue, Dec 8, 6:30 AM – 11:30 AM", or `running` in place of a missing end. */
function span(startedAt: number, endedAt?: number, running = "now"): string {
  return `${dayTime.format(startedAt)}${whichOfTwo(startedAt)} – ${endedAt ? endTime(startedAt, endedAt) : running}`;
}

/** What a stretch was on, in the words the corrections list uses. */
function workOf(entry: Entry): string {
  if (entry.kind === "break") return "Break";
  return entry.job?.number ?? "Shop time";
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

/** Which week is on screen and whose time is open in it. This week and nobody
 * when left out. */
type Shown = { id?: Id<"adminUsers">; week?: number };

export default function TimeClock({
  token,
  me,
  openId,
  week,
  onOpen,
  onGone,
}: {
  token: string;
  me: Me;
  openId?: Id<"adminUsers">;
  week?: number;
  /** Moves to another week or person. Asks first about lost edits. */
  onOpen: (shown: Shown) => void;
  /** `openId` is nobody on this week's list, so the address must not keep it. */
  onGone: () => void;
}) {
  const has = (p: Permission) => me.permissions.includes(p);
  return (
    <>
      <PageHeader
        title="Time clock"
        meta="Hours are kept in shop time. GPS is saved at clock-in and clock-out only."
      />
      {has("time.own") ? <PunchCard token={token} /> : null}
      {has("time.read.team") || has("time.read.all") ? (
        <Timesheets
          token={token}
          me={me}
          openId={openId}
          week={week}
          onOpen={onOpen}
          onGone={onGone}
        />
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
  const addLocation = useMutation(api.timeClock.addPunchLocation);
  const [error, setError] = useState("");
  // Shared, so coming back to this screen can't offer a waiting punch again.
  const busy = usePunchPending();
  const slow = useSlow(busy);
  const locating = useSlow(useLocationPending());
  // A pick that differs from the default below: the job ("" for shop time) to
  // clock in to, switch to, or go back to from a break. Cleared once a punch
  // used it.
  const [pick, setPick] = useState<string | null>(null);
  // Something was pressed that could not be done: a punch while the last one
  // was still being saved, or a switch to what they are already on.
  const [tooEarly, setTooEarly] = useState(false);
  const [samePick, setSamePick] = useState(false);
  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);
  useMinuteTick();

  // The button that was pressed gives way to others once its punch is saved.
  // The focus then goes to the line that says what the punch did, so a second
  // Enter can't start a break right after the clock in.
  const status = useRef<HTMLParagraphElement>(null);
  const punched = useRef(false);
  const now = day?.open ? `${day.open.kind} ${day.open.since}` : "out";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` is what says that the buttons changed.
  useEffect(() => {
    if (punched.current && document.activeElement === document.body) {
      status.current?.focus();
    }
    punched.current = false;
  }, [now]);

  const act = async (fn: () => Promise<unknown>) => {
    // The buttons keep the focus while a punch is sent, so they can be pressed.
    if (busy) {
      setTooEarly(true);
      return;
    }
    setTooEarly(false);
    setSamePick(false);
    setError("");
    punched.current = true;
    const mine = currentSession();
    let covered = false;
    try {
      await trackPunch(async () => {
        try {
          await fn();
        } catch (err) {
          // Before the question that waits for this punch is dropped.
          covered = isAsking();
          throw err;
        }
      });
      // One made while this was being saved is for the next punch.
      setPick((now) => (now === pick ? null : now));
    } catch (err) {
      punched.current = false;
      setError(failureText(err));
      // The card is gone or behind a question, so its error text could go
      // unseen. The next person to sign in on this tab is not told about it.
      if ((covered || !onScreen.current) && mine === currentSession()) {
        const next = onScreen.current
          ? "Try again."
          : "Open Time and try again.";
        const afterwards =
          "A time clock change was not saved. Open Time to check.";
        ask({
          // Whoever reads it after a sign-out may be somebody else.
          text: sessionEnded()
            ? afterwards
            : `Your time clock change was not saved. ${failureText(err, next)}`,
          yes: "OK",
          afterwards,
        });
      }
    }
  };

  /** Clocks in or out. The punch is sent at once, because a phone may be put
   * away before its location arrives; the location is added when it does. */
  const punchWithLocation = (
    punch: "in" | "out",
    send: () => Promise<Id<"shifts">>,
  ) =>
    act(async () => {
      const mine = currentSession();
      const tapped = Date.now();
      const atTap = currentLocation();
      const shiftId = await send();
      // Signed out meanwhile: the server would refuse the location.
      if (sessionEnded() || mine !== currentSession()) return;
      // The time counts from now. After a long wait for a connection, where the
      // phone was at the tap says nothing about that time.
      const where =
        Date.now() - tapped > STALE_LOCATION_MS ? currentLocation() : atTap;
      void trackLocation(mine, where, (location) =>
        addLocation({ token, shiftId, punch, location }),
      );
    });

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
      <div aria-live="polite">
        <p
          className="time-punch__status adm-focus-start"
          ref={status}
          tabIndex={-1}
        >
          {open === null
            ? "Not clocked in"
            : onBreak
              ? `On break since ${since(open.since)}`
              : `Clocked in since ${since(open.shiftStartedAt)}`}
        </p>
        {open && !onBreak ? (
          <p className="time-punch__on">
            {open.job
              ? `On ${open.job.number} · ${open.job.title} since ${since(open.since)}`
              : `On shop time since ${since(open.since)}`}
          </p>
        ) : null}
      </div>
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
            onChange={(next) => {
              setSamePick(false);
              setPick(next);
            }}
            error={
              samePick && target === workingOn
                ? "You are on that now. Pick another one to switch."
                : undefined
            }
          />
          {/* Its own button: stepping through the list with a keyboard would
              otherwise switch at every step. */}
          {open && !onBreak ? (
            <Button
              variant="secondary"
              ariaBusy={busy}
              onClick={() => {
                if (target === workingOn) {
                  setSamePick(true);
                  return;
                }
                void act(() => switchTo({ token, ...workOn(target) }));
              }}
            >
              Switch
            </Button>
          ) : null}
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
            key="in"
            size="lg"
            ariaBusy={busy}
            onClick={() =>
              punchWithLocation("in", () =>
                clockIn({
                  token,
                  ...(target ? { jobId: target as Id<"jobs"> } : {}),
                }),
              )
            }
          >
            <Icon name="clock" /> Clock in
          </Button>
        ) : (
          <>
            <Button
              key={onBreak ? "back" : "break"}
              size="lg"
              variant="secondary"
              ariaBusy={busy}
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
              ariaBusy={busy}
              onClick={() =>
                punchWithLocation("out", () => clockOut({ token }))
              }
            >
              <Icon name="log-out" /> Clock out
            </Button>
          </>
        )}
      </div>
      {/* Always here, so a screen reader hears what appears in it. */}
      <div className="time-punch__saving" aria-live="polite">
        {slow ? (
          <p>
            Not saved yet. Your punch gets the time it saves, not the time you
            tapped. Keep this page open until this message goes away.
          </p>
        ) : null}
        {busy && tooEarly ? (
          <p>Your last change is still being saved. Try again after that.</p>
        ) : null}
        {locating ? <p>Adding your location.</p> : null}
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

function Timesheets({
  token,
  me,
  openId,
  week,
  onOpen,
  onGone,
}: {
  token: string;
  me: Me;
  openId?: Id<"adminUsers">;
  week?: number;
  onOpen: (shown: Shown) => void;
  onGone: () => void;
}) {
  const thisWeek = shopWeekStart(Date.now());
  const weekStart = week ?? thisWeek;
  const team = useQuery(api.timeClock.team, { token, weekStart });
  const gone =
    team !== undefined &&
    openId !== undefined &&
    !team.some((row) => row.userId === openId);
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);
  const canExport = me.permissions.includes("wages.read");
  const csv = useQuery(
    api.timeClock.payrollCsv,
    canExport ? { token, weekStart } : "skip",
  );

  const latest = weekStart >= thisWeek;
  const goTo = (next: number) => {
    if (next <= thisWeek) onOpen({ week: next });
  };
  // The week goes along, so this entry still means it once a new week starts.
  const toggle = (id: Id<"adminUsers">) =>
    onOpen(id === openId ? { week: weekStart } : { id, week: weekStart });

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
        <h2 className="admin-card__title" aria-live="polite">
          Week of {formatDay(weekStart)}
        </h2>
        <div className="admin-actions time-week__nav">
          <Button
            variant="secondary"
            size="sm"
            ariaLabel="Previous week"
            onClick={() => goTo(shopWeekStart(weekStart - 1))}
          >
            <Icon name="chevron-left" />
          </Button>
          <Button
            variant="secondary"
            size="sm"
            ariaLabel="Next week"
            ariaDisabled={latest}
            ariaDescribedBy={latest ? "latest-week" : undefined}
            onClick={() => goTo(nextWeekStart(weekStart))}
          >
            <Icon name="chevron-right" />
          </Button>
          {canExport ? (
            <Button
              variant="secondary"
              size="sm"
              ariaDisabled={!csv}
              ariaDescribedBy={csv ? undefined : "payroll-loading"}
              onClick={download}
            >
              <Icon name="file-text" /> Payroll CSV
            </Button>
          ) : null}
          <span id="latest-week" hidden>
            This is the current week.
          </span>
          <span id="payroll-loading" hidden>
            The payroll file is still loading.
          </span>
        </div>
      </div>

      {team === undefined ? (
        <LoadingState />
      ) : team.length === 0 ? (
        <EmptyState title="No timesheets to show">
          People appear here once HR sets who reports to whom.
        </EmptyState>
      ) : (
        <div className="adm-stack">
          <WeekHours team={team} weekStart={weekStart} />
          <div className="admin-list admin-list--time">
            {team.map((row) => (
              <Fragment key={row.userId}>
                <button
                  type="button"
                  className="admin-row"
                  aria-expanded={row.userId === openId}
                  onClick={() => toggle(row.userId)}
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
                    name={row.name}
                    weekStart={weekStart}
                  />
                ) : null}
              </Fragment>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

const weekday = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
});

/** The hours of everyone in the list below, by day. */
function WeekHours({
  team,
  weekStart,
}: {
  team: FunctionReturnType<typeof api.timeClock.team>;
  weekStart: number;
}) {
  const now = useMinuteTick();
  const thisWeek = weekStart === shopWeekStart(now);
  const title = "Hours by day";
  const total = team.reduce((sum, row) => sum + row.totals.workedMinutes, 0);
  if (total === 0) {
    return (
      <ChartCard title={title} level={3}>
        <NoChart>No hours {thisWeek ? "this week yet" : "that week"}.</NoChart>
      </ChartCard>
    );
  }
  const monday = dayOf(weekStart);
  const today = dayOf(now);
  return (
    <ChartCard title={title} level={3}>
      <Headline figure={hoursAndMinutes(total)}>
        worked by the crew {thisWeek ? "this week so far" : "that week"}.
      </Headline>
      <BarColumns
        className="adm-cols--week"
        columns={Array.from({ length: 7 }, (_, i) => {
          const day = addDays(monday, i);
          const minutes = team.reduce(
            (sum, row) => sum + (row.days[i] ?? 0),
            0,
          );
          return {
            key: day,
            label: (
              <>
                {weekday.format(new Date(`${day}T12:00:00Z`))}
                {day === today && (
                  <>
                    {" "}
                    <span className="admin-sr-only">(today)</span>
                  </>
                )}
              </>
            ),
            value:
              day > today ? (
                <span className="admin-sr-only">Not yet</span>
              ) : (
                hoursAndMinutes(minutes)
              ),
            size: minutes,
            current: day === today,
          };
        })}
      />
    </ChartCard>
  );
}

/** The add, fix and close shift forms. One is open at a time. */
const CORRECTION = Symbol("correction");

const APPROVED_ELSEWHERE =
  "Someone else approved this week, so your correction was closed.";

/** What is open in a person's week: the entry being fixed, "new" while adding
 * hours nobody punched, or "shift" while closing one. One at a time. */
type OpenForm = Id<"timeEntries"> | "new" | "shift";

function PersonWeek({
  token,
  me,
  userId,
  name,
  weekStart,
}: {
  token: string;
  me: Me;
  userId: Id<"adminUsers">;
  name: string;
  weekStart: number;
}) {
  const week = useQuery(api.timeClock.week, { token, userId, weekStart });
  const approve = useMutation(api.timeClock.approveWeek);
  const { busy, error, run } = useWork();
  const [editing, setEditing] = useState<OpenForm | null>(null);
  // Read out by a screen reader when something is done.
  const [said, setSaid] = useState("");
  // The id of the place that takes the focus once the thing that had it is
  // gone. It may appear only after the week has been read again.
  const focusNext = useRef<string | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const place = focusNext.current
      ? document.getElementById(focusNext.current)
      : null;
    if (!place) return;
    (place.querySelector("button") ?? place).focus();
    focusNext.current = null;
    // The focus can leave it just off the screen.
    if (said === APPROVED_ELSEWHERE) {
      status.current?.scrollIntoView({ block: "nearest" });
    }
  });
  const has = (p: Permission) => me.permissions.includes(p);
  // Nobody corrects their own time; the server refuses it too.
  const canEdit = has("time.edit.all") && userId !== me.id;

  const openForm = (form: OpenForm) => {
    // The week is being approved, which locks it.
    if (busy) return;
    leaveSafely(
      () => {
        focusNext.current = null;
        setSaid("");
        setEditing(form);
      },
      { only: CORRECTION },
    );
  };
  const closeForm = (focusOn: string, done = "") => {
    focusNext.current = focusOn;
    setSaid(done);
    setEditing(null);
  };

  // Somebody else locked the week under an open form.
  const strandedForm =
    editing !== null && !busy && week?.approval?.status === "approved";
  useEffect(() => {
    if (!strandedForm) return;
    focusNext.current = "week-approval";
    setSaid(APPROVED_ELSEWHERE);
    setEditing(null);
  }, [strandedForm]);

  const approveIt = async () => {
    setSaid("");
    const work = () => approve({ token, userId, weekStart });
    // A correction that is still open stays when the week was not approved.
    if (!(await run(work, "The week was not approved. Try again."))) return;
    setEditing(null);
    focusNext.current = "week-approval";
    setSaid("Week approved.");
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
              <span>{span(shift.startedAt, shift.endedAt, "still open")}</span>
              {canEdit && !shift.endedAt && !locked ? (
                editing === "shift" ? (
                  <CloseShift
                    token={token}
                    userId={userId}
                    name={name}
                    inert={busy}
                    startedAt={
                      week.entries.find(
                        (e) => e.shiftId === shift._id && !e.endedAt,
                      )?.startedAt ?? null
                    }
                    onDone={() => closeForm("add-hours", "Shift closed.")}
                    onCancel={() => closeForm("close-shift")}
                  />
                ) : (
                  <span id="close-shift">
                    <Button
                      size="sm"
                      variant="secondary"
                      ariaDisabled={busy}
                      onClick={() => openForm("shift")}
                    >
                      Close shift
                    </Button>
                  </span>
                )
              ) : null}
              <span className="time-shift__where">
                <span>
                  In:{" "}
                  <Where
                    location={shift.clockInLocation}
                    punch="clock in"
                    at={shift.startedAt}
                  />
                </span>
                {shift.endedAt ? (
                  <>
                    <span className="time-shift__dot"> · </span>
                    <span>
                      Out:{" "}
                      <Where
                        location={shift.clockOutLocation}
                        punch="clock out"
                        at={shift.endedAt}
                      />
                    </span>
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
                  name={name}
                  weekStart={weekStart}
                  entry={entry}
                  inert={busy}
                  onSaved={() =>
                    closeForm(`entry-${entry._id}`, "Correction saved.")
                  }
                  onRemoved={() => closeForm("add-hours", "Entry removed.")}
                  onCancel={() => closeForm(`entry-${entry._id}`)}
                />
              ) : (
                <div
                  className="time-entry time-entry--line"
                  id={`entry-${entry._id}`}
                >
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
                      {span(entry.startedAt, entry.endedAt)}
                      {entry.endedAt ? (
                        <>
                          {" "}
                          <span className="time-entry__length">
                            ·{" "}
                            {hoursAndMinutes(
                              Math.round(
                                (entry.endedAt - entry.startedAt) / 60_000,
                              ),
                            )}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </span>
                  {canEdit && !locked && entry.endedAt ? (
                    <Button
                      variant="quiet"
                      size="sm"
                      ariaLabel={`Edit ${workOf(entry)}, ${span(entry.startedAt, entry.endedAt)}`}
                      ariaDisabled={busy}
                      onClick={() => openForm(entry._id)}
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
            name={name}
            weekStart={weekStart}
            inert={busy}
            onSaved={() => closeForm("add-hours", "Hours added.")}
            onCancel={() => closeForm("add-hours")}
          />
        ) : (
          <div className="admin-actions" id="add-hours">
            <Button
              variant="secondary"
              size="sm"
              ariaDisabled={busy}
              onClick={() => openForm("new")}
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

      <div
        className="admin-actions adm-focus-start"
        id="week-approval"
        tabIndex={-1}
      >
        {has("time.approve.team") && userId !== me.id && ended && !locked ? (
          <Button
            ariaBusy={busy}
            // Approving locks the week, which would strand a half-typed
            // correction, so it asks first.
            onClick={() =>
              leaveSafely(approveIt, {
                only: CORRECTION,
                words: {
                  none: {
                    text: "Your correction is not saved. Approve the week without it?",
                    yes: "Approve without it",
                  },
                  some: {
                    text: "What you typed last in your correction is not saved, and the rest is still being sent. Approve the week without what is not saved?",
                    yes: "Approve without it",
                  },
                  all: {
                    text: "Your correction is still being sent. If you approve the week now, check afterwards that it was saved. Approve it anyway?",
                    yes: "Approve anyway",
                  },
                },
              })
            }
          >
            <Icon name="check" /> Approve week
          </Button>
        ) : null}
        {locked ? (
          <TimeMark tone="approved">Approved and locked</TimeMark>
        ) : null}
      </div>
      <p
        ref={status}
        className={
          busy
            ? "admin-note"
            : said === APPROVED_ELSEWHERE
              ? "admin-clash"
              : "admin-sr-only"
        }
        role="status"
      >
        {busy ? (
          "Approving the week…"
        ) : said === APPROVED_ELSEWHERE ? (
          <>
            <strong>{APPROVED_ELSEWHERE}</strong> What you typed was not saved.
          </>
        ) : (
          said
        )}
      </p>
      {locked && canEdit ? (
        <ReopenWeek
          token={token}
          userId={userId}
          weekStart={weekStart}
          onDone={() => {
            focusNext.current = "add-hours";
            setSaid("Week reopened.");
          }}
        />
      ) : null}
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
      {week.approvalHistory.length ? (
        <div className="time-edits">
          <h3 className="adm-subhead">Approval history</h3>
          <ul>
            {week.approvalHistory.map((a) => (
              <li key={a.at}>
                <span className="time-edits__what">
                  {a.status === "approved" ? "Approved" : "Reopened"}
                </span>
                {a.reason ? (
                  <span className="time-edits__why">Reason: {a.reason}</span>
                ) : null}
                <span className="time-edits__who">
                  {a.by}, {dayTime.format(a.at)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {has("wages.read") ? (
        <PayRates token={token} me={me} userId={userId} />
      ) : null}
    </section>
  );
}

/** What a correction did, in a sentence. The times are said once when only the
 * work moved, and the work once when only the times did. */
function whatChanged(edit: Week["edits"][number]): string {
  const { before, after, workBefore, workAfter } = edit;
  const times = (side: NonNullable<typeof before>) =>
    span(side.startedAt, side.endedAt, "still open");
  const on = (work: string | undefined) => (work ? ` · ${work}` : "");
  if (!before) return after ? `Added ${times(after)}${on(workAfter)}` : "";
  if (!after) return `Removed ${times(before)}${on(workBefore)}`;
  if (!before.endedAt && after.endedAt)
    return `Closed ${times(after)}${on(workAfter)}`;
  const moved =
    workBefore !== workAfter ? `from ${workBefore} to ${workAfter}` : "";
  const sameTimes =
    before.startedAt === after.startedAt && before.endedAt === after.endedAt;
  // Still running at the time of the move. It may have ended since, so this
  // says when the move counts from, not that the stretch is open.
  if (moved && sameTimes && !after.endedAt) {
    return `Moved ${moved}, starting ${dayTime.format(after.startedAt)}${whichOfTwo(after.startedAt)}`;
  }
  if (moved && sameTimes) return `Moved ${times(after)} ${moved}`;
  return `Changed from ${times(before)} to ${times(after)}${moved ? ` · moved ${moved}` : on(workAfter)}`;
}

/** One line of the trail: what changed, on which work, why, and who did it. */
function Correction({ edit }: { edit: Week["edits"][number] }) {
  const { clockInLocation, clockOutLocation } = edit.before ?? {};
  return (
    <>
      <span className="time-edits__what">{whatChanged(edit)}</span>
      <span className="time-edits__why">Reason: {edit.reason}</span>
      {clockInLocation || clockOutLocation ? (
        <span className="time-edits__who">
          {clockInLocation ? (
            <>
              Clocked in:{" "}
              <Where
                location={clockInLocation}
                punch="clock in"
                at={edit.before?.startedAt ?? 0}
              />
            </>
          ) : null}
          {clockInLocation && clockOutLocation ? " · " : null}
          {clockOutLocation ? (
            <>
              Clocked out:{" "}
              <Where
                location={clockOutLocation}
                punch="clock out"
                at={edit.before?.endedAt ?? 0}
              />
            </>
          ) : null}
        </span>
      ) : null}
      <span className="time-edits__who">
        {edit.by}, {dayTime.format(edit.at)}
      </span>
    </>
  );
}

type ShiftLocation = Week["shifts"][number]["clockInLocation"];

/** A punch's location as a map link, or why it is missing. */
function Where({
  location,
  punch,
  at,
}: {
  location: ShiftLocation;
  punch: "clock in" | "clock out";
  at: number;
}) {
  if (location === null) return <span>not recorded</span>;
  if (!location.ok) return <TimeMark tone="gps">{location.reason}</TimeMark>;
  const late = Math.floor((location.addedAfterMs ?? 0) / 60_000);
  const q = `${location.lat.toFixed(5)},${location.lng.toFixed(5)}`;
  return (
    <>
      <a
        href={`https://www.google.com/maps?q=${q}`}
        target="_blank"
        rel="noreferrer"
        // A week shows many of these links, so each says which punch it is.
        aria-label={`Map (±${location.accuracyM} m), ${punch} ${dayTime.format(at)}, opens in a new tab`}
      >
        Map (±{location.accuracyM} m)
      </a>
      {late > 0 ? `, added ${late} min after the punch` : null}
    </>
  );
}

/** datetime-local speaks wall-clock time with no zone; read it as shop time. */
function toLocalInput(ms: number): string {
  const p = shopWallTime(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}`;
}

const NOT_SAID = "Pick which one. The clocks went back that night.";

/**
 * A date-and-time box and the instant it stands for. The box holds whole
 * minutes, so one left alone keeps the seconds of `saved`. On the night the
 * clocks go back 1:30 AM comes twice, and `which` says which one is meant. A
 * pick belongs to the time it was made for, so another time asks again.
 */
function useTypedTime(saved?: number) {
  const savedText = saved === undefined ? "" : toLocalInput(saved);
  const [text, setText] = useState(savedText);
  const savedTwice = repeatedTime(savedText);
  const savedWhich =
    !savedTwice || saved === undefined
      ? ""
      : saved < savedTwice.second
        ? "first"
        : "second";
  const [which, setWhich] = useState<"" | "first" | "second">(savedWhich);
  const twice = repeatedTime(text);
  const typed = twice ? (which ? twice[which] : null) : dayTimeToInstant(text);
  const sameMinute =
    saved !== undefined &&
    typed !== null &&
    Math.floor(saved / 60_000) === Math.floor(typed / 60_000);
  return {
    text,
    same: text === savedText && which === savedWhich,
    setText: (next: string) => {
      setText(next);
      setWhich(next === savedText ? savedWhich : "");
    },
    which,
    setWhich,
    twice,
    at: sameMinute ? saved : typed,
    problem: dayTimeProblem(text),
    whichProblem: twice && !which ? NOT_SAID : null,
  };
}

/** What is wrong with an end, and with the pick of which one it was: the time
 * can be right and only the pick put it before the start. */
function endProblems(
  startedAt: number | null,
  end: ReturnType<typeof useTypedTime>,
) {
  const tooSoon = startedAt !== null && end.at !== null && end.at <= startedAt;
  const wrongPick =
    tooSoon && end.twice !== null && end.twice.second > startedAt;
  return {
    problem:
      end.problem ??
      (tooSoon && !wrongPick
        ? "The end has to be after the start. Enter a later time."
        : null),
    whichProblem: wrongPick
      ? "That is before the start. Pick “After change”."
      : end.whichProblem,
  };
}

/** Shown only for a time that came twice: which of the two it was. */
function WhichTime({
  id,
  time,
  what,
  problem = time.whichProblem,
  onChange,
  reveal,
}: {
  id: string;
  time: ReturnType<typeof useTypedTime>;
  what: "start" | "end";
  problem?: string | null;
  /** Told of a pick, after it is kept. */
  onChange: () => void;
  reveal: boolean;
}) {
  if (!time.twice) return null;
  return (
    <Select
      id={id}
      label={`Which ${formatClock(time.twice.first)} was the ${what}?`}
      required
      placeholder="Pick one"
      options={[
        { value: "first", label: "Before change" },
        { value: "second", label: "After change" },
      ]}
      value={time.which}
      onChange={(next) => {
        time.setWhich(next as "first" | "second");
        onChange();
      }}
      hint="The clocks went back that night, so this time came twice."
      error={reveal ? (problem ?? undefined) : undefined}
    />
  );
}

/** The heading of a form that opens in place. It takes the focus, so a
 * keyboard or screen reader starts at what the form is about. */
function FormHeading({ id, children }: { id: string; children: ReactNode }) {
  const opened = useFocusOnOpen<HTMLHeadingElement>();
  return (
    <h3
      className="adm-subhead adm-focus-start"
      id={id}
      ref={opened}
      tabIndex={-1}
    >
      {children}
    </h3>
  );
}

export const reasonProblem = (reason: string) =>
  saysWhy(reason)
    ? null
    : reason.trim()
      ? "That is too short to explain it. Say why in a few words."
      : "Enter a reason.";

/** The box every change to someone's time has to fill in. */
export function ReasonInput({
  id,
  label,
  example,
  value,
  onChange,
  reveal,
}: {
  id: string;
  label: string;
  /** What a good reason looks like here. */
  example: string;
  value: string;
  onChange: (value: string) => void;
  /** True once the person tried to go on without one. */
  reveal: boolean;
}) {
  return (
    <Input
      id={id}
      label={label}
      value={value}
      onChange={onChange}
      required
      maxLength={MAX_REASON_CHARS}
      hint={`Required. Say why, like: ${example}. Saved with your name and the time.`}
      error={reveal ? (reasonProblem(value) ?? undefined) : undefined}
    />
  );
}

/** HR's form for a shift nobody clocked out of: when it really ended, and why. */
function CloseShift({
  token,
  userId,
  name,
  startedAt,
  inert,
  onDone,
  onCancel,
}: {
  token: string;
  userId: Id<"adminUsers">;
  name: string;
  /** When the stretch still running began: the end has to be after it. */
  startedAt: number | null;
  /** While the week is being approved, which closes this form. */
  inert: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const close = useMutation(api.timeClock.closeShift);
  // Blank: a made-up time is too easy to save by mistake.
  const end = useTypedTime();
  const [reason, setReason] = useState("");
  const { busy, error, setError, run } = useWork();
  const { markEdited, sendEdits, leaveForm } = useUnsavedChanges({
    id: CORRECTION,
    same: end.same && reason.trim() === "",
  });
  const gate = useDateGate();

  const { problem, whichProblem } = endProblems(startedAt, end);

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    setError("");
    const endedAt = end.at;
    const ready = gate.ready([
      { id: "shift-ended", problem },
      { id: "shift-ended-which", problem: whichProblem },
      { id: "shift-reason", problem: reasonProblem(reason) },
    ]);
    if (!ready || endedAt === null) return;
    const work = () => close({ token, userId, endedAt, reason });
    const closed = await sendEdits(() =>
      run(work, "The shift was not closed. Try again."),
    );
    if (closed) onDone();
  };
  return (
    <form
      className="time-edit"
      aria-labelledby="close-shift-title"
      inert={inert}
      noValidate
      onSubmit={save}
    >
      <FormHeading id="close-shift-title">Close {name}’s shift</FormHeading>
      <DateField
        id="shift-ended"
        label="Shift ended"
        withTime
        required
        value={end.text}
        onChange={(next) => {
          markEdited();
          end.setText(next);
        }}
        problem={problem}
        reveal={gate.attempt}
      />
      <WhichTime
        id="shift-ended-which"
        what="end"
        time={end}
        problem={whichProblem}
        onChange={markEdited}
        reveal={gate.attempt > 0}
      />
      <ReasonInput
        id="shift-reason"
        label="Reason"
        example="forgot to clock out"
        value={reason}
        onChange={(next) => {
          markEdited();
          setReason(next);
        }}
        reveal={gate.attempt > 0}
      />
      <div className="admin-actions">
        <Button size="sm" type="submit" ariaBusy={busy}>
          Close shift
        </Button>
        <Button
          size="sm"
          variant="quiet"
          ariaBusy={busy}
          onClick={() => {
            if (!busy) leaveForm(onCancel);
          }}
        >
          Cancel
        </Button>
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** The form for time that is wrong: fix or remove `entry`, or, without one,
 * add hours nobody punched. Saving or removing needs a reason. */
function CorrectTime({
  token,
  userId,
  name,
  weekStart,
  entry: current,
  inert,
  onSaved,
  onRemoved,
  onCancel,
}: {
  token: string;
  userId: Id<"adminUsers">;
  name: string;
  /** The week on screen: time started in another one would vanish from view. */
  weekStart: number;
  entry?: Entry;
  /** While the week is being approved, which closes this form. */
  inert: boolean;
  onSaved: () => void;
  onRemoved?: () => void;
  onCancel: () => void;
}) {
  // As it was when the form opened. The live one changes when someone else
  // saves; the server then refuses this form instead of undoing their change.
  const [entry] = useState(current);
  const seen = {
    startedAt: entry?.startedAt ?? 0,
    endedAt: entry?.endedAt,
    jobId: entry?.jobId,
  };
  const add = useMutation(api.timeClock.addEntry);
  const edit = useMutation(api.timeClock.editEntry);
  const remove = useMutation(api.timeClock.removeEntry);
  const isBreak = entry?.kind === "break";
  const jobs = useQuery(
    api.timeClock.jobsOf,
    isBreak ? "skip" : { token, userId },
  );
  const loading = !isBreak && jobs === undefined;
  // The list leaves out archived jobs. Time already on one can stay there.
  const own = entry?.job;
  // "" is shop time, otherwise a job's id. Breaks stay breaks.
  const [workedOn, setWorkedOn] = useState<string>(entry?.jobId ?? "");
  // A new entry starts blank: a made-up time is too easy to save by mistake.
  const start = useTypedTime(entry?.startedAt);
  const end = useTypedTime(entry?.endedAt);
  const [reason, setReason] = useState("");
  const [removing, setRemoving] = useState(false);
  // "Keep it" goes back to the button that asked. This runs after the form's
  // own heading has taken the focus.
  const kept = useRef(false);
  useEffect(() => {
    if (removing || !kept.current) return;
    kept.current = false;
    document.querySelector<HTMLElement>(".time-edit__remove")?.focus();
  }, [removing]);
  const { busy, error, setError, run } = useWork();
  const { markEdited, sendEdits, leaveForm } = useUnsavedChanges({
    id: CORRECTION,
    same:
      start.same &&
      end.same &&
      workedOn === (entry?.jobId ?? "") &&
      reason.trim() === "",
  });
  const gate = useDateGate();

  const startedAt = start.at;
  const endedAt = end.at;
  const outsideWeek =
    startedAt !== null &&
    startedAt !== entry?.startedAt &&
    shopWeekStart(startedAt) !== weekStart;
  const startProblem =
    start.problem ??
    (outsideWeek
      ? "That day is not in the week you have open. Go to that week first."
      : null);
  const { problem: endProblem, whichProblem: endWhichProblem } = endProblems(
    startedAt,
    end,
  );
  const whyProblem = { id: "entry-reason", problem: reasonProblem(reason) };

  /** Every box's change: kept, and counted as not saved yet. */
  const changed = (set: (value: string) => void) => (value: string) => {
    markEdited();
    set(value);
  };

  const send = async (change: () => Promise<unknown>, done?: () => void) => {
    const changed = await sendEdits(() =>
      run(change, "Nothing was changed. Try again."),
    );
    if (changed) done?.();
  };

  const save = (event: SubmitEvent) => {
    event.preventDefault();
    setError("");
    const ready = gate.ready([
      { id: "entry-start", problem: startProblem },
      { id: "entry-start-which", problem: start.whichProblem },
      { id: "entry-end", problem: endProblem },
      { id: "entry-end-which", problem: endWhichProblem },
      whyProblem,
    ]);
    if (!ready || loading || startedAt === null || endedAt === null) return;
    const work = workedOn
      ? { kind: "job" as const, jobId: workedOn as Id<"jobs"> }
      : { kind: "shop" as const };
    const times = { token, startedAt, endedAt, reason };
    void send(
      () =>
        entry
          ? edit({
              ...times,
              entryId: entry._id,
              seen,
              ...(isBreak ? {} : { work }),
            })
          : add({
              ...times,
              userId,
              work: workedOn === "break" ? { kind: "break" } : work,
            }),
      onSaved,
    );
  };

  if (entry && removing) {
    return (
      <fieldset
        className="adm-plain-group time-edit time-edit--ask"
        aria-labelledby="remove-title"
        inert={inert}
      >
        <FormHeading id="remove-title">
          Remove {workOf(entry)}, {span(entry.startedAt, entry.endedAt)}, from{" "}
          {name}’s timesheet?
        </FormHeading>
        <p className="admin-note">
          {isBreak
            ? "The gap stays unpaid. Add hours can put a break back in it. "
            : "It stops counting toward their hours. "}
          The corrections list keeps what was removed, with your reason:{" "}
          {reason.trim()}
        </p>
        <div className="admin-actions">
          <Button
            size="sm"
            ariaBusy={busy}
            onClick={() =>
              send(
                () => remove({ token, entryId: entry._id, seen, reason }),
                onRemoved,
              )
            }
          >
            Yes, remove
          </Button>
          <Button
            size="sm"
            variant="quiet"
            ariaBusy={busy}
            onClick={() => {
              // It is on its way out, so it can no longer be kept.
              if (busy) return;
              setError("");
              kept.current = true;
              setRemoving(false);
            }}
          >
            Keep it
          </Button>
        </div>
        {error ? (
          <p className="admin-gate__error" role="alert">
            {error}
          </p>
        ) : null}
      </fieldset>
    );
  }

  return (
    <form
      className="time-edit"
      aria-labelledby="entry-title"
      inert={inert}
      noValidate
      onSubmit={save}
    >
      <FormHeading id="entry-title">
        {entry
          ? `Fix this time: ${workOf(entry)}, ${span(entry.startedAt, entry.endedAt)}`
          : `Add hours for ${name}`}
      </FormHeading>
      {isBreak ? null : (
        <Select
          label="Worked on"
          options={
            jobs
              ? [
                  { value: "", label: "Shop time" },
                  ...(entry
                    ? []
                    : [{ value: "break", label: "Break, inside a shift" }]),
                  ...(own && !jobs.some((j) => j._id === own._id)
                    ? [own, ...jobs]
                    : jobs
                  ).map((j) => ({
                    value: j._id,
                    label: `${j.number} · ${j.title}`,
                  })),
                ]
              : [{ value: workedOn, label: "Loading jobs…" }]
          }
          value={workedOn}
          onChange={changed(setWorkedOn)}
          hint="Lists the jobs this person has been on. Add them to a job's crew first to put time on it."
        />
      )}
      <div className="admin-grid-2">
        <DateField
          id="entry-start"
          label="Start"
          withTime
          required
          value={start.text}
          onChange={changed(start.setText)}
          problem={startProblem}
          reveal={gate.attempt}
        />
        <DateField
          id="entry-end"
          label="End"
          withTime
          required
          value={end.text}
          onChange={changed(end.setText)}
          problem={endProblem}
          reveal={gate.attempt}
          hint={
            entry
              ? undefined
              : "For a day with a break, add the time before and after it separately."
          }
        />
      </div>
      <WhichTime
        id="entry-start-which"
        what="start"
        time={start}
        onChange={markEdited}
        reveal={gate.attempt > 0}
      />
      <WhichTime
        id="entry-end-which"
        what="end"
        time={end}
        problem={endWhichProblem}
        onChange={markEdited}
        reveal={gate.attempt > 0}
      />
      <ReasonInput
        id="entry-reason"
        label={entry ? "Reason for the change" : "Reason for adding hours"}
        example={entry ? "left early, forgot to punch" : "phone was dead"}
        value={reason}
        onChange={changed(setReason)}
        reveal={gate.attempt > 0}
      />
      <div className="admin-actions">
        <Button size="sm" type="submit" ariaBusy={busy || loading}>
          {entry ? "Save correction" : "Add hours"}
        </Button>
        <Button
          size="sm"
          variant="quiet"
          ariaBusy={busy}
          onClick={() => {
            if (!busy) leaveForm(onCancel);
          }}
        >
          Cancel
        </Button>
        {entry ? (
          <Button
            size="sm"
            variant="secondary"
            className="time-edit__remove"
            onClick={() => {
              if (busy || !gate.ready([whyProblem])) return;
              setError("");
              setRemoving(true);
            }}
          >
            {isBreak ? "Remove this break" : "Remove these hours"}
          </Button>
        ) : null}
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

const money = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

function ReopenWeek({
  token,
  userId,
  weekStart,
  onDone,
}: {
  token: string;
  userId: Id<"adminUsers">;
  weekStart: number;
  onDone: () => void;
}) {
  const reopen = useMutation(api.timeClock.reopenWeek);
  const { busy, error, run } = useWork();
  const [reason, setReason] = useState("");
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: reason.trim() === "",
  });
  const [tried, setTried] = useState(false);

  const reopenIt = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!saysWhy(reason)) {
      setTried(true);
      document.getElementById("reopen-reason")?.focus();
      return;
    }
    const work = () => reopen({ token, userId, weekStart, reason });
    const reopened = await sendEdits(() =>
      run(work, "The week was not reopened. Try again."),
    );
    if (reopened) onDone();
  };

  return (
    <form noValidate onSubmit={reopenIt}>
      <ReasonInput
        id="reopen-reason"
        label="Reason to reopen"
        example="Friday's hours were missing"
        value={reason}
        onChange={(next) => {
          markEdited();
          setReason(next);
        }}
        reveal={tried}
      />
      <div className="admin-actions">
        <Button type="submit" variant="secondary" ariaBusy={busy}>
          Reopen week
        </Button>
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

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
  // The day the form began with. It stays on the last one saved.
  const [firstFrom, setFirstFrom] = useState(from);
  const { busy, error, setError, run } = useWork();
  const [said, setSaid] = useState("");
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: dollars.trim() === "" && from === firstFrom,
  });
  const dates = useDateGate();
  const canWrite = me.permissions.includes("wages.write") && userId !== me.id;
  const fromProblem = dayProblem(from, { required: true });

  const cents = parseMoneyToCents(dollars);
  // Rounding a third decimal would save a rate that nobody typed.
  const rateProblem =
    isPayRate(cents) && !/\.\d{3}/.test(dollars)
      ? null
      : "Enter dollars and cents per hour, like 28.50. The most is 1,000.";

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    setSaid("");
    const effectiveFrom = dayTimeToInstant(`${from}T00:00`);
    const ready = dates.ready([
      { id: "rate-dollars", problem: rateProblem },
      { id: "rate-starting", problem: fromProblem },
    ]);
    if (!ready || effectiveFrom === null || cents === null) return;
    const work = () =>
      setRate({ token, userId, centsPerHour: cents, effectiveFrom });
    const saved = await sendEdits(() =>
      run(work, "The rate was not saved. Try again."),
    );
    if (!saved) return;
    setFirstFrom(from);
    // Unless another one was typed meanwhile.
    setDollars((now) => (now === dollars ? "" : now));
    dates.reset();
    setSaid("Rate saved.");
  };

  return (
    <div className="time-rates">
      <h3 className="adm-subhead">Pay rate</h3>
      {rates === undefined ? null : rates.length === 0 ? (
        <p className="admin-note">No rate on file.</p>
      ) : (
        <ul>
          {rates.map((r) => (
            <li key={r.setAt}>
              {money(r.centsPerHour)}/hr from {formatDay(r.effectiveFrom)}
              {rates.find((x) => x.effectiveFrom === r.effectiveFrom) === r
                ? null
                : " (replaced)"}
            </li>
          ))}
        </ul>
      )}
      {canWrite ? (
        <form
          className="admin-grid-2"
          aria-label="New pay rate"
          noValidate
          onSubmit={save}
        >
          <Input
            id="rate-dollars"
            label="New hourly rate ($)"
            required
            error={dates.attempt > 0 ? (rateProblem ?? undefined) : undefined}
            value={dollars}
            onChange={(next) => {
              markEdited();
              setSaid("");
              setDollars(next);
            }}
            inputMode="decimal"
          />
          <DateField
            id="rate-starting"
            label="Starting"
            hint="Pay changes start on a Monday. If you pick another day, it starts the next Monday."
            required
            value={from}
            onChange={(next) => {
              markEdited();
              setFrom(next);
            }}
            problem={fromProblem}
            reveal={dates.attempt}
          />
          <div className="admin-actions">
            <Button size="sm" type="submit" ariaBusy={busy}>
              Set rate
            </Button>
          </div>
        </form>
      ) : null}
      <p className={said ? "admin-note" : "admin-sr-only"} role="status">
        {said}
      </p>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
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
                  <Icon className="time-job-hours__chev" name="chevron-right" />
                  <span>{p.name}</span>
                  <span>{hoursAndMinutes(p.minutes)}</span>
                </summary>
                <ul>
                  {p.entries.map((e) => (
                    <li key={e._id}>
                      <span>{span(e.startedAt, e.endedAt ?? undefined)}</span>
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
          <p className="admin-note">
            Adds up the lines above, each rounded to the minute. The timesheet
            rounds once per week, so it can differ by a few minutes.
          </p>
        </>
      )}
    </section>
  );
}

"use client";

import {
  type ComponentProps,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { Button, Icon, Input, ReadOnlyFields, Select } from "@/components/ds";
import { formatMoney, parseMoneyToCents } from "@/lib/invoice-format";
import type { Id } from "../../../convex/_generated/dataModel";
import { printableNote } from "../../../convex/noteLines";
import {
  formatPercent,
  MILESTONE_MAX,
  maxShare,
  milestoneCents,
  type Schedule,
  type SplitBy,
  sameSchedule,
  scheduleFault,
  scheduleProblem,
  sumProblem,
  switchSplit,
} from "../../../convex/proposalMath";
import { RecordForms } from "./archive";
import type { EditorExtra } from "./document-editor";
import { useFailureInView } from "./focus";
import { useLeftOut } from "./left-out";
import { ScreenLink } from "./links";
import { leftOutOf, putAccepted } from "./printable-text";
import { newLineId, useRemovedLines } from "./removed-lines";
import { StatusMark } from "./shell";

/** A milestone as the form holds it: numbers stay text while they are typed. */
type Row = {
  id: string;
  name: string;
  share: string;
  due: string;
  daysToPay: string;
};
type Form = { splitBy: SplitBy; rows: Row[] };

/** What was typed, and the saved schedule that it was typed over. */
type Typed = { over: Schedule; form: Form };

/** Billing an accepted proposal, one milestone at a time. */
export type MilestoneBilling = {
  /** The invoice that bills this milestone, if one does. */
  invoiceOf: (
    milestoneId: string,
  ) => { _id: Id<"invoices">; number: string; standing: string } | null;
  /** Bills it. `cents` is what the screen says it comes to. */
  bill: (milestoneId: string, cents: number) => Promise<unknown>;
  onOpen: (invoice: Id<"invoices">) => void;
  /** An invoice is there, so the milestones can't be changed. */
  locked: boolean;
};
type StepOf = Parameters<EditorExtra["render"]>[0]["step"];
type Refused = Parameters<EditorExtra["render"]>[0]["refused"];

const SPLIT_OPTIONS = [
  { value: "percent", label: "Percent of the total" },
  { value: "amount", label: "Dollar amounts" },
] satisfies { value: SplitBy; label: string }[];

const boxId = (row: Row, box: "name" | "due" | "share" | "daysToPay") =>
  `milestone-${row.id}-${box}`;

/** A share as it is typed. None yet is an empty box, not a 0. */
function shareText(share: number, splitBy: SplitBy): string {
  if (share === 0) return "";
  return (
    splitBy === "percent" ? formatPercent(share) : formatMoney(share)
  ).replace(/[$%]/, "");
}

/** What is typed as a share, or null when it can't be used. */
function shareOf(text: string, splitBy: SplitBy): number | null {
  const typed = text.trim().replace(/%$/, "");
  if (typed === "") return 0;
  // Two decimals is as fine as a percent is stored.
  if (splitBy === "percent" && !/^\d*\.?\d{0,2}$/.test(typed)) return null;
  // Both are counted in hundredths.
  const share = parseMoneyToCents(typed);
  return share === null || share < 0 || share > maxShare(splitBy)
    ? null
    : share;
}

function daysOf(text: string): number | null {
  const days = /^\d+$/.test(text.trim()) ? Number(text) : null;
  return days === null || days > MILESTONE_MAX.daysToPay ? null : days;
}

/** Why this milestone can't be saved, and the box to fix, or null. */
function rowProblem(
  row: Row,
  splitBy: SplitBy,
): { id: string; problem: string } | null {
  if (shareOf(row.share, splitBy) === null) {
    return {
      id: boxId(row, "share"),
      problem:
        splitBy === "percent"
          ? "Enter a percent from 0 to 100, like 33.34."
          : "Enter an amount, like 2,500.00.",
    };
  }
  if (daysOf(row.daysToPay) === null) {
    return {
      id: boxId(row, "daysToPay"),
      problem: `Enter whole days, 0 to ${MILESTONE_MAX.daysToPay}.`,
    };
  }
  return null;
}

const toForm = ({ splitBy, milestones }: Schedule): Form => ({
  splitBy,
  rows: milestones.map((milestone) => ({
    ...milestone,
    share: shareText(milestone.share, splitBy),
    daysToPay: String(milestone.daysToPay),
  })),
});

/** What would be saved. A number that can't be used counts as 0: the form
 * refuses to save it (`rowProblem`). */
const toSchedule = ({ splitBy, rows }: Form): Schedule => ({
  splitBy,
  milestones: rows.map((row) => ({
    id: row.id,
    name: row.name.trim(),
    share: shareOf(row.share, splitBy) ?? 0,
    due: row.due.trim(),
    daysToPay: daysOf(row.daysToPay) ?? 0,
  })),
});

const problemsIn = ({ splitBy, rows }: Form) =>
  rows.flatMap((row) => rowProblem(row, splitBy) ?? []);

const readsAs = (form: Form, schedule: Schedule) =>
  problemsIn(form).length === 0 && sameSchedule(toSchedule(form), schedule);

/** What keeps the proposal from going out, and the box to fix. What is wrong
 * with no one box is left for the server to say. */
const sendProblem = (form: Form, totalCents: number) => {
  const fault = scheduleFault(toSchedule(form), totalCents);
  if (!fault) return null;
  const { problem, at } = fault;
  const row = at && form.rows[at.milestone];
  return row ? { id: boxId(row, at.box), problem } : { problem };
};

const CLASH =
  "Someone else has changed the milestones too. Saving puts yours in their place.";

/** The milestones of a proposal, as the part of its form that a quote does not
 * have. `archived` is while nothing can be changed: then it shows what is saved,
 * as it does while they are locked. `billing` is null until it is accepted. */
export function useMilestones(
  saved: Schedule,
  archived: boolean,
  billing: MilestoneBilling | null,
  /** For the milestones that are added. */
  defaultDaysToPay: number,
): EditorExtra {
  const locked = billing?.locked ?? false;
  const [typed, setTyped] = useState<Typed>();
  const savedForm = useMemo(() => toForm(saved), [saved]);
  const form = (archived || locked ? undefined : typed?.form) ?? savedForm;
  const clash =
    typed !== undefined &&
    !sameSchedule(typed.over, saved) &&
    !readsAs(typed.form, saved);

  return {
    same: typed === undefined || readsAs(typed.form, saved),
    problems: problemsIn(form),
    sendProblem: (totalCents) => sendProblem(form, totalCents),
    news: clash ? CLASH : null,
    tells: form.rows.map(({ id }) => id),
    changes: () => {
      if (typed === undefined || readsAs(typed.form, saved)) return null;
      const proposal = toSchedule(typed.form);
      return {
        patch: { proposal, proposalWas: saved },
        // More may have been typed while it was saved.
        saved: () =>
          setTyped((now) =>
            now && now.form !== typed.form
              ? { ...now, over: proposal }
              : undefined,
          ),
      };
    },
    discard: () => setTyped(undefined),
    render: ({
      totalCents,
      before,
      sending,
      reveal,
      sendRefused,
      markEdited,
      step,
      refused,
    }) => (
      <MilestonesCard
        key="milestones"
        billing={billing}
        step={step}
        refused={refused}
        defaultDaysToPay={defaultDaysToPay}
        form={form}
        savedForm={savedForm}
        totalCents={totalCents}
        before={before}
        reveal={reveal}
        sendRefused={sendRefused}
        clash={clash && !sending && !locked}
        onChange={(change) => {
          setTyped((now) => ({
            over: now?.over ?? saved,
            form: change(now?.form ?? savedForm),
          }));
          markEdited();
        }}
        onDiscard={() => setTyped(undefined)}
        // While a save runs, what is saved changes because of this form.
        onSettle={() => {
          if (!typed || sending || sameSchedule(typed.over, saved)) return;
          // It read as saved, so it was no change: it must not come back as
          // one over what somebody else has saved since.
          if (readsAs(typed.form, typed.over)) setTyped(undefined);
          else if (readsAs(typed.form, saved)) {
            setTyped({ ...typed, over: saved });
          }
        }}
      />
    ),
  };
}

type Change<T> = (change: (now: T) => T) => void;

function MilestonesCard({
  billing,
  step,
  refused,
  defaultDaysToPay,
  form,
  savedForm,
  totalCents,
  before,
  reveal,
  sendRefused,
  clash,
  onChange,
  onDiscard,
  onSettle,
}: {
  billing: MilestoneBilling | null;
  step: StepOf;
  refused: Refused;
  defaultDaysToPay: number;
  form: Form;
  savedForm: Form;
  totalCents: number;
  /** What the problems stand in the way of, such as "send this". */
  before: string;
  /** Above 0 once a save was refused, so each box shows what is wrong. */
  reveal: number;
  /** The last press was refused for a `sendProblem`. */
  sendRefused: boolean;
  clash: boolean;
  onChange: Change<Form>;
  onDiscard: () => void;
  /** Runs after every draw, to drop what is no change any more. */
  onSettle: () => void;
}) {
  const closed = useContext(ReadOnlyFields) || billing?.locked === true;
  const { splitBy, rows } = form;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(onSettle);

  const schedule = toSchedule(form);
  const unusable = rows.findIndex(
    ({ share }) => shareOf(share, splitBy) === null,
  );
  const sum =
    rows.length === 0
      ? ""
      : unusable >= 0
        ? `Milestone ${unusable + 1} is not counted: its share can't be used.`
        : (sumProblem(schedule, totalCents) ??
          (splitBy === "percent"
            ? "Adds up to 100%."
            : `Adds up to ${formatMoney(totalCents)}, the whole price.`));
  const added = unusable < 0 && sumProblem(schedule, totalCents) === null;
  const left = added ? scheduleProblem(schedule, totalCents) : null;
  const fault = sendRefused ? sendProblem(form, totalCents) : null;
  // The box that was in the way at that press. The next one is only named in the
  // sum below, or the page would move while someone types in the first.
  const [blamed, setBlamed] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(0);
  if (revealed !== reveal) {
    setRevealed(reveal);
    setBlamed(fault?.id ?? null);
  } else if (blamed !== null && blamed !== fault?.id) setBlamed(null);
  const keptBack = fault?.id === blamed ? fault : null;
  // What is said under the box is not said again below.
  const toDo = keptBack ? null : left;
  const summary = [
    sum === keptBack?.problem ? "" : sum,
    toDo && `Before you can ${before}: ${toDo}`,
  ]
    .filter(Boolean)
    .join(" ");
  // Read out once a box is left, not at every key.
  const [told, setTold] = useState("");
  if (told && told !== summary) setTold("");
  // It is told once what a press left is drawn.
  const [pressed, setPressed] = useState(false);
  if (pressed) {
    setPressed(false);
    setTold(summary);
  }

  // The other way of counting has no room for these, so they would be lost.
  const stuck =
    unusable >= 0
      ? "To change this, fix the shares first."
      : (splitBy === "amount" || totalCents <= 0) &&
          schedule.milestones.some(({ share }) => share > totalCents)
        ? totalCents > 0
          ? "To change this, make the price more than each share first."
          : "To change this, add a price first."
        : undefined;

  return (
    <section className="admin-card adm-stack" aria-labelledby="milestones">
      <h2
        className="admin-card__title"
        id="milestones"
        ref={heading}
        tabIndex={-1}
      >
        Milestones
      </h2>
      <p className="admin-note">
        What the customer pays, and when. Shares are of the total with tax.
      </p>
      <RecordForms closed={closed}>
        <Select
          label="Split the price by"
          options={SPLIT_OPTIONS}
          value={splitBy}
          disabled={stuck !== undefined}
          hint={stuck}
          onChange={(to) => {
            onChange((now) =>
              toForm(switchSplit(toSchedule(now), to as SplitBy, totalCents)),
            );
            setPressed(true);
          }}
        />
      </RecordForms>
      {/* Its own Undo would bring back dollars as a percent, so it goes when
       * the split changes. */}
      <MilestoneRows
        key={splitBy}
        billing={billing}
        step={step}
        refused={refused}
        defaultDaysToPay={defaultDaysToPay}
        splitBy={splitBy}
        rows={rows}
        saved={savedForm.rows}
        cents={milestoneCents(schedule, totalCents)}
        problem={
          keptBack && {
            ...keptBack,
            problem: `Before you can ${before}: ${keptBack.problem}`,
          }
        }
        reveal={reveal}
        onChange={(change) =>
          onChange((now) => ({ ...now, rows: change(now.rows) }))
        }
        onLeaveBox={() => setPressed(true)}
      />
      {summary ? (
        <p className={added && !toDo ? "admin-note" : "admin-clash"}>
          {summary}
        </p>
      ) : rows.length > 0 ? null : closed ? (
        <p className="admin-note">No milestones yet.</p>
      ) : (
        <p className="admin-note">
          No milestones yet. Add at least one before you {before}.
        </p>
      )}
      <p className="admin-sr-only" role="status">
        {told}
      </p>
      <div className="admin-live" role="status">
        {clash ? <p className="admin-clash">{CLASH}</p> : null}
      </div>
      {clash ? (
        <span className="admin-drop-mine">
          <Button
            variant="quiet"
            size="sm"
            onClick={() => {
              flushSync(onDiscard);
              heading.current?.focus();
            }}
          >
            Drop mine and show theirs
          </Button>
        </span>
      ) : null}
    </section>
  );
}

function MilestoneRows({
  billing,
  step,
  refused,
  defaultDaysToPay,
  splitBy,
  rows,
  saved,
  cents,
  problem: sendingProblem,
  reveal,
  onChange,
  onLeaveBox,
}: {
  billing: MilestoneBilling | null;
  step: StepOf;
  refused: Refused;
  defaultDaysToPay: number;
  splitBy: SplitBy;
  rows: Row[];
  saved: Row[];
  /** What each one comes to. */
  cents: number[];
  /** What keeps the proposal from going out, once a save was refused. */
  problem: { id: string; problem: string } | null;
  reveal: number;
  onChange: Change<Row[]>;
  /** Runs too when a milestone was removed or put back. */
  onLeaveBox: () => void;
}) {
  const archived = useContext(ReadOnlyFields);
  const closed = archived || billing?.locked === true;
  const { remove, list, note } = useRemovedLines(
    rows,
    saved,
    (change) => {
      onChange(change);
      onLeaveBox();
    },
    "milestone",
  );
  const [moved, setMoved] = useState("");
  const refusal = useFailureInView<HTMLParagraphElement>(
    rows.some(({ id }) => id === refused?.key) ? (refused?.error ?? "") : "",
  );

  const update = (id: string, patch: Partial<Row>) => {
    setMoved("");
    onChange((now) =>
      now.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  };

  const move = (row: Row, from: number, by: 1 | -1) => {
    const to = from + by;
    if (to < 0 || to >= rows.length) return;
    flushSync(() => {
      onChange((now) =>
        now.filter(({ id }) => id !== row.id).toSpliced(to, 0, row),
      );
      setMoved(
        `Moved ${row.name.trim() || "it"} to ${to + 1} of ${rows.length}.`,
      );
    });
    // The browser drops the focus of what is moved in the page.
    list.current?.children[to]
      ?.querySelectorAll<HTMLElement>(".admin-milestone-moves button")
      [by < 0 ? 0 : 1]?.focus();
  };

  return (
    <div className="admin-lines" ref={list}>
      {rows.map((row, index) => {
        const problem =
          (reveal > 0 ? rowProblem(row, splitBy) : null) ?? sendingProblem;
        const errorIn = (id: string) =>
          problem?.id === id ? problem.problem : undefined;
        const usable = shareOf(row.share, splitBy) !== null;
        const invoice = billing?.invoiceOf(row.id);
        return (
          // biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks to the grid.
          <div
            key={row.id}
            role="group"
            tabIndex={-1}
            aria-label={`Milestone ${index + 1}`}
            className="admin-line"
          >
            <p className="admin-line__no" aria-hidden="true">
              Milestone {index + 1}
            </p>
            <RecordForms closed={closed}>
              <div className="admin-line-grid admin-line-grid--milestone">
                <PrintedInput
                  label="Name"
                  id={boxId(row, "name")}
                  error={errorIn(boxId(row, "name"))}
                  value={row.name}
                  maxLength={MILESTONE_MAX.name}
                  onChange={(name) => update(row.id, { name })}
                  onBlur={onLeaveBox}
                  className="admin-milestone-name"
                />
                <PrintedInput
                  label="When it is due"
                  id={boxId(row, "due")}
                  error={errorIn(boxId(row, "due"))}
                  value={row.due}
                  maxLength={MILESTONE_MAX.due}
                  placeholder="On acceptance"
                  onChange={(due) => update(row.id, { due })}
                  onBlur={onLeaveBox}
                  className="admin-milestone-due"
                />
                {/* In dollars, as text, it is the amount under it again. */}
                {closed && splitBy === "amount" ? null : (
                  <Input
                    label={splitBy === "percent" ? "Share (%)" : "Share ($)"}
                    id={boxId(row, "share")}
                    error={errorIn(boxId(row, "share"))}
                    value={row.share}
                    inputMode="decimal"
                    adornment={splitBy === "amount" ? "$" : undefined}
                    onChange={(share) => update(row.id, { share })}
                    onBlur={onLeaveBox}
                    className="admin-milestone-share"
                  />
                )}
                <Input
                  label="Days to pay"
                  id={boxId(row, "daysToPay")}
                  error={errorIn(boxId(row, "daysToPay"))}
                  value={row.daysToPay}
                  inputMode="numeric"
                  onChange={(daysToPay) => update(row.id, { daysToPay })}
                  onBlur={onLeaveBox}
                  className="admin-milestone-days"
                />
              </div>
            </RecordForms>
            <div className="admin-line-foot admin-line-foot--milestone">
              <span className="admin-milestone-money">
                <span className="admin-line-amount">
                  {usable ? formatMoney(cents[index] ?? 0) : "—"}
                </span>
                {billing && invoice ? (
                  <span className="admin-milestone-invoice">
                    <StatusMark status={invoice.standing} />
                    <ScreenLink
                      className="admin-linkish"
                      to={{ name: "invoice", id: invoice._id }}
                      onOpen={() => billing.onOpen(invoice._id)}
                    >
                      {invoice.number}
                    </ScreenLink>
                  </span>
                ) : billing && !archived ? (
                  <BillButton
                    name={row.name.trim() || `Milestone ${index + 1}`}
                    {...step(
                      `Invoice milestone ${index + 1}`,
                      () => billing.bill(row.id, cents[index] ?? 0),
                      row.id,
                    )}
                  />
                ) : null}
              </span>
              {closed ? null : (
                <span className="admin-milestone-moves">
                  {([-1, 1] as const).map((by) => (
                    <Button
                      key={by}
                      variant="ghost"
                      size="sm"
                      harmless
                      ariaDisabled={!rows[index + by]}
                      ariaLabel={`Move milestone ${index + 1} ${by < 0 ? "up" : "down"}`}
                      onClick={() => move(row, index, by)}
                    >
                      <Icon name={by < 0 ? "chevron-up" : "chevron-down"} />
                    </Button>
                  ))}
                  <Button
                    variant="ghost"
                    size="sm"
                    harmless
                    ariaLabel={`Remove milestone ${index + 1}`}
                    onClick={() => {
                      setMoved("");
                      remove(row, index);
                    }}
                  >
                    <Icon name="x" /> Remove
                  </Button>
                </span>
              )}
            </div>
            {refused?.key === row.id ? (
              <p className="admin-gate__error" role="alert" ref={refusal}>
                {refused.error}
              </p>
            ) : null}
          </div>
        );
      })}
      {closed ? null : note}
      <p className="admin-sr-only" role="status">
        {moved}
      </p>
      {closed ? null : rows.length >= MILESTONE_MAX.count ? (
        <p className="admin-note">
          A proposal can have up to {MILESTONE_MAX.count} milestones.
        </p>
      ) : (
        <span>
          <Button
            variant="secondary"
            onClick={() => {
              flushSync(() => {
                setMoved("");
                onChange((now) => [
                  ...now,
                  {
                    id: newLineId(),
                    name: "",
                    share: "",
                    due: "",
                    daysToPay: String(defaultDaysToPay),
                  },
                ]);
              });
              list.current?.children[rows.length]
                ?.querySelector("input")
                ?.focus();
            }}
          >
            <Icon name="plus" /> Add milestone
          </Button>
        </span>
      )}
    </div>
  );
}

/** A box for text that prints. What the PDF can't print is left out, and that
 * is said. */
function PrintedInput({
  onChange,
  ...box
}: Omit<ComponentProps<typeof Input>, "onChange" | "under" | "describedBy"> & {
  onChange: (text: string) => void;
}) {
  const leftOut = useLeftOut();
  return (
    <Input
      {...box}
      describedBy={leftOut.describedBy}
      under={leftOut.note}
      onChange={(typed, { target }) => {
        const text = printableNote(typed);
        putAccepted(target, typed, text);
        leftOut.tell(leftOutOf(typed));
        onChange(text);
      }}
    />
  );
}

function BillButton({ name, ...step }: { name: string } & ReturnType<StepOf>) {
  return (
    <Button
      variant="secondary"
      size="sm"
      ariaLabel={`Invoice this: ${name}`}
      {...step}
    >
      {step.ariaBusy ? "Working…" : "Invoice this"}
    </Button>
  );
}

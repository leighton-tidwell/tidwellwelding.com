"use client";

import { useContext, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button, Checkbox, Input, ReadOnlyFields } from "@/components/ds";
import { sameBox } from "../../../convex/lib/boxes";
import {
  TERMS_BOXES,
  TERMS_MAX,
  type Terms,
  type TermsEdits,
  termsProblem,
} from "../../../convex/lib/proposalTerms";
import { printableNote } from "../../../convex/noteLines";
import { listed } from "./clashes";
import type { EditorExtra } from "./document-editor";
import { without } from "./use-boxes";

/** The terms as a form holds them. `own` is kept while `useOwn` is off, so
 * turning it back on brings back what was typed. */
export type TermsForm = Record<(typeof TERMS_BOXES)[number]["box"], string> & {
  useOwn: boolean;
  own: string;
};

/** A box and what is now in it. */
type TermsChange = {
  [Box in keyof TermsForm]: [box: Box, value: TermsForm[Box]];
}[keyof TermsForm];

const OWN_TERMS = "Write my own terms";

/** What each box is called, for the notes about it. */
export const TERMS_NAMES = {
  ...(Object.fromEntries(
    TERMS_BOXES.map(({ box, heading }) => [box, heading]),
  ) as Record<(typeof TERMS_BOXES)[number]["box"], string>),
  useOwn: OWN_TERMS,
  own: "Your terms",
} satisfies Record<keyof TermsForm, string>;

export const OWN_BOX_ID = "own-terms";

export const toTermsForm = ({ own, ...boxes }: Terms): TermsForm => ({
  ...boxes,
  useOwn: own !== undefined,
  own: own ?? "",
});

/** What was typed over what is stored. Own terms that are being typed stay in
 * view when somebody else turns them off, or they would be lost at the save. */
export const shownTerms = (
  stored: TermsForm,
  edits: Partial<TermsForm>,
): TermsForm => ({
  ...stored,
  ...edits,
  useOwn: edits.useOwn ?? (edits.own !== undefined || stored.useOwn),
});

/** What is missing, or null. */
export const formProblem = ({ useOwn, own, ...boxes }: TermsForm) =>
  termsProblem(useOwn ? { ...boxes, own } : boxes);

/** The boxes that were changed, as the server takes them, and what it had in
 * them when they were last drawn. */
export function termsPatch(
  { useOwn, own, ...boxes }: Partial<TermsForm>,
  form: TermsForm,
  saved: Terms,
): { terms: TermsEdits; termsWere: TermsEdits } {
  const terms: TermsEdits = { ...boxes };
  if (useOwn !== undefined || own !== undefined) {
    terms.own = form.useOwn ? form.own : null;
  }
  const were = { ...saved, own: saved.own ?? null };
  return {
    terms,
    termsWere: Object.fromEntries(
      Object.keys(terms).map((box) => [box, were[box as keyof Terms]]),
    ),
  };
}

/** One box of terms. The PDF prints only some characters and the text has a
 * limit, so what is left out is said: typing or a paste would otherwise lose it
 * without a word. */
function TermsBox({
  max,
  hint,
  value,
  onChange,
  ...box
}: {
  id?: string;
  label: string;
  className?: string;
  rows: number;
  max: number;
  hint?: string;
  error?: string;
  value: string;
  describedBy?: string;
  onChange: (value: string) => void;
}) {
  const [left, setLeft] = useState("");
  // Only once it gets near, or six boxes would each carry a count.
  const count =
    value.length > max * 0.8
      ? `${value.length.toLocaleString("en-US")} of ${max.toLocaleString("en-US")} characters used.`
      : "";
  return (
    <>
      <Input
        {...box}
        multiline
        hint={[hint, count].filter(Boolean).join(" ") || undefined}
        value={value}
        onChange={(typed, { target }) => {
          const next = printableNote(typed);
          // As in the notes box: text added at the end is cut at the limit, and
          // text added elsewhere is refused, or the end would be lost.
          const accepted =
            next.length <= max || next.length < value.length
              ? next
              : next.startsWith(value)
                ? next.slice(0, max)
                : value;
          setLeft(
            accepted !== next
              ? `This box is full at ${max.toLocaleString("en-US")} characters. Text past that was not added.`
              : next.length < typed.length
                ? "Characters the PDF can't print were left out."
                : "",
          );
          if (accepted !== typed) {
            // Put in here, or React would do it and leave the cursor at the end.
            // What is after the cursor is still there, so it is counted back.
            const after = printableNote(
              typed.slice(target.selectionStart ?? typed.length),
            ).length;
            target.value = accepted;
            const at = accepted.length - after;
            target.setSelectionRange(at, at);
          }
          if (accepted !== value) onChange(accepted);
        }}
      />
      <p className={left ? "admin-note" : "admin-sr-only"} role="status">
        {left}
      </p>
    </>
  );
}

/** The boxes for the terms of a proposal, or for what new ones start with. Put
 * them in an `adm-stack`. */
export function TermsFields({
  form,
  error,
  describedBy = () => undefined,
  onChange,
}: {
  form: TermsForm;
  /** Why the shop's own terms can't be saved or sent. */
  error?: string;
  describedBy?: (box: keyof TermsForm) => string | undefined;
  onChange: (...change: TermsChange) => void;
}) {
  const closed = useContext(ReadOnlyFields);
  return (
    <>
      {closed ? null : (
        <Checkbox
          label={OWN_TERMS}
          describedBy={describedBy("useOwn")}
          checked={form.useOwn}
          onChange={(on) => onChange("useOwn", on)}
        />
      )}
      {form.useOwn ? (
        <TermsBox
          id={OWN_BOX_ID}
          label={TERMS_NAMES.own}
          hint="Prints in place of the boxes. The payment schedule still prints above it."
          error={error}
          rows={12}
          max={TERMS_MAX.own}
          value={form.own}
          onChange={(typed) => onChange("own", typed)}
          describedBy={describedBy("own")}
        />
      ) : (
        TERMS_BOXES.map(({ box, heading }) => (
          <TermsBox
            key={box}
            label={heading}
            className="admin-terms-box"
            rows={2}
            max={TERMS_MAX.box}
            value={form[box]}
            onChange={(typed) => onChange(box, typed)}
            describedBy={describedBy(box)}
          />
        ))
      )}
    </>
  );
}

/** What was typed, and what each of those boxes said before. */
type Typed = { edits: Partial<TermsForm>; over: Partial<TermsForm> };
const NOTHING: Typed = { edits: {}, over: {} };

const boxesIn = (edits: Partial<TermsForm>) =>
  Object.keys(edits) as (keyof TermsForm)[];

/** The terms of a proposal, as a part of its form. `closed` is while nothing
 * can be changed: then it shows what is saved. */
export function useTerms(saved: Terms, closed: boolean): EditorExtra {
  const [typed, setTyped] = useState(NOTHING);
  const stored = toTermsForm(saved);
  const { edits, over } = typed;
  const form = closed ? stored : shownTerms(stored, edits);
  const changed = boxesIn(edits).filter(
    (box) => !sameBox(box, edits[box], stored[box]),
  );
  const clashes = changed.filter(
    (box) => !sameBox(box, over[box], stored[box]),
  );
  const news =
    clashes.length > 0
      ? `Someone else has changed the terms too: ${listed.format(clashes.map((box) => TERMS_NAMES[box]))}. Saving puts yours in their place.`
      : null;

  return {
    same: changed.length === 0,
    problems: [],
    sendProblem: () => ({ id: OWN_BOX_ID, problem: formProblem(form) }),
    news,
    changes: () => {
      if (changed.length === 0) return null;
      const sent = Object.fromEntries(
        changed.map((box) => [box, edits[box]]),
      ) as Partial<TermsForm>;
      return {
        patch: termsPatch(sent, form, saved),
        // More may have been typed while it was saved.
        saved: () =>
          setTyped((now) => {
            const done = boxesIn(sent).filter(
              (box) => now.edits[box] === sent[box],
            );
            return {
              edits: without(now.edits, done),
              over: without({ ...now.over, ...sent }, done),
            };
          }),
      };
    },
    discard: () => setTyped(NOTHING),
    render: ({ before, sending, reveal, markEdited }) => (
      <ReadOnlyFields key="terms" value={closed}>
        <TermsCard
          form={form}
          before={before}
          reveal={reveal}
          news={sending || closed ? null : news}
          onChange={(box, value) => {
            setTyped((now) => ({
              edits: { ...now.edits, [box]: value },
              over: { [box]: stored[box], ...now.over },
            }));
            markEdited();
          }}
          onDiscard={() => setTyped((now) => withoutBoxes(now, clashes))}
          onSettle={() => {
            // While a save runs, what is saved changes because of this form.
            if (sending) return;
            // It reads as saved, so it is no change: it must not come back as
            // one over what somebody else saves next.
            const settled = boxesIn(edits).filter(
              (box) =>
                !sameBox(box, over[box], stored[box]) &&
                (sameBox(box, edits[box], stored[box]) ||
                  sameBox(box, edits[box], over[box])),
            );
            if (settled.length > 0)
              setTyped((now) => withoutBoxes(now, settled));
          }}
        />
      </ReadOnlyFields>
    ),
  };
}

/** What was typed, without these boxes. */
const withoutBoxes = (
  { edits, over }: Typed,
  gone: (keyof TermsForm)[],
): Typed => ({
  edits: without(edits, gone),
  over: without(over, gone),
});

function TermsCard({
  form,
  before,
  reveal,
  news,
  onChange,
  onDiscard,
  onSettle,
}: {
  form: TermsForm;
  /** What the problem stands in the way of, such as "send this". */
  before: string;
  /** Above 0 once a save or a send was refused. */
  reveal: number;
  /** That somebody else has changed some of the same boxes, or null. */
  news: string | null;
  onChange: (...change: TermsChange) => void;
  onDiscard: () => void;
  /** Runs after every draw, to drop what is no change any more. */
  onSettle: () => void;
}) {
  const closed = useContext(ReadOnlyFields);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(onSettle);
  const missing = formProblem(form);
  const problem = missing ? `Before you can ${before}: ${missing}` : undefined;
  const refused = reveal > 0;

  return (
    <section className="admin-card adm-stack" aria-labelledby="terms">
      <h2 className="admin-card__title" id="terms" ref={heading} tabIndex={-1}>
        Terms
      </h2>
      {closed ? null : (
        <p className="admin-note">
          For this proposal only. An empty box does not print.
        </p>
      )}
      <TermsFields
        form={form}
        error={refused ? problem : undefined}
        onChange={onChange}
      />
      {problem && !refused ? <p className="admin-clash">{problem}</p> : null}
      <div className="admin-live" role="status">
        {news ? <p className="admin-clash">{news}</p> : null}
      </div>
      {news ? (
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

"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import {
  type ReactNode,
  type SubmitEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button, Input } from "@/components/ds";
import {
  EDITION_MAX,
  STATEMENT_MAX,
  TITLE_MAX,
} from "@/lib/signed-pdf/page-texts";
import { tooBig } from "@/lib/signed-pdf/upload-problems";
import { api } from "../../../convex/_generated/api";
import { dayProblem } from "../../../convex/lib/dates";
import DateField, { useDateGate } from "./date-field";
import { failureText } from "./failure-text";
import { Field } from "./paper";
import {
  type Checked,
  kilobytes,
  NOT_KNOWN,
  type Refusal,
  refusalsOf,
} from "./paper-refusals";
import { type Back, LoadingState, PageHeader } from "./shell";
import { FOR } from "./task-list";
import { sameForm, trackUpload, useUnsavedChanges } from "./unsaved-changes";

type Limits = FunctionReturnType<typeof api.paperUpload.limits>;
type Act = keyof Limits;
type Props = {
  token: string;
  back: Back;
  /** Opens the document that was saved. */
  onAdded: (sha256: string) => void;
};

const EMPTY = {
  act: "",
  title: "",
  editionLabel: "",
  editionDate: "",
  statement: "",
};
type Form = typeof EMPTY;
type Box = keyof Form | "file";

const idOf = (box: Box | "form") => `paper-${box}`;
/** The boxes of one line can't have two spaces in a row either. */
const line = (text: string) => text.trim().replace(/\s+/g, " ");

const ACTS: { value: Act; label: string; about: string }[] = [
  {
    value: "received",
    label: "They received it",
    about: "For something they get. It doesn't say that they agree.",
  },
  {
    value: "agreed",
    label: "They agree to it",
    about: "For rules and agreements.",
  },
];

/** Where the owner adds a PDF to sign. The server checks it and saves it as a
 * document that waits to be looked at and published. */
export function PaperAdd({ token, back, onAdded }: Props) {
  const limits = useQuery(api.paperUpload.limits, { token });
  return (
    <>
      <PageHeader
        title="Add a document"
        meta="Nobody gets it until you have looked at it and published it."
        back={back}
      />
      {limits ? (
        <AddForm {...{ token, back, onAdded, limits }} />
      ) : (
        <LoadingState rows={5} />
      )}
    </>
  );
}

function AddForm({ token, back, onAdded, limits }: Props & { limits: Limits }) {
  const [form, setForm] = useState(EMPTY);
  const [file, setFile] = useState<File>();
  const [refusals, setRefusals] = useState<Refusal[]>([]);
  const [stopped, setStopped] = useState(false);
  const [notStopped, setNotStopped] = useState(false);
  const gate = useDateGate();
  const check = useCheck(token);
  const { sending, markEdited, sendEdits } = useUnsavedChanges({
    same: !file && sameForm(form, EMPTY),
  });
  const limit = limits[form.act === "received" ? "received" : "agreed"];

  const missing: Record<Box, string | null> = {
    act: form.act ? null : "Choose what signing it means.",
    file: file ? null : "Choose a PDF.",
    title: line(form.title) ? null : "Enter a title.",
    editionLabel: line(form.editionLabel) ? null : "Enter an edition.",
    editionDate: dayProblem(form.editionDate, { required: true }),
    statement: form.statement.trim() ? null : "Enter the statement.",
  };
  const refusedAt = (at: Box | "form") =>
    refusals.find((refusal) => refusal.at === at)?.text;
  const errorOf = (box: Box) =>
    refusedAt(box) ?? (gate.attempt > 0 ? missing[box] : null) ?? undefined;

  const refused = useRef(false);
  // The boxes are open again by now, and one that is locked takes no focus.
  useEffect(() => {
    if (!refused.current || !refusals[0]) return;
    refused.current = false;
    const box = document.getElementById(idOf(refusals[0].at));
    box?.focus();
    (box?.closest(".tsws-field") ?? box)?.scrollIntoView({ block: "nearest" });
  }, [refusals]);

  const actions = useRef<HTMLDivElement>(null);
  // What appears above them pushes them down, and Cancel has to stay in reach.
  useEffect(() => {
    if (sending || notStopped)
      actions.current?.scrollIntoView({ block: "nearest" });
  }, [sending, notStopped]);

  const edited = (box: Box) => {
    markEdited();
    setStopped(false);
    setRefusals((now) => now.filter(({ at }) => at !== box));
  };
  const set = (box: keyof Form) => (value: string) => {
    setForm((now) => ({ ...now, [box]: value }));
    edited(box);
  };
  const textBox = (box: "title" | "editionLabel" | "statement") => ({
    id: idOf(box),
    required: true,
    keepHint: true,
    value: form[box],
    error: errorOf(box),
    onChange: set(box),
  });

  const send = (picked: File) =>
    check.run(() => readFile(picked, limit.bytes), {
      title: line(form.title),
      editionLabel: line(form.editionLabel),
      editionDate: form.editionDate,
      act: form.act,
      statement: form.statement.trim(),
      audience: "contractor",
    });

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending) return;
    const boxes = Object.keys(missing) as Box[];
    const isReady = gate.ready(
      boxes.map((box) => ({ id: idOf(box), problem: missing[box] })),
    );
    const picked = fileInBox() ?? file;
    if (!isReady || !picked) return;
    // A box that locks would drop the focus.
    event.currentTarget
      .querySelector<HTMLElement>("[type=submit]")
      ?.focus({ preventScroll: true });
    setRefusals([]);
    setStopped(false);
    setNotStopped(false);
    let found: Refusal[] = [];
    const sha256 = await sendEdits(() =>
      trackUpload(async () => {
        try {
          const answer = await send(picked);
          if (answer.result === "saved") return answer.sha256;
          found = refusalsOf(answer, limit);
        } catch (err) {
          found = [{ at: "form", text: failureText(err, NOT_KNOWN) }];
        }
        return false;
      }),
    );
    if (sha256) {
      onAdded(sha256);
      return;
    }
    refused.current = found.length > 0;
    setStopped(found.length === 0);
    setRefusals(found);
  };

  const cancel = async () => {
    setNotStopped(false);
    setNotStopped(!(await check.cancel()));
  };

  const formError = refusedAt("form");
  return (
    <form className="adm-paper adm-stack" noValidate onSubmit={submit}>
      <fieldset className="adm-plain-group adm-forms" disabled={sending}>
        <section className="admin-card adm-stack">
          <h2 className="admin-card__title">The file</h2>
          <ActChoice
            value={form.act}
            error={errorOf("act")}
            onChange={set("act")}
          />
          <PdfPicker
            error={errorOf("file")}
            hint={`Only add documents you or someone you trust made. Text only, no pictures for now. At most ${kilobytes(limit.bytes)} KB and ${limit.pages} pages.`}
            onPick={(picked) => {
              setFile(picked);
              edited("file");
            }}
          />
        </section>
        <section className="admin-card adm-stack">
          <h2 className="admin-card__title">What people see</h2>
          <Input label="Title" maxLength={TITLE_MAX} {...textBox("title")} />
          <div className="admin-grid-2">
            <Input
              label="Edition"
              hint="Such as 1.0"
              maxLength={EDITION_MAX}
              {...textBox("editionLabel")}
            />
            <DateField
              id={idOf("editionDate")}
              label="Date of this edition"
              required
              value={form.editionDate}
              onChange={set("editionDate")}
              problem={missing.editionDate}
              reveal={gate.attempt}
            />
          </div>
          <Field label="Who can get it">{FOR.contractor}</Field>
          <Input
            label="The exact statement they tick"
            hint="People tick this before they sign. Read it word for word."
            multiline
            maxLength={STATEMENT_MAX}
            {...textBox("statement")}
          />
        </section>
      </fieldset>
      {formError ? (
        <div
          id={idOf("form")}
          tabIndex={-1}
          className="admin-gate__error"
          role="alert"
        >
          {formError}
        </div>
      ) : null}
      {sending ? (
        <div className="up-busy">
          <label htmlFor="paper-checking">Checking the file…</label>
          <progress id="paper-checking" />
          <p className="admin-note">
            This can take a minute. Keep this page open.
          </p>
        </div>
      ) : null}
      <span className="admin-sr-only" role="status">
        {sending
          ? "Checking the file…"
          : stopped
            ? "Canceled. Nothing was saved."
            : ""}
      </span>
      {sending && notStopped ? (
        <div className="admin-gate__error" role="alert">
          Couldn't cancel. Try again.
        </div>
      ) : null}
      <div ref={actions} className="admin-actions">
        <Button
          variant="secondary"
          onClick={() => (sending ? cancel() : back.onOpen())}
        >
          Cancel
        </Button>
        <Button type="submit" ariaBusy={sending}>
          {sending ? "Checking…" : "Add and check"}
        </Button>
      </div>
    </form>
  );
}

/** What the file box holds now. Chrome doesn't tell when a file with the same name
 * is chosen again, and can't read the one from before any more. */
const fileInBox = () =>
  document.querySelector<HTMLInputElement>(`#${idOf("file")}`)?.files?.[0];

/** The file to send, or why it isn't sent. */
async function readFile(
  picked: File,
  most: number,
): Promise<{ file: ArrayBuffer } | Checked> {
  const file = await picked.arrayBuffer().catch(() => null);
  if (!file) return { result: "notRead" };
  if (file.byteLength <= most) return { file };
  return { result: "refused", problems: tooBig(new Uint8Array(file), most) };
}

/** One check of a file at a time, which Cancel and leaving the page stop. */
function useCheck(token: string) {
  const upload = useAction(api.paperUpload.upload);
  const stop = useMutation(api.paperUpload.cancel);
  const running = useRef<{
    end: (answer: Checked) => void;
    attempt: string;
    isSent: boolean;
  }>(null);

  const run = async (
    read: () => ReturnType<typeof readFile>,
    words: Parameters<typeof upload>[0]["words"],
  ): Promise<Checked> => {
    const attempt = crypto.randomUUID();
    const send = async (): Promise<Checked> => {
      const ready = await read();
      if (!("file" in ready)) return ready;
      // Stopped while the file was read.
      if (running.current?.attempt !== attempt) return { result: "canceled" };
      running.current.isSent = true;
      return upload({ token, attempt, file: ready.file, words });
    };
    try {
      // The check goes on for a while after a cancel, and nobody waits for that.
      return await new Promise<Checked>((resolve, reject) => {
        running.current = { attempt, end: resolve, isSent: false };
        send().then(resolve, reject);
      });
    } catch (err) {
      if (err instanceof ConvexError) throw err;
      // Such as a lost connection: it may be saved, or still be checked.
      const answer = await stop({ token, attempt });
      return answer.result === "saved" ? answer : { result: "notChecked" };
    } finally {
      running.current = null;
    }
  };

  /** Whether it worked. When it didn't, the check goes on. */
  const cancel = async () => {
    const now = running.current;
    if (!now) return true;
    if (now.isSent) {
      try {
        now.end(await stop({ token, attempt: now.attempt }));
      } catch {
        return false;
      }
      return true;
    }
    running.current = null;
    now.end({ result: "canceled" });
    return true;
  };

  useEffect(
    () => () => {
      const now = running.current;
      if (!now) return;
      running.current = null;
      now.end({ result: "canceled" });
      if (now.isSent) stop({ token, attempt: now.attempt }).catch(() => {});
    },
    [token, stop],
  );

  return { run, cancel };
}

/** A label with the mark of a box that has to be filled in. */
function Required({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <span className="tsws-field__req" aria-hidden="true">
        *
      </span>
    </>
  );
}

const describedBy = (id: string, error?: string) =>
  error ? `${id}-error ${id}-hint` : `${id}-hint`;

function Problem({ id, children }: { id: string; children?: string }) {
  return children ? (
    <div className="tsws-field__error" id={`${id}-error`} role="alert">
      {children}
    </div>
  ) : null;
}

function ActChoice({
  value,
  error,
  onChange,
}: {
  value: string;
  error?: string;
  onChange: (act: Act) => void;
}) {
  const id = idOf("act");
  return (
    <fieldset
      id={id}
      className="tsws-field adm-plain-group adm-choice"
      tabIndex={-1}
      aria-describedby={describedBy(id, error)}
    >
      <legend className="tsws-field__label">
        <Required>What does signing it mean?</Required>
      </legend>
      <div className="adm-choice__cards">
        {ACTS.map((act) => (
          <label
            key={act.value}
            className="adm-option adm-radio adm-choice__card"
          >
            <input
              type="radio"
              name={id}
              value={act.value}
              required
              checked={value === act.value}
              onChange={() => onChange(act.value)}
            />
            <span className="adm-option__label">
              {act.label}{" "}
              <span className="admin-note adm-choice__about">{act.about}</span>
            </span>
          </label>
        ))}
      </div>
      <Problem id={id}>{error}</Problem>
      <div className="tsws-field__hint" id={`${id}-hint`}>
        You can't change this after you publish.
      </div>
    </fieldset>
  );
}

function PdfPicker({
  hint,
  error,
  onPick,
}: {
  hint: string;
  error?: string;
  onPick: (file: File | undefined) => void;
}) {
  const id = idOf("file");
  return (
    <div className="tsws-field">
      <label className="tsws-field__label" htmlFor={id}>
        <Required>The PDF</Required>
      </label>
      <input
        className="adm-file"
        id={id}
        type="file"
        accept="application/pdf,.pdf"
        required
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error)}
        onChange={(event) => onPick(event.target.files?.[0])}
      />
      <Problem id={id}>{error}</Problem>
      <div className="tsws-field__hint" id={`${id}-hint`}>
        {hint}
      </div>
    </div>
  );
}

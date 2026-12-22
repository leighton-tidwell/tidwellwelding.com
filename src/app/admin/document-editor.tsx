"use client";

import { useQuery } from "convex/react";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Button, Icon, type IconName, Input, Select } from "@/components/ds";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import { parseMoneyToCents } from "@/lib/invoice-format";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { formatPhone } from "../../../convex/emailTemplates";
import { computeInvoiceTotals } from "../../../convex/invoiceMath";
import { INVOICE_NOTES } from "../../../convex/noteLines";
import {
  ClosedNotice,
  RecordForms,
  RecordHeader,
  useReopened,
} from "./archive";
import DateField, { useDateGate } from "./date-field";
import DownloadPdfButton from "./download-pdf-button";
import LineItemEditor, {
  type EditorLine,
  emptyLine,
  isBlankLine,
  lineProblem,
} from "./line-item-editor";
import { ScreenLink, type View } from "./links";
import NotesField from "./notes-field";
import { Dotted, Email, Money, TitleBlock } from "./shell";
import { useUnsavedChanges } from "./unsaved-changes";
import { useWork } from "./use-work";

type SavedLine = Doc<"invoices">["lineItems"][number];

/** What the form reads off a quote or an invoice. */
export type PricedDocument = {
  number: string;
  archivedAt?: number;
  lineItems: SavedLine[];
  customerPo?: string;
  notes?: string;
  taxRateBasisPoints: number;
  customerId: Id<"customers">;
  job: { _id: Id<"jobs">; number: string; title: string } | null;
  sendTo: Recipient;
  discountCents: number;
  /** An invoice's; a quote has none. */
  paymentsCents?: number;
};

type Recipient = {
  name: string;
  address?: string;
  contact?: string;
  email?: string;
  phone?: string;
};

/** The fields a save sends. `date` is there only when it was changed. */
export type DocumentPatch = {
  lineItems: SavedLine[];
  customerPo: string;
  notes?: string;
  date?: number;
};

type Cells = Parameters<typeof TitleBlock>[0]["cells"];

/**
 * The one form behind both the quote and the invoice screen: PO, one date,
 * lines, notes, totals, and who the paper goes to. The two screens differ in
 * their wording, their date and what can be made from them, which they pass in.
 */
export default function DocumentEditor({
  token,
  doc,
  noun,
  record,
  canArchive,
  back,
  cells,
  origin,
  date,
  status,
  totalLabel,
  save,
  generate,
  actions = [],
  aside,
  onOpenJob,
  onOpenCustomer,
  personNote,
}: {
  token: string;
  doc: PricedDocument;
  noun: "quote" | "invoice";
  record: ComponentProps<typeof RecordHeader>["record"];
  canArchive: boolean;
  back: { label: string; to: View; onOpen: () => void };
  /** The strip under the title. The PO and job cells are added here. */
  cells: Cells;
  /** Where it came from: a website request, a quote. */
  origin?: ReactNode;
  date: {
    id: string;
    label: string;
    hint: string;
    saved?: number;
    check: (day: string) => string | null;
  };
  status: {
    value: string;
    /** How it reads beside the title, such as "overdue" for a sent invoice. */
    mark: ReactNode;
    options: { value: string; label: string }[];
    /** What the saved status means for the rest of the screen. */
    hint?: string;
    set: (value: string) => Promise<unknown>;
  };
  totalLabel: string;
  save: (patch: DocumentPatch) => Promise<unknown>;
  generate: () => Promise<ArrayBuffer>;
  /** Next steps. Each saves the form first, so it copies what is on screen. */
  actions?: { label: string; icon: IconName; run: () => Promise<unknown> }[];
  aside?: ReactNode;
  /** How the person on "Who this goes to" was chosen. */
  personNote: string;
  onOpenJob?: (id: Id<"jobs">) => void;
  onOpenCustomer?: (id: Id<"customers">) => void;
}) {
  const laborRate = useQuery(api.settings.getLaborRateAdmin, { token });
  const dates = useDateGate();

  // Each box shows the saved value until somebody types, then holds its own.
  const [lines, setLines] = useState<EditorLine[] | null>(null);
  const [poEdit, setPoEdit] = useState<string | null>(null);
  const notesLabel = noun === "quote" ? "Notes" : "Notes / work performed";
  const [notesEdit, setNotesEdit] = useState<string | null>(null);
  const [dateEdit, setDateEdit] = useState<string | null>(null);
  const { saved, markEdited, startSave } = useUnsavedChanges();
  const { busy, error, run } = useWork();
  // Picked but not saved. Arrowing through the list must not mark it paid.
  const [picked, setPicked] = useState<string | null>(null);
  const pick = useUnsavedChanges();
  const [said, setSaid] = useState("");
  const archived = doc.archivedAt !== undefined;
  // The server refuses changes to it too. Its status can still be put back.
  const isVoid = status.value === "void";
  const [reopened, setReopened] = useReopened(isVoid);
  // Old news once it is archived, and "restored" is what comes after that.
  if (archived && reopened) setReopened(false);
  // An archived one can't be changed, so a pick can't be saved or taken back.
  if (archived && picked !== null) setPicked(null);
  const nextStatus = picked ?? status.value;
  const { startSave: startPick } = pick;
  // Nothing picked, so nothing to lose.
  useEffect(() => {
    if (picked === null) startPick()();
  }, [picked, startPick]);

  const job = doc.job;
  const customerPo = poEdit ?? doc.customerPo ?? "";
  const savedDay = date.saved === undefined ? "" : toDateInputValue(date.saved);
  const day = dateEdit ?? savedDay;
  // Checked only once it is changed. A date saved before the rules existed
  // must not block saving the rest of the form.
  const dateChanged = day !== savedDay;
  const problem = dateChanged ? date.check(day) : null;

  const editorLines: EditorLine[] = useMemo(
    () => lines ?? toEditorLines(doc.lineItems),
    [lines, doc.lineItems],
  );

  // From the lines on screen, by the server's own arithmetic, so the figures
  // follow the typing and match what a save will store.
  const paid = status.value === "paid";
  const totals = useMemo(
    () =>
      computeInvoiceTotals({
        lines: toSavedLines(editorLines),
        discountCents: doc.discountCents,
        taxRateBasisPoints: doc.taxRateBasisPoints,
        paymentsCents: doc.paymentsCents ?? 0,
        paid,
      }),
    [
      editorLines,
      doc.discountCents,
      doc.taxRateBasisPoints,
      doc.paymentsCents,
      paid,
    ],
  );

  // Nothing is due on a void one, as its PDF says.
  const balance =
    totals.balanceCents < 0 && !isVoid
      ? { label: "Credit", cents: -totals.balanceCents }
      : { label: totalLabel, cents: isVoid ? 0 : totals.balanceCents };

  const ready = () =>
    dates.ready([
      { id: date.id, problem },
      ...editorLines.flatMap((line) => lineProblem(line) ?? []),
    ]);

  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      markEdited();
    };

  const saveForm = useCallback(async () => {
    const finishSave = startSave();
    const picked = dateChanged ? fromDateInputValue(day) : null;
    await save({
      lineItems: toSavedLines(editorLines),
      customerPo: customerPo.trim(),
      // Untouched notes stay as stored, so a note saved before the box had a
      // limit cannot block saving the rest of the form.
      ...(notesEdit === null ? {} : { notes: notesEdit.trim() }),
      ...(picked === null ? {} : { date: picked }),
    });
    finishSave();
  }, [startSave, save, editorLines, customerPo, notesEdit, day, dateChanged]);

  const notSaved = `The ${noun} was not saved. Try again.`;

  return (
    <>
      <RecordHeader
        answers={status.value}
        token={token}
        record={record}
        noun={noun}
        archived={archived}
        canArchive={canArchive}
        status={status.mark}
        onDiscard={() => {
          setLines(null);
          setPoEdit(null);
          setNotesEdit(null);
          setDateEdit(null);
          setPicked(null);
          startSave()();
        }}
        back={back}
        title={doc.number}
        meta={doc.sendTo.name}
      />
      <ClosedNotice closed={isVoid && !archived}>
        {isVoid && !archived
          ? `This ${noun} is void. It is off the lists and totals. To change it, pick another status in the Status box, then press Update status.`
          : reopened && !archived
            ? `This ${noun} is no longer void.`
            : null}
      </ClosedNotice>

      <TitleBlock
        label={`${noun === "quote" ? "Quote" : "Invoice"} particulars`}
        cells={[
          ...cells,
          { label: "Job #", value: job?.number ?? "None", mono: true },
          { label: "Customer PO #", value: customerPo.trim() || "None" },
        ]}
      />

      <RecordForms closed={archived}>
        <div className="adm-split adm-split--editor">
          <div className="adm-split__main">
            <RecordForms closed={archived || isVoid}>
              {job ? (
                <p className="admin-note admin-origin">
                  For job{" "}
                  <ScreenLink
                    className="admin-linkish"
                    to={{ name: "job", id: job._id }}
                    onOpen={onOpenJob && (() => onOpenJob(job._id))}
                  >
                    {job.title}
                  </ScreenLink>
                </p>
              ) : null}
              {origin}

              <div className="admin-card">
                <h2 className="admin-card__title">
                  {noun === "quote" ? "Quote details" : "Invoice details"}
                </h2>
                <div className="admin-grid-2">
                  <Input
                    label="Customer PO #"
                    hint="The customer's purchase order number, if they gave one."
                    value={customerPo}
                    onChange={edit(setPoEdit)}
                  />
                  <DateField
                    id={date.id}
                    label={date.label}
                    hint={date.hint}
                    value={day}
                    onChange={edit(setDateEdit)}
                    problem={problem}
                    reveal={dates.attempt}
                  />
                </div>
              </div>

              <div className="admin-card">
                <h2 className="admin-card__title">Work and materials</h2>
                <LineItemEditor
                  lines={editorLines}
                  laborRate={laborRate ?? null}
                  onChange={(change) => {
                    setLines((now) =>
                      change(now ?? toEditorLines(doc.lineItems)),
                    );
                    markEdited();
                  }}
                  reveal={dates.attempt}
                />
              </div>

              <div className="admin-card">
                <h2 className="admin-card__title">{notesLabel}</h2>
                <NotesField
                  label={notesLabel}
                  box={INVOICE_NOTES}
                  value={notesEdit ?? doc.notes ?? ""}
                  onChange={edit(setNotesEdit)}
                />
                {noun === "quote" ? (
                  <p className="admin-note">
                    Prints on the quote only. An invoice made from it starts
                    with empty notes.
                  </p>
                ) : null}
              </div>
            </RecordForms>
          </div>

          <aside
            className="adm-split__side adm-stack"
            aria-label={`${noun === "quote" ? "Quote" : "Invoice"} summary`}
          >
            <div className="admin-summary">
              <Select
                label="Status"
                options={status.options}
                value={nextStatus}
                onChange={(value) => {
                  setSaid("");
                  // While another one is being saved, the old one is a pick too.
                  setPicked(value === status.value && !busy ? null : value);
                  pick.markEdited();
                }}
                hint={
                  nextStatus === status.value
                    ? status.hint
                    : "Not changed yet. Press Update status."
                }
              />
              {archived ? null : (
                <Button
                  variant="secondary"
                  size="sm"
                  ariaBusy={busy}
                  onClick={async () => {
                    if (nextStatus === status.value) {
                      setSaid("Pick a different status first.");
                      return;
                    }
                    const label = status.options.find(
                      (option) => option.value === nextStatus,
                    )?.label;
                    // Nothing can be changed after this, so what is typed goes first.
                    const saveFirst = nextStatus === "void" && !saved;
                    if (saveFirst && !ready()) return;
                    setSaid("");
                    const done = await run(async () => {
                      if (saveFirst) await saveForm();
                      await status.set(nextStatus);
                    }, "The status was not changed. Try again.");
                    if (!done) {
                      // The old one, picked meanwhile, is still what is stored.
                      setPicked((now) => (now === status.value ? null : now));
                      return;
                    }
                    // Another one may have been picked while this one was saved.
                    setPicked((now) => (now === nextStatus ? null : now));
                    setSaid(`Status is now ${label}.`);
                  }}
                >
                  Update status
                </Button>
              )}
              <p
                className={said ? "admin-note" : "admin-sr-only"}
                role="status"
              >
                {said}
              </p>
              <div className="admin-totals">
                <TotalRow label="Subtotal" cents={totals.subtotalCents} />
                <TotalRow
                  label={`Tax rate ${(doc.taxRateBasisPoints / 100).toFixed(2)}%`}
                  cents={totals.taxCents}
                />
                {totals.paymentsCents > 0 ? (
                  <TotalRow label="Payments" cents={-totals.paymentsCents} />
                ) : null}
                <TotalRow label={balance.label} cents={balance.cents} balance />
              </div>

              <div className="admin-actions admin-actions--stack">
                <DownloadPdfButton
                  before={ready}
                  generate={async () => {
                    // Save first so the PDF can never disagree with the screen.
                    if (!isVoid) await saveForm();
                    return await generate();
                  }}
                  filename={`${doc.number}.pdf`}
                />
                {isVoid || archived ? null : (
                  <Button
                    variant="secondary"
                    ariaBusy={busy}
                    onClick={() => {
                      if (ready()) void run(saveForm, notSaved);
                    }}
                  >
                    {saved ? "Saved" : "Save changes"}
                  </Button>
                )}
                {(archived ? [] : actions).map((action) => (
                  <Button
                    key={action.label}
                    variant="secondary"
                    ariaBusy={busy}
                    onClick={() => {
                      if (!ready()) return;
                      void run(async () => {
                        if (!saved) await saveForm();
                        await action.run();
                      }, `"${action.label}" did not finish. Try again.`);
                    }}
                  >
                    <Icon name={action.icon} /> {action.label}
                  </Button>
                ))}
                <span role="status" className="admin-sr-only">
                  {busy
                    ? "Working…"
                    : !saved
                      ? null
                      : picked === null
                        ? "All changes are saved"
                        : "Everything else is saved. The status is not updated yet."}
                </span>
                {error ? (
                  <p className="admin-gate__error" role="alert">
                    {error}
                  </p>
                ) : null}
              </div>
            </div>

            <SendTo
              noun={noun}
              sendTo={doc.sendTo}
              personNote={personNote}
              job={job?._id}
              onOpenJob={onOpenJob}
              customer={doc.customerId}
              onOpenCustomer={onOpenCustomer}
            />
            {aside}
          </aside>
        </div>
      </RecordForms>

      <div className="admin-sticky-total">
        <span className="admin-sticky-total__label">{balance.label}</span>
        <span className="admin-sticky-total__value">
          <Money cents={balance.cents} />
        </span>
      </div>
    </>
  );
}

function toEditorLines(lineItems: SavedLine[]): EditorLine[] {
  if (lineItems.length === 0) return [emptyLine("seed-0")];
  return lineItems.map((line, i) => ({
    key: `seed-${i}`,
    qty: String(line.qty),
    unit: line.unit,
    description: line.description,
    rate: (line.rateCents / 100).toFixed(2),
    taxable: line.taxable,
  }));
}

/** The lines worth saving. A number that cannot be used counts as 0; the form
 * refuses to save one (`lineProblem`), so that only shows in the totals. */
function toSavedLines(lines: EditorLine[]): SavedLine[] {
  return lines
    .filter((line) => !isBlankLine(line))
    .map((line) => ({
      qty: Math.max(Number(line.qty) || 0, 0),
      unit: line.unit,
      description: line.description.trim(),
      rateCents: parseMoneyToCents(line.rate) ?? 0,
      taxable: line.taxable,
    }));
}

function TotalRow({
  label,
  cents,
  balance = false,
}: {
  label: string;
  cents: number;
  balance?: boolean;
}) {
  return (
    <div
      className={
        balance ? "admin-total-row admin-total-row--balance" : "admin-total-row"
      }
    >
      <span className="admin-total-row__label">{label}</span>
      <span className="admin-total-row__value">
        <Money cents={cents} />
      </span>
    </div>
  );
}

/** The block the PDF prints, with where to change it. Nothing here is typed on
 * the quote or invoice itself, so this is what answers "why does it say that?" */
function SendTo({
  noun,
  sendTo,
  personNote,
  job,
  onOpenJob,
  customer,
  onOpenCustomer,
}: {
  noun: string;
  sendTo: Recipient;
  personNote: string;
  job?: Id<"jobs">;
  onOpenJob?: (id: Id<"jobs">) => void;
  customer: Id<"customers">;
  onOpenCustomer?: (id: Id<"customers">) => void;
}) {
  const reach = Boolean(sendTo.email || sendTo.phone);
  return (
    <section className="admin-card" aria-labelledby="send-to">
      <h2 className="admin-card__title" id="send-to">
        Who this goes to
      </h2>
      <p className="admin-sendto">
        <strong>{sendTo.name}</strong>
        {sendTo.contact ? <span>Attn: {sendTo.contact}</span> : null}
        {sendTo.address ? <span>{sendTo.address}</span> : null}
        {reach ? (
          <span>
            <Dotted
              parts={[
                sendTo.email ? (
                  <Email key="email" address={sendTo.email} />
                ) : null,
                sendTo.phone ? (
                  <span key="phone" className="adm-nowrap">
                    {formatPhone(sendTo.phone)}
                  </span>
                ) : null,
              ]}
            />
          </span>
        ) : null}
      </p>
      <p className="admin-note">
        {sendTo.address || reach
          ? `This prints on the ${noun}. The name and address come from the customer's page. ${personNote}`
          : `No address, email or phone yet, so the ${noun} prints without them. Add them on the customer's page.`}
      </p>
      {onOpenCustomer ? (
        <ScreenLink
          className="admin-linkish"
          to={{ name: "customer", id: customer }}
          onOpen={() => onOpenCustomer(customer)}
        >
          Change it on the customer&rsquo;s page
        </ScreenLink>
      ) : null}
      {job && onOpenJob ? (
        <ScreenLink
          className="admin-linkish"
          to={{ name: "job", id: job }}
          onOpen={() => onOpenJob(job)}
        >
          Change the person on the job
        </ScreenLink>
      ) : null}
    </section>
  );
}

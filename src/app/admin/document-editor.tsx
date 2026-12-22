"use client";

import { useQuery } from "convex/react";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { Button, Icon, type IconName, Input, Select } from "@/components/ds";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import { parseMoneyToCents } from "@/lib/invoice-format";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { formatPhone } from "../../../convex/emailTemplates";
import { computeInvoiceTotals } from "../../../convex/invoiceMath";
import { INVOICE_NOTES } from "../../../convex/noteLines";
import DateField, { useDateGate } from "./date-field";
import DownloadPdfButton from "./download-pdf-button";
import LineItemEditor, {
  type EditorLine,
  emptyLine,
  isBlankLine,
  lineProblem,
} from "./line-item-editor";
import NotesField from "./notes-field";
import { Dotted, Email, Money, PageHeader, TitleBlock } from "./shell";
import { useUnsavedChanges } from "./unsaved-changes";
import { useWork } from "./use-work";

type SavedLine = Doc<"invoices">["lineItems"][number];

/** What the form reads off a quote or an invoice. */
export type PricedDocument = {
  number: string;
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
  back: { label: string; onClick: () => void };
  /** The strip under the title. The PO and job cells are added here. */
  cells: { before: Cells; after: Cells };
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
    options: { value: string; label: string }[];
    set: (value: string) => Promise<unknown>;
  };
  totalLabel: string;
  save: (patch: DocumentPatch) => Promise<unknown>;
  generate: () => Promise<string>;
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
  const [notesEdit, setNotesEdit] = useState<string | null>(null);
  const [dateEdit, setDateEdit] = useState<string | null>(null);
  const { saved, markEdited, startSave } = useUnsavedChanges();
  const { busy, error, run } = useWork();
  // Picked but not saved. Arrowing through the list must not mark it paid.
  const [picked, setPicked] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const nextStatus = picked ?? status.value;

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
  const totals = useMemo(
    () =>
      computeInvoiceTotals({
        lines: toSavedLines(editorLines),
        discountCents: doc.discountCents,
        taxRateBasisPoints: doc.taxRateBasisPoints,
        paymentsCents: doc.paymentsCents ?? 0,
      }),
    [editorLines, doc.discountCents, doc.taxRateBasisPoints, doc.paymentsCents],
  );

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
      <PageHeader back={back} title={doc.number} meta={doc.sendTo.name} />

      <TitleBlock
        label={`${noun === "quote" ? "Quote" : "Invoice"} particulars`}
        cells={[
          ...cells.before,
          { label: "Job #", value: job?.number ?? "—", mono: true },
          { label: "Customer PO #", value: customerPo.trim() || "—" },
          ...cells.after,
        ]}
      />

      <div className="adm-split adm-split--editor">
        <div className="adm-split__main">
          {job ? (
            <p className="admin-note admin-origin">
              For job{" "}
              <LinkOrText onClick={onOpenJob && (() => onOpenJob(job._id))}>
                {job.title}
              </LinkOrText>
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
                setLines((now) => change(now ?? toEditorLines(doc.lineItems)));
                markEdited();
              }}
              reveal={dates.attempt}
            />
          </div>

          <div className="admin-card">
            <h2 className="admin-card__title">Notes</h2>
            <NotesField
              label={noun === "quote" ? "Notes" : "Notes / work performed"}
              box={INVOICE_NOTES}
              value={notesEdit ?? doc.notes ?? ""}
              onChange={edit(setNotesEdit)}
            />
            {noun === "quote" ? (
              <p className="admin-note">
                Prints on the quote only. An invoice made from it starts with
                empty notes.
              </p>
            ) : null}
          </div>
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
                setPicked(value === status.value ? null : value);
              }}
              hint={
                nextStatus === status.value
                  ? undefined
                  : "Not changed yet. Press Update status."
              }
            />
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
                setSaid("");
                const done = await run(
                  () => status.set(nextStatus),
                  "The status was not changed. Try again.",
                );
                if (!done) return;
                setPicked(null);
                setSaid(`Status is now ${label}.`);
              }}
            >
              Update status
            </Button>
            <p className={said ? "admin-note" : "admin-sr-only"} role="status">
              {said}
            </p>
            <div className="admin-totals">
              <TotalRow label="Subtotal" cents={totals.subtotalCents} />
              <TotalRow
                label={`Tax rate ${(doc.taxRateBasisPoints / 100).toFixed(2)}%`}
                cents={totals.taxCents}
              />
              <TotalRow
                label={totalLabel}
                cents={totals.balanceCents}
                balance
              />
            </div>

            <div className="admin-actions admin-actions--stack">
              <DownloadPdfButton
                before={ready}
                generate={async () => {
                  // Save first so the PDF can never disagree with the screen.
                  await saveForm();
                  return await generate();
                }}
                filename={`${doc.number}.pdf`}
              />
              <Button
                variant="secondary"
                onClick={() => {
                  if (ready()) void run(saveForm, notSaved);
                }}
              >
                {saved ? "Saved" : "Save changes"}
              </Button>
              {actions.map((action) => (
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
                {saved && !busy ? "All changes are saved" : null}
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
            onFixPerson={
              job && onOpenJob ? () => onOpenJob(job._id) : undefined
            }
            onFix={onOpenCustomer && (() => onOpenCustomer(doc.customerId))}
          />
          {aside}
        </aside>
      </div>

      <div className="admin-sticky-total">
        <span className="admin-sticky-total__label">{totalLabel}</span>
        <span className="admin-sticky-total__value">
          <Money cents={totals.balanceCents} />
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

function LinkOrText({
  onClick,
  children,
}: {
  onClick?: () => void;
  children: ReactNode;
}) {
  return onClick ? (
    <button type="button" className="admin-linkish" onClick={onClick}>
      {children}
    </button>
  ) : (
    children
  );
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
  onFix,
  onFixPerson,
}: {
  noun: string;
  sendTo: Recipient;
  personNote: string;
  onFixPerson?: () => void;
  onFix?: () => void;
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
                sendTo.phone ? formatPhone(sendTo.phone) : null,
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
      {onFix ? (
        <button type="button" className="admin-linkish" onClick={onFix}>
          Change it on the customer&rsquo;s page
        </button>
      ) : null}
      {onFixPerson ? (
        <button type="button" className="admin-linkish" onClick={onFixPerson}>
          Change the person on the job
        </button>
      ) : null}
    </section>
  );
}

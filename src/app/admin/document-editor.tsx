"use client";

import { useQuery } from "convex/react";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { Button, Icon, type IconName, Input, Select } from "@/components/ds";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import { parseMoneyToCents } from "@/lib/invoice-format";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { INVOICE_NOTES } from "../../../convex/noteLines";
import DateField, { useDateGate } from "./date-field";
import DownloadPdfButton from "./download-pdf-button";
import { failureText } from "./failure-text";
import LineItemEditor, { type EditorLine, emptyLine } from "./line-item-editor";
import NotesField from "./notes-field";
import { Money, PageHeader, TitleBlock } from "./shell";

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
  totals: { subtotalCents: number; taxCents: number; balanceCents: number };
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
  const [saved, setSaved] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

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

  const ready = () => dates.ready([{ id: date.id, problem }]);

  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setSaved(false);
    };

  const saveForm = useCallback(async () => {
    const picked = dateChanged ? fromDateInputValue(day) : null;
    await save({
      lineItems: toSavedLines(editorLines),
      customerPo: customerPo.trim(),
      // Untouched notes stay as stored, so a note saved before the box had a
      // limit cannot block saving the rest of the form.
      ...(notesEdit === null ? {} : { notes: notesEdit.trim() }),
      ...(picked === null ? {} : { date: picked }),
    });
    setSaved(true);
  }, [save, editorLines, customerPo, notesEdit, day, dateChanged]);

  /** Runs one button's work, with its failure shown beside the buttons. */
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(failureText(err, `The ${noun} was not saved. Try again.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader back={back} title={doc.number} meta={doc.sendTo.name} />

      <TitleBlock
        label={`${noun === "quote" ? "Quote" : "Invoice"} particulars`}
        cells={[
          ...cells.before,
          { label: "Job #", value: job?.number ?? "—", mono: true },
          { label: "Customer PO #", value: doc.customerPo || "—" },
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
              onChange={edit(setLines)}
            />
          </div>

          <div className="admin-card">
            <h2 className="admin-card__title">Notes</h2>
            <NotesField
              label="Notes / work performed"
              box={INVOICE_NOTES}
              value={notesEdit ?? doc.notes ?? ""}
              onChange={edit(setNotesEdit)}
            />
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
              value={status.value}
              onChange={(value) => void run(() => status.set(value))}
            />
            <div className="admin-totals">
              <TotalRow label="Subtotal" cents={doc.totals.subtotalCents} />
              <TotalRow
                label={`Tax rate ${(doc.taxRateBasisPoints / 100).toFixed(2)}%`}
                cents={doc.totals.taxCents}
              />
              <TotalRow
                label={totalLabel}
                cents={doc.totals.balanceCents}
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
                  if (ready()) void run(saveForm);
                }}
                disabled={saved || busy}
              >
                {saved ? "Saved" : "Save changes"}
              </Button>
              {actions.map((action) => (
                <Button
                  key={action.label}
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    if (!ready()) return;
                    void run(async () => {
                      if (!saved) await saveForm();
                      await action.run();
                    });
                  }}
                >
                  <Icon name={action.icon} /> {action.label}
                </Button>
              ))}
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
            onFix={onOpenCustomer && (() => onOpenCustomer(doc.customerId))}
          />
          {aside}
        </aside>
      </div>

      <div className="admin-sticky-total">
        <span className="admin-sticky-total__label">{totalLabel}</span>
        <span className="admin-sticky-total__value">
          <Money cents={doc.totals.balanceCents} />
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

/** The lines worth saving: a row with neither words nor a rate is a blank. */
function toSavedLines(lines: EditorLine[]): SavedLine[] {
  return lines
    .filter((line) => line.description.trim() !== "" || line.rate.trim() !== "")
    .map((line) => ({
      qty: Number(line.qty) || 0,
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
  onFix,
}: {
  noun: string;
  sendTo: Recipient;
  onFix?: () => void;
}) {
  const reach = [sendTo.email, sendTo.phone].filter(Boolean).join(" · ");
  return (
    <section className="admin-card" aria-labelledby="send-to">
      <h2 className="admin-card__title" id="send-to">
        Who this goes to
      </h2>
      <p className="admin-sendto">
        <strong>{sendTo.name}</strong>
        {sendTo.contact ? <span>Attn: {sendTo.contact}</span> : null}
        {sendTo.address ? <span>{sendTo.address}</span> : null}
        {reach ? <span>{reach}</span> : null}
      </p>
      <p className="admin-note">
        {sendTo.address || reach
          ? `This prints on the ${noun}. It comes from the customer's page.`
          : `No address, email or phone yet, so the ${noun} prints without them. Add them on the customer's page.`}
      </p>
      {onFix ? (
        <button type="button" className="admin-linkish" onClick={onFix}>
          Change it on the customer&rsquo;s page
        </button>
      ) : null}
    </section>
  );
}

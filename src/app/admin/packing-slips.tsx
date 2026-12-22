"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useCallback, useMemo, useRef, useState } from "react";
import { Button, Icon, Input, Select } from "@/components/ds";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { dayProblem } from "../../../convex/lib/dates";
import { PACKING_SLIP_NOTES } from "../../../convex/noteLines";
import { RecordForms, RecordHeader } from "./archive";
import DateField, { useDateGate } from "./date-field";
import DownloadPdfButton from "./download-pdf-button";
import { newLineKey } from "./line-item-editor";
import { ScreenLink } from "./links";
import NotesField from "./notes-field";
import {
  countOf,
  EmptyState,
  FilterChips,
  LoadingState,
  NothingShown,
  PageHeader,
  TitleBlock,
} from "./shell";
import { useUnsavedChanges } from "./unsaved-changes";
import { useWork } from "./use-work";

type SlipLine = {
  key: string;
  partNumber: string;
  description: string;
  qty: string;
  unit: string;
};

const qtyId = (line: SlipLine) => `slip-qty-${line.key}`;

/** A row with neither a part number nor words is a blank, and is not saved. */
const isBlankLine = (line: SlipLine) =>
  line.partNumber.trim() === "" && line.description.trim() === "";

function qtyProblem(line: SlipLine): string | null {
  const qty = Number(line.qty);
  return isBlankLine(line) || (Number.isFinite(qty) && qty >= 0)
    ? null
    : "Enter a quantity of zero or more.";
}

const emptySlipLine = (key: string): SlipLine => ({
  key,
  partNumber: "",
  description: "",
  qty: "",
  unit: "ea",
});

type Form = {
  shipToName: string;
  shipToAddress: string;
  shipDate: string;
  customerPo: string;
  jobProject: string;
  shippedVia: string;
  tracking: string;
  packages: string;
  notes: string;
  lines: SlipLine[];
};

function formFrom(slip: Doc<"packingSlips">): Form {
  return {
    shipToName: slip.shipToName,
    shipToAddress: slip.shipToAddress ?? "",
    shipDate: toDateInputValue(slip.shippedAt),
    customerPo: slip.customerPo ?? "",
    jobProject: slip.jobProject ?? "",
    shippedVia: slip.shippedVia ?? "",
    tracking: slip.tracking ?? "",
    packages: slip.packages ?? "",
    notes: slip.notes ?? "",
    lines:
      slip.lineItems.length > 0
        ? slip.lineItems.map((line, i) => ({
            key: `seed-${i}`,
            partNumber: line.partNumber,
            description: line.description,
            qty: String(line.qty),
            unit: line.unit,
          }))
        : [emptySlipLine("seed-0")],
  };
}

export function PackingSlipList({
  token,
  show,
  onShow,
  onOpen,
}: {
  token: string;
  /** The filter picked, "" for none. */
  show: string;
  onShow: (show: string) => void;
  onOpen: (id: Id<"packingSlips">) => void;
}) {
  const slips = useQuery(api.packingSlips.list, { token });
  const customers = useQuery(api.customers.list, { token });
  const create = useMutation(api.packingSlips.create);
  const { busy, error, run } = useWork();
  const [customerId, setCustomerId] = useState("");
  const gate = useDateGate();
  const problem = customerId === "" ? "Pick a customer." : null;
  const options = useMemo(
    () =>
      (customers ?? [])
        .filter((c) => c.status === "active")
        .map((c) => ({ value: c._id, label: c.name })),
    [customers],
  );
  const live = (slips ?? []).filter((slip) => !slip.archived);
  const archived = (slips ?? []).filter((slip) => slip.archived);
  const shown = show === "archived" ? archived : live;

  return (
    <>
      <PageHeader
        title="Packing slips"
        meta={
          slips === undefined || slips.length === 0
            ? "What went out the door, and to whom."
            : countOf(live.length, "slip")
        }
      />

      <div className="adm-split adm-split--list">
        <div className="adm-split__main">
          {slips === undefined ? (
            <LoadingState />
          ) : slips.length === 0 ? (
            <EmptyState title="No packing slips yet">
              Make this from the invoice when something ships, or start a blank
              one here.
            </EmptyState>
          ) : (
            <>
              {archived.length > 0 || show !== "" ? (
                <FilterChips
                  label="Filter packing slips"
                  value={show}
                  onChange={onShow}
                  options={[
                    { value: "", label: "All", count: live.length },
                    {
                      value: "archived",
                      label: "Archived",
                      count: archived.length,
                    },
                  ]}
                />
              ) : null}
              {shown.length === 0 ? (
                <NothingShown
                  what="packing slips"
                  show={show}
                  onShow={onShow}
                />
              ) : null}
              <div className="admin-list admin-list--slips">
                {shown.map((slip) => (
                  <ScreenLink
                    key={slip._id}
                    to={{ name: "slip", id: slip._id }}
                    className="admin-row"
                    onOpen={() => onOpen(slip._id)}
                  >
                    <span className="admin-row__id">{slip.number}</span>
                    <span className="admin-row__main">
                      <span className="admin-row__title">
                        {slip.customerName}
                      </span>
                      <span className="admin-row__meta">
                        To {slip.shipToName} · {slip.lineItems.length} line
                        {slip.lineItems.length === 1 ? "" : "s"}
                      </span>
                    </span>
                    <Icon name="chevron-right" className="admin-row__chev" />
                  </ScreenLink>
                ))}
              </div>
            </>
          )}
        </div>

        <section
          className="admin-card adm-split__side"
          aria-labelledby="new-slip"
        >
          <h2 className="admin-card__title" id="new-slip">
            Start a new packing slip
          </h2>
          {options.length === 0 ? (
            <p className="admin-note">Add a customer first.</p>
          ) : (
            <div className="admin-start">
              <Select
                id="new-slip-customer"
                required
                error={gate.attempt > 0 ? (problem ?? undefined) : undefined}
                label="Customer"
                options={options}
                placeholder="Pick a customer"
                value={customerId}
                onChange={setCustomerId}
              />
              <Button
                ariaBusy={busy}
                onClick={() => {
                  if (!gate.ready([{ id: "new-slip-customer", problem }])) {
                    return;
                  }
                  void run(
                    async () =>
                      onOpen(
                        await create({
                          token,
                          for: { customerId: customerId as Id<"customers"> },
                        }),
                      ),
                    "The packing slip was not created. Try again.",
                  );
                }}
              >
                <Icon name="plus" /> Create packing slip
              </Button>
              {error ? (
                <p className="admin-gate__error" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

export function PackingSlipEditor({
  token,
  id,
  canArchive,
  onBack,
  onOpenInvoice,
  canMakeInvoice,
}: {
  token: string;
  id: Id<"packingSlips">;
  canArchive: boolean;
  onBack: () => void;
  /** Left out for someone who may not read invoices. */
  onOpenInvoice?: (id: Id<"invoices">) => void;
  canMakeInvoice: boolean;
}) {
  const slip = useQuery(api.packingSlips.get, { token, id });
  const update = useMutation(api.packingSlips.update);
  const generatePdf = useAction(api.packingSlipPdfAction.generate);
  const makeInvoice = useMutation(api.invoices.createFromPackingSlip);

  // Seeded from the server once, then local until saved, like the invoice.
  const [edit, setEdit] = useState<Form | null>(null);
  const { saved, markEdited, startSave } = useUnsavedChanges();
  const { busy, error, run } = useWork();
  const dates = useDateGate();
  const form = edit ?? (slip ? formFrom(slip) : null);

  // The ship date is checked once it is changed. One saved before the rules
  // existed is left alone and not sent, so it cannot block the rest.
  const shipDateChanged =
    !!form && !!slip && form.shipDate !== toDateInputValue(slip.shippedAt);
  const shipDateProblem =
    form && shipDateChanged
      ? dayProblem(form.shipDate, { required: true })
      : null;
  /** False, with the reason shown on the box, while something is wrong. */
  const ready = () =>
    dates.ready([
      { id: "slip-ship-date", problem: shipDateProblem },
      ...(form?.lines ?? []).map((line) => ({
        id: qtyId(line),
        problem: qtyProblem(line),
      })),
    ]);

  // Works on what the change before it left, not on what was last drawn, so
  // two quick presses both count.
  const change = (next: (form: Form) => Partial<Form>) => {
    if (!slip) return;
    setEdit((now) => {
      const form = now ?? formFrom(slip);
      return { ...form, ...next(form) };
    });
    markEdited();
  };
  const set = (patch: Partial<Form>) => change(() => patch);
  const setLine = (key: string, patch: Partial<SlipLine>) =>
    change(({ lines }) => ({
      lines: lines.map((line) =>
        line.key === key ? { ...line, ...patch } : line,
      ),
    }));
  const addButton = useRef<HTMLSpanElement>(null);
  const [lineSaid, setLineSaid] = useState("");
  const removeLine = (key: string, number: number) => {
    setLineSaid(`Line ${number} removed.`);
    change(({ lines }) => ({
      lines:
        lines.length > 1 ? lines.filter((line) => line.key !== key) : lines,
    }));
    // The button that was pressed goes with its line.
    addButton.current?.querySelector("button")?.focus();
  };

  const save = useCallback(async () => {
    if (!form) return;
    const finishSave = startSave();
    const shippedAt = fromDateInputValue(form.shipDate);
    await update({
      token,
      id,
      shipToName: form.shipToName.trim(),
      shipToAddress: form.shipToAddress.trim(),
      ...(shipDateChanged && shippedAt !== null ? { shippedAt } : {}),
      customerPo: form.customerPo.trim(),
      jobProject: form.jobProject.trim(),
      shippedVia: form.shippedVia.trim(),
      tracking: form.tracking.trim(),
      packages: form.packages.trim(),
      // Untouched notes stay as stored, so a note saved before the box had a
      // limit cannot block saving the rest of the slip.
      ...(form.notes === (slip?.notes ?? "")
        ? {}
        : { notes: form.notes.trim() }),
      lineItems: form.lines
        .filter((line) => !isBlankLine(line))
        .map((line) => ({
          partNumber: line.partNumber.trim(),
          description: line.description.trim(),
          qty: Number(line.qty) || 0,
          unit: line.unit.trim(),
        })),
    });
    finishSave();
  }, [startSave, form, slip, update, token, id, shipDateChanged]);

  const download = useCallback(async () => {
    await save();
    return await generatePdf({ token, id });
  }, [save, generatePdf, token, id]);

  if (slip === undefined || (slip && !form)) return <LoadingState rows={5} />;
  if (slip === null || !form)
    return (
      <EmptyState title="That packing slip is gone">
        <ScreenLink
          className="admin-linkish"
          to={{ name: "slips" }}
          onOpen={onBack}
        >
          Back to packing slips
        </ScreenLink>
      </EmptyState>
    );

  const fromInvoice = slip.invoice;
  const archived = slip.archivedAt !== undefined;
  const notSaved = "The packing slip was not saved. Try again.";
  const field = (
    label: string,
    key: keyof Omit<Form, "lines">,
    hint?: string,
  ) => (
    <Input
      label={label}
      hint={hint}
      value={form[key]}
      onChange={(value) => set({ [key]: value })}
    />
  );

  return (
    <>
      <RecordHeader
        token={token}
        record={{ kind: "slip", id }}
        noun="packing slip"
        archived={archived}
        canArchive={canArchive}
        back={{
          label: "All packing slips",
          to: { name: "slips" },
          onOpen: onBack,
        }}
        title={slip.number}
        meta={slip.customerName}
      />

      <TitleBlock
        label="Packing slip particulars"
        cells={[
          { label: "Customer", value: slip.customerName, wide: true },
          { label: "Customer PO #", value: form.customerPo.trim() || "None" },
          {
            label: "Lines",
            value: countOf(
              form.lines.filter((line) => !isBlankLine(line)).length,
              "line",
            ),
          },
          { label: "Packages", value: form.packages.trim() || "None" },
        ]}
      />

      {fromInvoice === null ? null : (
        <p className="admin-note admin-origin">
          For invoice{" "}
          <ScreenLink
            className="admin-linkish"
            to={{ name: "invoice", id: fromInvoice._id }}
            onOpen={onOpenInvoice && (() => onOpenInvoice(fromInvoice._id))}
          >
            {fromInvoice.number}
          </ScreenLink>
        </p>
      )}

      <RecordForms archived={archived}>
        <div className="adm-split adm-split--editor">
          <div className="adm-split__main">
            <div className="admin-card">
              <h2 className="admin-card__title">Ship to</h2>
              <div className="admin-grid-2">
                {field("Ship to", "shipToName")}
                {field(
                  "Delivery address",
                  "shipToAddress",
                  "Where it is going. Check this before you print.",
                )}
              </div>
            </div>

            <div className="admin-card">
              <h2 className="admin-card__title">Shipment</h2>
              <div className="admin-grid-2">
                <DateField
                  id="slip-ship-date"
                  label="Ship date"
                  value={form.shipDate}
                  onChange={(value) => set({ shipDate: value })}
                  problem={shipDateProblem}
                  reveal={dates.attempt}
                />
                {field("Customer PO #", "customerPo")}
                {field("Job", "jobProject")}
                {field("Shipped via", "shippedVia")}
                {field("Tracking or freight bill #", "tracking")}
                {field("Total packages", "packages")}
              </div>
            </div>

            <div className="admin-card">
              <h2 className="admin-card__title">What shipped</h2>
              <div className="admin-lines">
                {form.lines.map((line, index) => (
                  // biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks to the grid.
                  <div
                    key={line.key}
                    role="group"
                    aria-label={`Line item ${index + 1}`}
                    className="admin-line"
                  >
                    <div className="admin-line-grid admin-line-grid--slip">
                      <Input
                        label="Part / stock #"
                        className="admin-slip-part"
                        value={line.partNumber}
                        onChange={(value) =>
                          setLine(line.key, { partNumber: value })
                        }
                      />
                      <Input
                        label="Description"
                        className="admin-slip-desc"
                        value={line.description}
                        onChange={(value) =>
                          setLine(line.key, { description: value })
                        }
                      />
                      <Input
                        label="Qty"
                        id={qtyId(line)}
                        error={
                          dates.attempt > 0
                            ? (qtyProblem(line) ?? undefined)
                            : undefined
                        }
                        className="admin-slip-qty"
                        value={line.qty}
                        inputMode="decimal"
                        onChange={(value) => setLine(line.key, { qty: value })}
                      />
                      <Input
                        label="Unit"
                        className="admin-slip-uom"
                        value={line.unit}
                        onChange={(value) => setLine(line.key, { unit: value })}
                      />
                    </div>
                    <div className="admin-line-foot">
                      {form.lines.length > 1 ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => removeLine(line.key, index + 1)}
                          ariaLabel={`Remove line ${index + 1}`}
                        >
                          <Icon name="x" /> Remove
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
                <span ref={addButton}>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setLineSaid("");
                      change(({ lines }) => ({
                        lines: [...lines, emptySlipLine(newLineKey())],
                      }));
                    }}
                  >
                    <Icon name="plus" /> Add line
                  </Button>
                </span>
                <p className="admin-sr-only" role="status">
                  {lineSaid}
                </p>
              </div>
            </div>

            <div className="admin-card">
              <h2 className="admin-card__title">Notes / instructions</h2>
              <NotesField
                label="Notes / instructions"
                box={PACKING_SLIP_NOTES}
                value={form.notes}
                onChange={(value) => set({ notes: value })}
              />
            </div>
          </div>

          <aside
            className="adm-split__side admin-summary"
            aria-label="Packing slip actions"
          >
            <h2 className="admin-card__title">Paperwork</h2>
            <div className="admin-actions admin-actions--stack">
              <DownloadPdfButton
                before={ready}
                generate={download}
                filename={`${slip.number}.pdf`}
              />
              <Button
                variant="secondary"
                ariaBusy={busy}
                onClick={() => {
                  if (ready()) void run(save, notSaved);
                }}
              >
                {saved ? "Saved" : "Save changes"}
              </Button>
              {fromInvoice === null && canMakeInvoice ? (
                <Button
                  variant="secondary"
                  ariaBusy={busy}
                  onClick={() => {
                    if (!ready()) return;
                    void run(async () => {
                      await save();
                      const made = await makeInvoice({
                        token,
                        packingSlipId: id,
                      });
                      onOpenInvoice?.(made);
                    }, "The invoice was not made. Try again.");
                  }}
                >
                  <Icon name="file-text" /> Make invoice
                </Button>
              ) : null}
              <span role="status" className="admin-sr-only">
                {busy ? "Working…" : saved ? "All changes are saved" : null}
              </span>
              {error ? (
                <p className="admin-gate__error" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
          </aside>
        </div>
      </RecordForms>
    </>
  );
}

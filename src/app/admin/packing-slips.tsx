"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useMemo, useState } from "react";
import { Button, Icon, Input, Select } from "@/components/ds";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import type { Root } from "../../../convex/lib/archiveAll";
import { dayOf, dayProblem } from "../../../convex/lib/dates";
import { withIds } from "../../../convex/lib/mergeLines";
import { quantityOf, quantityProblem } from "../../../convex/lib/quantity";
import { PACKING_SLIP_NOTES } from "../../../convex/noteLines";
import {
  ClosedNotice,
  HIDDEN_EDITS,
  RecordForms,
  RecordHeader,
  useReopened,
} from "./archive";
import { SaveNews, useLineNews } from "./clashes";
import DateField, { useDateGate } from "./date-field";
import DownloadPdfButton from "./download-pdf-button";
import {
  changeLines,
  type EditedLines,
  linesAfterSave,
  shownLines,
  useFreshLines,
} from "./edited-lines";
import {
  ArchivedOn,
  FilteredList,
  type FilterProps,
  RowMarks,
} from "./filter-bar";
import { ScreenLink } from "./links";
import { type Facts, textOf } from "./list-filters";
import NotesField from "./notes-field";
import { RecordHistory } from "./record-history";
import { newLineId, useRemovedLines } from "./removed-lines";
import {
  type Back,
  countOf,
  Dotted,
  EmptyState,
  LoadingState,
  RecordGone,
  TitleBlock,
} from "./shell";
import {
  changedSince,
  sameForm,
  trackAction,
  trackSave,
  useUnsavedChanges,
} from "./unsaved-changes";
import { useClashes, useStaleEdits, wereIn, without } from "./use-boxes";
import { buttonState, useClearedOnceSaved, useWork } from "./use-work";

type SlipLine = {
  id: string;
  partNumber: string;
  description: string;
  qty: string;
  unit: string;
};

const qtyId = (line: SlipLine) => `slip-qty-${line.id}`;
const wordsId = (line: SlipLine) => `slip-words-${line.id}`;

const hasWords = (line: SlipLine) =>
  line.partNumber.trim() !== "" || line.description.trim() !== "";

const emptySlipLine = (id: string): SlipLine => ({
  id,
  partNumber: "",
  description: "",
  qty: "",
  unit: "ea",
});

/** A row nobody has filled in is a blank, and is not saved. One with only a
 * quantity or a unit is not blank: Save asks what it is for. */
const isBlankLine = (line: SlipLine) =>
  !hasWords(line) &&
  line.qty.trim() === "" &&
  ["", emptySlipLine("").unit].includes(line.unit.trim());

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
type Boxes = Omit<Form, "lines">;

const BOX_NAMES: Record<string, string> = {
  shipToName: "Company or person",
  shipToAddress: "Delivery address",
  shipDate: "Ship date",
  customerPo: "Customer PO #",
  jobProject: "Job",
  shippedVia: "Shipped via",
  tracking: "Tracking or freight bill #",
  packages: "Total packages",
  notes: "Notes",
} satisfies Record<keyof Boxes, string>;

const NO_LINES: SlipLine[] = [];

/** What was typed and is not saved yet, without the boxes left alone. */
type Edits = Partial<Boxes> & { lines?: EditedLines<SlipLine> };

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
    lines: withIds(slip.lineItems).map((line) => ({
      id: line.id,
      partNumber: line.partNumber,
      description: line.description,
      qty: String(line.qty),
      unit: line.unit,
    })),
  };
}

/** Whether a line is `stored` without words, as a slip made from an invoice can
 * have. That one stays as it is until somebody removes it. */
const isStoredBare = (line: SlipLine, stored: SlipLine[]) =>
  stored.some((one) => one.id === line.id && !hasWords(one));

/** Whether a line is saved. A blank one is not. */
const isSaved = (stored: SlipLine[]) => (line: SlipLine) =>
  !isBlankLine(line) || isStoredBare(line, stored);

/** Why this line cannot be saved, and the id of the box to fix, or null. */
function lineProblem(
  line: SlipLine,
  stored: SlipLine[],
): { id: string; problem: string } | null {
  if (!isSaved(stored)(line)) return null;
  const problem = quantityProblem(line.qty);
  if (problem) return { id: qtyId(line), problem };
  return hasWords(line) || isStoredBare(line, stored)
    ? null
    : {
        id: wordsId(line),
        problem: "Say what this line is for, or remove the line.",
      };
}

/** The lines as they are saved. */
const savedLines = (lines: SlipLine[], stored: SlipLine[]) =>
  lines.filter(isSaved(stored)).map((line) => ({
    id: line.id,
    partNumber: line.partNumber.trim(),
    description: line.description.trim(),
    qty: quantityOf(line.qty),
    unit: line.unit.trim(),
  }));

const sameLines = (a: SlipLine[], stored: SlipLine[]) =>
  a === stored ||
  // A number that can't be used counts as 0, so it could pass for a saved 0.
  (a.every((line) => !lineProblem(line, stored)) &&
    JSON.stringify(savedLines(a, stored)) ===
      JSON.stringify(savedLines(stored, stored)));

/** The form with what was typed in it. */
function withEdits(
  stored: Form,
  { lines, ...boxes }: Edits,
  blank: SlipLine,
): Form {
  return {
    ...stored,
    ...boxes,
    lines: shownLines(lines, stored.lines, blank),
  };
}

/** Whether what was typed comes down to what is saved. */
function matches(form: Form, stored: Form) {
  const { lines, ...boxes } = form;
  const { lines: storedLines, ...rest } = stored;
  return sameForm(boxes, rest) && sameLines(lines, storedLines);
}

type SlipRow = FunctionReturnType<typeof api.packingSlips.list>[number];

const slipFacts = (slip: SlipRow): Omit<Facts, "row"> => ({
  text: textOf([
    slip.number,
    slip.customerName,
    slip.shipToName,
    slip.jobProject,
    slip.customerPo,
    slip.tracking,
    slip.shippedVia,
  ]),
  customer: slip.customerId,
  name: slip.customerName,
  day: dayOf(slip.shippedAt),
  archived: slip.archived,
});

/** Starts a blank packing slip for a customer. Its own component, so the
 * customers are only asked for when it shows: the server refuses them, and the
 * screen with them, to someone without `businesses.read`. */
function NewSlip({
  token,
  onOpen,
}: {
  token: string;
  onOpen: (id: Id<"packingSlips">) => void;
}) {
  const customers = useQuery(api.customers.list, { token });
  const create = useMutation(api.packingSlips.create);
  const { busy, error, run } = useWork();
  const [customerId, setCustomerId] = useState("");
  const gate = useDateGate();
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: customerId === "",
  });
  const problem = customerId === "" ? "Pick a customer." : null;
  const options = useMemo(
    () =>
      (customers ?? [])
        .filter((c) => c.status === "active")
        .map((c) => ({ value: c._id, label: c.name })),
    [customers],
  );

  return (
    <section className="admin-card adm-split__side" aria-labelledby="new-slip">
      <h2 className="admin-card__title" id="new-slip">
        Start a new packing slip
      </h2>
      {customers === undefined ? null : options.length === 0 ? (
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
            onChange={(next) => {
              setCustomerId(next);
              markEdited();
            }}
          />
          <Button
            ariaBusy={busy}
            onClick={() => {
              if (!gate.ready([{ id: "new-slip-customer", problem }])) {
                return;
              }
              void run(async () => {
                const id = await sendEdits(() =>
                  create({
                    token,
                    for: { customerId: customerId as Id<"customers"> },
                  }),
                );
                onOpen(id);
              }, "The packing slip was not created. Try again.");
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
  );
}

export function PackingSlipList({
  token,
  onOpen,
  readsCustomers,
  ...filtering
}: FilterProps & {
  token: string;
  onOpen: (id: Id<"packingSlips">) => void;
  /** Holds `businesses.read`, which picking a customer to ship to needs. */
  readsCustomers: boolean;
}) {
  const slips = useQuery(api.packingSlips.list, { token });

  return (
    <FilteredList
      {...filtering}
      rows={slips}
      facts={slipFacts}
      meta={
        slips?.length === 0 ? "What went out the door, and to whom." : undefined
      }
      side={
        readsCustomers ? <NewSlip token={token} onOpen={onOpen} /> : undefined
      }
      empty={
        <EmptyState title="No packing slips yet">
          {readsCustomers
            ? "Make this from the invoice when something ships, or start a blank one here."
            : "Make this from the invoice when something ships."}
        </EmptyState>
      }
    >
      {(shown) => (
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
                <span className="admin-row__title">{slip.customerName}</span>
                <span className="admin-row__meta">
                  <Dotted
                    parts={[
                      slip.shipToName !== slip.customerName &&
                        `To ${slip.shipToName}`,
                      countOf(slip.lineItems.length, "line"),
                    ]}
                  />
                </span>
                <ArchivedOn away={slip.putAway} />
              </span>
              <RowMarks archived={slip.archived} />
              <Icon name="chevron-right" className="admin-row__chev" />
            </ScreenLink>
          ))}
        </div>
      )}
    </FilteredList>
  );
}

export function PackingSlipEditor({
  token,
  id,
  canEdit,
  onOpenRoot,
  back,
  onOpenInvoice,
  canMakeInvoice,
}: {
  token: string;
  id: Id<"packingSlips">;
  /** To change it, and to archive or restore it. */
  canEdit: boolean;
  onOpenRoot: (root: Root) => void;
  /** The list this person can open. */
  back: Back;
  /** Left out for someone who may not read invoices. */
  onOpenInvoice?: (id: Id<"invoices">) => void;
  canMakeInvoice: boolean;
}) {
  const slip = useQuery(api.packingSlips.get, { token, id });
  const update = useMutation(api.packingSlips.update);
  const generatePdf = useAction(api.packingSlipPdfAction.generate);
  const makeInvoice = useMutation(api.invoices.createFromPackingSlip);

  // Each box shows the saved value until somebody types, like the invoice.
  const [typed, setTyped] = useState<Edits>({});
  const [blank, setBlank] = useState(() => emptySlipLine(newLineId()));
  const stored = useMemo(() => (slip ? formFrom(slip) : null), [slip]);
  const { saved, sending, markEdited, sendEdits, dropEdits } =
    useUnsavedChanges({
      same: !!stored && matches(withEdits(stored, typed, blank), stored),
    });
  const { busy, doing, error, setError, run } = useWork();
  // Nor does it matter to someone who can't save it any more.
  const nothingToSave = saved || !canEdit;
  useClearedOnceSaved(nothingToSave, setError);
  const dates = useDateGate();
  const archived = slip?.archivedAt !== undefined;
  // Somebody can lose or get the right to change it while it is open here.
  const [couldEdit, setCouldEdit] = useState(canEdit);
  if (canEdit && !couldEdit) setCouldEdit(true);
  const [allowed, setAllowed] = useReopened(!canEdit);
  // Old news once it is archived, also after it is put back.
  if (allowed && archived) setAllowed(false);
  // While it can't be changed, it shows what is saved, as its PDF does. What
  // was typed waits until it can be.
  const closed = archived || !canEdit;
  const form = stored && withEdits(stored, closed ? {} : typed, blank);

  // The ship date is checked once it is changed. One saved before the rules
  // existed is left alone and not sent, so it cannot block the rest.
  const shipDateChanged =
    !!form && !!stored && form.shipDate !== stored.shipDate;
  const shipDateProblem =
    form && shipDateChanged
      ? dayProblem(form.shipDate, { required: true })
      : null;
  /** False, with the reason shown on the box, while something is wrong. Not
   * while a save runs, either: a second one, sent before the first has shown
   * here, would pass for somebody else's change and be refused. Who can't
   * change it can't solve a problem in it either, so none stops them: the PDF
   * is made from the saved lines as they are, and for an invoice the server
   * says which one is wrong. */
  const ready = () =>
    !sending &&
    (!canEdit ||
      dates.ready([
        { id: "slip-ship-date", problem: shipDateProblem },
        ...(form?.lines ?? []).flatMap(
          (line) => lineProblem(line, stored?.lines ?? []) ?? [],
        ),
      ]));

  const { lines: typedLines, ...typedBoxes } = typed;
  const { lines: storedLines, ...storedBoxes } = stored ?? {};
  useStaleEdits(typedBoxes, storedBoxes, sending, (stale) =>
    setTyped((now) => without(now, stale)),
  );
  const {
    clashes: allClashes,
    noteId,
    describedBy,
    sends,
  } = useClashes<Record<string, string>>(typedBoxes, storedBoxes, sending);
  const clashes = closed ? [] : allClashes;
  useFreshLines<SlipLine>(storedLines, sending, (next) =>
    setTyped((now) => (now.lines ? { ...now, lines: next(now.lines) } : now)),
  );

  const set = (box: keyof Boxes) => (value: string) => {
    // Typed back to what is stored, it is no edit. While a save runs, though,
    // what is stored is about to change.
    const back = value === stored?.[box] && !sending;
    setTyped((now) => {
      const { [box]: _, ...rest } = now;
      return back ? rest : { ...rest, [box]: value };
    });
    markEdited();
  };
  // Works on what the change before it left, not on what was last drawn, so
  // two quick presses both count.
  const changeAll = (next: (lines: SlipLine[]) => SlipLine[]) => {
    if (!stored) return;
    setTyped((now) => ({
      ...now,
      lines: changeLines(now.lines, stored.lines, blank, next),
    }));
    // The next one to start in is another line: this one may be removed, and
    // brought back beside it.
    if (form?.lines.includes(blank)) setBlank(emptySlipLine(newLineId()));
    markEdited();
  };
  const setLine = (id: string, patch: Partial<SlipLine>) =>
    changeAll((lines) =>
      lines.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  const { remove, list, note } = useRemovedLines(
    form?.lines ?? NO_LINES,
    storedLines ?? NO_LINES,
    changeAll,
  );
  const news = useLineNews<SlipLine>({
    lines: form?.lines ?? NO_LINES,
    stored: storedLines,
    edited: closed ? undefined : typedLines,
    list,
  });

  const save = useCallback(async () => {
    if (!slip || !form || !stored) return;
    const { lines: _, ...typedBoxes } = typed;
    const { shipDate: _day, ...boxes } = typedBoxes;
    // Only what was changed: the rest could put back what somebody else has
    // changed since.
    const patch = {
      ...Object.fromEntries(
        Object.entries(boxes).map(([box, value]) => [box, value.trim()]),
      ),
      ...(shipDateChanged
        ? { shippedAt: fromDateInputValue(form.shipDate) ?? undefined }
        : {}),
      ...(sameLines(form.lines, stored.lines)
        ? {}
        : {
            lineItems: savedLines(form.lines, stored.lines),
            // As they are, not tidied: the server compares them.
            linesWere: withIds(slip.lineItems),
          }),
    };
    if (Object.keys(patch).length === 0) return;
    const { shippedAt } = slip;
    const were = {
      ...wereIn(slip, Object.keys(boxes) as (keyof typeof boxes)[]),
      ...(shipDateChanged ? { shippedAt } : {}),
    };
    const sent = isSaved(stored.lines);
    await sendEdits(async () => {
      await sends(typedBoxes, () => update({ token, id, ...patch, were }));
      setTyped((now) => ({
        ...changedSince(now, typed),
        lines: linesAfterSave(now.lines, typed.lines, form.lines, sent),
      }));
    });
  }, [
    sendEdits,
    sends,
    slip,
    form,
    stored,
    typed,
    update,
    token,
    id,
    shipDateChanged,
  ]);

  const download = useCallback(
    () =>
      trackSave(async () => {
        if (!saved && canEdit && !archived) await save();
        return await trackAction(() => generatePdf({ token, id }));
      }),
    [saved, canEdit, archived, save, generatePdf, token, id],
  );

  if (slip === undefined || (slip && !form)) return <LoadingState rows={5} />;
  if (slip === null || !form)
    return <RecordGone noun="packing slip" back={back} />;

  const fromInvoice = slip.invoice;
  const notSaved = "The packing slip was not saved. Try again.";
  // The PDF button saves too, without `run`.
  const working = busy || sending;
  const button = (name: string) => buttonState(name, { doing, working });
  const field = (
    label: string,
    key: keyof Boxes,
    { hint, className }: { hint?: string; className?: string } = {},
  ) => (
    <Input
      className={className}
      label={label}
      hint={hint}
      value={form[key]}
      onChange={set(key)}
      describedBy={describedBy(key)}
    />
  );

  return (
    <>
      <RecordHeader
        token={token}
        onOpenRoot={onOpenRoot}
        record={{ kind: "slip", id }}
        noun="packing slip"
        archived={archived}
        canArchive={canEdit}
        onDiscard={() => {
          setTyped({});
          dropEdits();
        }}
        back={back}
        title={slip.number}
        meta={slip.customerName}
      />
      <ClosedNotice closed={couldEdit && !canEdit && !archived}>
        {archived
          ? null
          : canEdit
            ? allowed && "You can change this packing slip now."
            : couldEdit &&
              `You can't change this packing slip any more.${saved ? "" : HIDDEN_EDITS}`}
      </ClosedNotice>

      <TitleBlock
        label="Packing slip particulars"
        cells={[
          { label: "Customer", value: slip.customerName, wide: true },
          { label: "Customer PO #", value: form.customerPo.trim() || "None" },
          {
            label: "Lines",
            value: countOf(form.lines.filter(hasWords).length, "line"),
          },
          { label: "Packages", value: form.packages.trim() || "None" },
        ]}
      />

      <RecordForms closed={archived}>
        <div className="adm-split adm-split--editor">
          <div className="adm-split__main">
            <RecordForms closed={closed}>
              {fromInvoice === null ? null : (
                <p className="admin-note admin-origin">
                  For invoice{" "}
                  <ScreenLink
                    className="admin-linkish"
                    to={{ name: "invoice", id: fromInvoice._id }}
                    onOpen={
                      onOpenInvoice && (() => onOpenInvoice(fromInvoice._id))
                    }
                  >
                    {fromInvoice.number}
                  </ScreenLink>
                </p>
              )}
              <div className="admin-card">
                <h2 className="admin-card__title">Ship to</h2>
                <div className="admin-grid-2">
                  {field("Company or person", "shipToName")}
                  {field("Delivery address", "shipToAddress", {
                    hint: "Where it is going. Check this before you print.",
                    className: "admin-grid-2__all",
                  })}
                </div>
              </div>

              <div className="admin-card">
                <h2 className="admin-card__title">Shipment</h2>
                <div className="admin-grid-2">
                  <DateField
                    id="slip-ship-date"
                    label="Ship date"
                    value={form.shipDate}
                    onChange={set("shipDate")}
                    describedBy={describedBy("shipDate")}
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
                <div className="admin-lines" ref={list} {...news.holder}>
                  {form.lines.map((line, index) => {
                    // One saved before the limits existed says so at once.
                    const old = stored.lines.find(({ id }) => id === line.id);
                    const tell =
                      dates.attempt > 0 ||
                      (!closed && old && quantityProblem(old.qty));
                    const problem = tell
                      ? lineProblem(line, stored.lines)
                      : null;
                    const errorIn = (box: string) =>
                      problem?.id === box ? problem.problem : undefined;
                    return (
                      // biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks to the grid.
                      <div
                        key={line.id}
                        role="group"
                        tabIndex={-1}
                        aria-label={`Line item ${index + 1}`}
                        aria-describedby={news.describedBy(line.id)}
                        className="admin-line"
                      >
                        <p className="admin-line__no" aria-hidden="true">
                          Line {index + 1}
                        </p>
                        <div className="admin-line-grid admin-line-grid--slip">
                          <Input
                            label="Part / stock #"
                            className="admin-slip-part"
                            value={line.partNumber}
                            onChange={(value) =>
                              setLine(line.id, { partNumber: value })
                            }
                          />
                          <Input
                            label="Description"
                            id={wordsId(line)}
                            error={errorIn(wordsId(line))}
                            className="admin-slip-desc"
                            value={line.description}
                            onChange={(value) =>
                              setLine(line.id, { description: value })
                            }
                          />
                          <Input
                            label="Qty"
                            id={qtyId(line)}
                            error={errorIn(qtyId(line))}
                            className="admin-slip-qty"
                            value={line.qty}
                            inputMode="decimal"
                            onChange={(value) =>
                              setLine(line.id, { qty: value })
                            }
                          />
                          <Input
                            label="Unit"
                            className="admin-slip-uom"
                            value={line.unit}
                            onChange={(value) =>
                              setLine(line.id, { unit: value })
                            }
                          />
                        </div>
                        {!closed &&
                        (form.lines.length > 1 || !isBlankLine(line)) ? (
                          <div className="admin-line-foot">
                            <Button
                              variant="ghost"
                              size="sm"
                              harmless
                              onClick={() => remove(line, index)}
                              ariaLabel={`Remove line ${index + 1}`}
                            >
                              <Icon name="x" /> Remove
                            </Button>
                          </div>
                        ) : null}
                        {news.under(line.id)}
                      </div>
                    );
                  })}
                  {canEdit ? note : null}
                  {news.status}
                  {closed ? null : (
                    <span>
                      <Button
                        variant="secondary"
                        onClick={() =>
                          changeAll((lines) => [
                            ...lines,
                            emptySlipLine(newLineId()),
                          ])
                        }
                      >
                        <Icon name="plus" /> Add line
                      </Button>
                    </span>
                  )}
                </div>
              </div>

              <div className="admin-card">
                <h2 className="admin-card__title">Notes / instructions</h2>
                <NotesField
                  label="Notes / instructions"
                  box={PACKING_SLIP_NOTES}
                  value={form.notes}
                  onChange={set("notes")}
                  describedBy={describedBy("notes")}
                />
              </div>
            </RecordForms>
          </div>

          <aside
            className="adm-split__side admin-summary"
            aria-label="Packing slip actions"
          >
            <h2 className="admin-card__title">Paperwork</h2>
            <div>
              <div className="admin-actions admin-actions--stack">
                <DownloadPdfButton
                  busy={working}
                  before={() => {
                    setError("");
                    return ready();
                  }}
                  saved={nothingToSave}
                  generate={download}
                  filename={`${slip.number}.pdf`}
                  notes={clashes.join() + (news.summary ?? "")}
                />
                {closed ? null : (
                  <Button
                    variant="secondary"
                    {...button("save")}
                    onClick={() => {
                      if (ready()) void run(save, notSaved, "save");
                    }}
                  >
                    {doing === "save"
                      ? "Saving…"
                      : saved
                        ? "Saved"
                        : "Save changes"}
                  </Button>
                )}
                {fromInvoice === null && canMakeInvoice && !archived ? (
                  <Button
                    variant="secondary"
                    {...button("invoice")}
                    onClick={() => {
                      if (!ready()) return;
                      void run(
                        async () => {
                          if (!saved && canEdit) await save();
                          const made = await makeInvoice({
                            token,
                            packingSlipId: id,
                          });
                          onOpenInvoice?.(made);
                        },
                        "The invoice was not made. Try again.",
                        "invoice",
                      );
                    }}
                  >
                    {doing === "invoice" ? (
                      "Working…"
                    ) : (
                      <>
                        <Icon name="file-text" /> Make invoice
                      </>
                    )}
                  </Button>
                ) : null}
                <span role="status" className="admin-sr-only">
                  {busy
                    ? "Working…"
                    : saved && !closed
                      ? "All changes are saved"
                      : null}
                </span>
              </div>
              <SaveNews<Record<string, string>>
                error={error}
                noteId={noteId}
                clashes={clashes}
                stored={storedBoxes}
                names={BOX_NAMES}
                lines={news.summary}
              />
            </div>
          </aside>
        </div>
      </RecordForms>

      <RecordHistory token={token} record={{ kind: "slip", id }} />
    </>
  );
}

"use client";

import { useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Button,
  Icon,
  type IconName,
  Input,
  ReadOnlyFields,
  Select,
} from "@/components/ds";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import { formatMoney } from "@/lib/invoice-format";
import { api } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { formatPhone } from "../../../convex/emailTemplates";
import { computeInvoiceTotals } from "../../../convex/invoiceMath";
import type { Root } from "../../../convex/lib/archiveAll";
import {
  acceptedMeanwhile,
  type InvoiceStatus,
  type QuoteStatus,
  statusNeedsReason,
} from "../../../convex/lib/documentStatus";
import { totalsFor } from "../../../convex/lib/financials";
import { withIds } from "../../../convex/lib/mergeLines";
import type { TermsEdits } from "../../../convex/lib/proposalTerms";
import { INVOICE_NOTES } from "../../../convex/noteLines";
import type { Schedule } from "../../../convex/proposalMath";
import {
  ClosedNotice,
  HIDDEN_EDITS,
  RecordForms,
  RecordHeader,
  useReopened,
} from "./archive";
import { recheckQuestions, useAskWhy } from "./ask";
import { SplitDot, type SplitTone } from "./charts";
import { listed, SaveNews } from "./clashes";
import DateField, { type DateCheck, useDateGate } from "./date-field";
import DownloadPdfButton from "./download-pdf-button";
import {
  changeLines,
  type EditedLines,
  linesAfterSave,
  shownLines,
  useFreshLines,
} from "./edited-lines";
import { failureText } from "./failure-text";
import { useFailureInView } from "./focus";
import LineItemEditor, {
  type EditorLine,
  emptyLine,
  isBlankLine,
  isUncounted,
  lineProblem,
  toSavedLines,
} from "./line-item-editor";
import { ScreenLink } from "./links";
import NotesField from "./notes-field";
import { isDrafted, NO_DRAFT } from "./reason-form";
import { RecordHistory } from "./record-history";
import { newLineId } from "./removed-lines";
import { type Back, Dotted, Email, Money, TitleBlock } from "./shell";
import {
  changedSince,
  editsLost,
  sameForm,
  trackAction,
  trackSave,
  useUnsavedChanges,
} from "./unsaved-changes";
import { useClashes, useStaleEdits, without } from "./use-boxes";
import { buttonState, useClearedOnceSaved, useWork } from "./use-work";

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
  /** Of an invoice for a milestone, whose tax is a share of the proposal's. */
  milestone?: { taxCents: number };
};

type Recipient = {
  name: string;
  address?: string;
  contact?: string;
  email?: string;
  phone?: string;
};

/** The fields a save sends: those that were changed. Sending the others too
 * could put back what somebody else has changed since. */
export type DocumentPatch = {
  lineItems?: SavedLine[];
  linesWere?: SavedLine[];
  customerPo?: string;
  notes?: string;
  /** Null for a date that was cleared. */
  date?: number | null;
  /** What the boxes sent said when they were last drawn. */
  were?: { customerPo?: string; notes?: string; date?: number };
  proposal?: Schedule;
  proposalWas?: Schedule;
  terms?: TermsEdits;
  termsWere?: TermsEdits;
};

/** What a button for a next step needs. `key` tells it from the others when its
 * name can come to mean another one. The form is saved first, so the step
 * works from what is on screen. */
type Step = (
  name: string,
  work: () => Promise<unknown>,
  key?: string,
) => { ariaBusy: boolean; ariaDisabled: boolean; onClick: () => void };

/** A part of the form that only one kind of document has, such as the
 * milestones or the terms of a proposal. It keeps its own edits, and is saved
 * and dropped with the rest of the form. */
export type EditorExtra = {
  /** Whether what was typed comes down to what is saved. */
  same: boolean;
  /** Boxes that hold something that can't be saved. */
  problems: { id: string; problem: string }[];
  /** What a draft may still have, but not one that goes out. One without an `id`
   * is no box's fault: the server says it. */
  sendProblem?: (
    totalCents: number,
  ) => { id?: string; problem: string | null } | null;
  /** That somebody else has changed it too, or null. */
  news: string | null;
  /** The keys of the steps that it says itself were refused, by their button. */
  tells?: string[];
  /** What to save, and what to do once it is. Null when nothing was changed. */
  changes: () => { patch: DocumentPatch; saved: () => void } | null;
  discard: () => void;
  /** Its card, with a `key`. */
  render: (form: {
    /** Of the lines on screen, with tax. */
    totalCents: number;
    /** What a `sendProblem` stands in the way of, such as "send this". */
    before: string;
    sending: boolean;
    /** Above 0 once a save was refused. */
    reveal: number;
    /** The last press was refused for a `sendProblem`. */
    sendRefused: boolean;
    markEdited: () => void;
    step: Step;
    /** The step that was refused, or null. */
    refused: { key: string; error: string } | null;
  }) => ReactNode;
};

/** What each kind of document calls its parts. */
const WORDING: Record<
  "quote" | "proposal" | "invoice",
  { title: string; notes: string; notesHint?: string }
> = {
  quote: {
    title: "Quote",
    notes: "Notes",
    notesHint:
      "Prints on the quote only. An invoice made from it starts with empty notes.",
  },
  proposal: { title: "Proposal", notes: "Notes" },
  invoice: { title: "Invoice", notes: "Notes / work performed" },
};

/** What was typed and is not saved yet. A box left alone, or typed back to what
 * is stored, is not in it. */
type Edits = {
  lines?: EditedLines<EditorLine>;
  po?: string;
  notes?: string;
  day?: string;
};
const NO_EDITS: Edits = {};
const NO_EXTRAS: EditorExtra[] = [];

type DocumentStatus = QuoteStatus | InvoiceStatus;

/** Something said beside the status. It is old news once the status is another
 * one than it is `about`. */
type StatusNews = {
  text: string;
  about: string;
  /** Said by a save of the form, whose button can be a screen away. */
  bySave?: boolean;
  /** Said in place of the usual words for a status somebody else changed. */
  clash?: boolean;
  /** Only the status was saved, and not what was typed. */
  onlyStatus?: boolean;
};
const NO_NEWS: StatusNews = { text: "", about: "" };

type Cells = Parameters<typeof TitleBlock>[0]["cells"];

/**
 * The one form behind the quote, proposal and invoice screens: PO, one date,
 * lines, notes, totals, and who the paper goes to. The screens differ in
 * their wording, their date and what can be made from them, which they pass in.
 */
export default function DocumentEditor({
  token,
  doc,
  noun,
  record,
  canEdit,
  canArchive,
  onOpenRoot,
  back,
  cells,
  origin,
  date,
  status,
  totalLabel,
  save,
  priceLocked,
  generate,
  extras = NO_EXTRAS,
  actions = [],
  aside,
  onOpenJob,
  onOpenCustomer,
  personNote,
}: {
  token: string;
  doc: PricedDocument;
  noun: keyof typeof WORDING;
  record: ComponentProps<typeof RecordHeader>["record"];
  /** What the server says about this person and this document. Without it, they
   * can read it, print it and follow its links. */
  canEdit: boolean;
  canArchive: boolean;
  onOpenRoot: (root: Root) => void;
  back: Back;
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
    /** For a date that may be left empty, as DateField takes them. */
    empty?: string;
    remove?: string;
  };
  status: {
    value: DocumentStatus;
    /** How it reads beside the title, such as "overdue" for a sent invoice. */
    mark: ReactNode;
    options: { value: DocumentStatus; label: string }[];
    /** What the saved status means for the rest of the screen. */
    hint?: string;
    /** Why a change to the form took the picked one off the list. */
    dropped?: string;
    set: (
      value: DocumentStatus,
      reason: string | undefined,
      /** What it comes to on this page. */
      totalCents: number,
    ) => Promise<unknown>;
    /** Statuses that `extras` can keep it out of, with a `sendProblem`. */
    needsReady?: readonly DocumentStatus[];
  };
  totalLabel: string;
  /** Gives back what to say if it changed the status too. `seen` is the status
   * this person made the changes under. */
  save: (
    patch: DocumentPatch,
    seen: DocumentStatus,
  ) => Promise<Omit<StatusNews, "bySave"> | null>;
  /** Why the lines and `extras` can't be changed, while the rest can. */
  priceLocked?: string;
  /** Makes the PDF. */
  generate: () => Promise<ArrayBuffer>;
  /** Shown under the lines, in this order. */
  extras?: EditorExtra[];
  /** Next steps. Each saves the form first, so it copies what is on screen. */
  actions?: {
    label: string;
    /** Of the document it opens. Stays on one line. */
    number?: string;
    icon: IconName;
    run: () => Promise<unknown>;
  }[];
  aside?: ReactNode;
  /** How the person on "Who this goes to" was chosen. */
  personNote: string;
  onOpenJob?: (id: Id<"jobs">) => void;
  onOpenCustomer?: (id: Id<"customers">) => void;
}) {
  const laborRate = useQuery(api.settings.getLaborRateAdmin, { token });
  const dates = useDateGate();

  // Each box shows the saved value until somebody types, then holds its own.
  const [typed, setTyped] = useState<Edits>({});
  const wording = WORDING[noun];
  const { busy, doing, error, failed, setError, run } = useWork();
  // Picked but not saved. Arrowing through the list must not mark it paid.
  const [picked, setPicked] = useState<DocumentStatus | null>(null);
  // What was saved at the time, to tell when somebody else changes it.
  const [pickedFrom, setPickedFrom] = useState(status.value);
  // The page took a pick away that no save has. Told before `pick` finds that
  // nothing is unsaved any more.
  const [pickLost, setPickLost] = useState(false);
  useLayoutEffect(() => {
    if (!pickLost) return;
    setPickLost(false);
    editsLost();
  }, [pickLost]);
  const pick = useUnsavedChanges({ same: picked === null });
  const askWhy = useAskWhy();
  const [news, setNews] = useState(NO_NEWS);
  // The date this form sent last, to tell its own save from somebody else's.
  const [sentDay, setSentDay] = useState<string | null>(null);
  const archived = doc.archivedAt !== undefined;
  // The server refuses changes to it too. Its status can still be put back.
  const isVoid = status.value === "void";
  const [reopened, setReopened] = useReopened(isVoid);
  // Old news once it is archived, and "restored" is what comes after that.
  if (archived && reopened) setReopened(false);
  // Somebody can lose or get the right to change it while it is open here.
  const [couldEdit, setCouldEdit] = useState(canEdit);
  if (canEdit && !couldEdit) setCouldEdit(true);
  const [allowed, setAllowed] = useReopened(!canEdit);
  // Old news too once it is archived or void, also after it is put back.
  if (allowed && (archived || isVoid)) setAllowed(false);
  // Not even its status can be changed, so a pick can't be saved or taken back.
  const frozen = archived || !canEdit;
  const [lost, setLost] = useState("");
  if (frozen && picked !== null) {
    setPicked(null);
    if (picked !== status.value) {
      setPickLost(true);
      setLost(
        `${archived ? `This ${noun} was archived first. ` : ""}The status you picked was not updated.`,
      );
    }
  }
  if (!frozen && lost) setLost("");
  if (frozen && news.text) setNews(NO_NEWS);
  const said = news.about === status.value ? news.text : "";
  // The one picked is what is stored: somebody else set it, or a save of
  // another one failed.
  if (!busy && picked === status.value) {
    setPicked(null);
    // Set by somebody else, so that it was refused here is old news. That it
    // kept a price from being saved is not.
    if (
      failed === "status" &&
      pickedFrom !== status.value &&
      !error.endsWith(acceptedMeanwhile(noun))
    )
      setError("");
  }
  const nextStatus = picked ?? status.value;
  const labelOf = (value: DocumentStatus) =>
    status.options.find((option) => option.value === value)?.label;
  // While one is being saved, a change of the saved one can be this person's.
  const statusClash =
    !busy && nextStatus !== status.value && pickedFrom !== status.value
      ? `The status is now ${labelOf(status.value)}. Update status puts yours in its place.`
      : "";
  const statusError = failed === "status" ? error : "";
  const goingOut = [nextStatus, status.value].find((one) =>
    status.needsReady?.includes(one),
  );
  const before =
    goingOut === status.value
      ? "save this"
      : goingOut === undefined || goingOut === "sent"
        ? "send this"
        : `set this to ${labelOf(goingOut)}`;
  // Such as a proposal with a milestone that was billed.
  const onlyStatus = status.options.every(
    ({ value }) => value === status.value,
  );
  const saidBySave = news.bySave ? said : "";
  const clashText = news.clash && said ? said : statusClash;
  const statusBox = useFailureInView<HTMLDivElement>(
    statusError || saidBySave,
    clashText,
  );

  const job = doc.job;
  // While it can't be changed, it shows what is saved: to read a total that
  // nobody saved as the real one would be worse than not seeing the typing.
  const closed = frozen || isVoid;
  const edits = closed ? NO_EDITS : typed;
  const locked = priceLocked !== undefined;
  // The lines shown are the saved ones, and nobody can correct them here, so
  // one that breaks a later rule counts, as in the PDF, and stops nothing. When
  // a price locks, what was typed is here for one more draw, and is not that.
  const linesAsSaved = closed || (locked && edits.lines === undefined);
  const customerPo = edits.po ?? doc.customerPo ?? "";
  const savedDay = date.saved === undefined ? "" : toDateInputValue(date.saved);
  const day = edits.day ?? savedDay;
  // A change to the form can take the picked one off the list.
  if (!busy && picked !== null && !labelOf(picked)) {
    setPicked(null);
    setPickLost(true);
    setNews({
      text: status.dropped ?? "",
      about: status.value,
      // Somebody else's save must not move the page under this person.
      bySave: savedDay === sentDay,
    });
  }
  // Checked only once it is changed. A date saved before the rules existed
  // must not block saving the rest of the form.
  const dateChanged = day !== savedDay;
  const problem = dateChanged ? date.check(day) : null;

  const storedLines = useMemo(
    () => toEditorLines(doc.lineItems),
    [doc.lineItems],
  );
  const [blank, setBlank] = useState(() => emptyLine(newLineId()));
  const editorLines = useMemo(
    () => shownLines(edits.lines, storedLines, blank),
    [edits.lines, storedLines, blank],
  );
  const { saved, sending, markEdited, sendEdits, dropEdits } =
    useUnsavedChanges({
      same:
        matches(typed, doc, savedDay, storedLines, blank) &&
        extras.every((extra) => extra.same),
    });
  // Why the status itself was refused stays: the one picked is still not saved.
  const statusRefused =
    picked !== null && statusError !== "" && !NOT_SAVED_FIRST.test(statusError);
  useClearedOnceSaved(saved && !statusRefused, setError);

  // From the lines on screen, by the server's own arithmetic, so the figures
  // follow the typing and match what a save will store.
  const paid = status.value === "paid";
  const totals = useMemo(
    () =>
      computeInvoiceTotals({
        lines: linesAsSaved ? doc.lineItems : toSavedLines(editorLines),
        discountCents: doc.discountCents,
        taxRateBasisPoints: doc.taxRateBasisPoints,
        paymentsCents: doc.paymentsCents ?? 0,
        paid,
        fixedTaxCents: doc.milestone?.taxCents,
      }),
    [
      linesAsSaved,
      doc.lineItems,
      editorLines,
      doc.discountCents,
      doc.taxRateBasisPoints,
      doc.paymentsCents,
      paid,
      doc.milestone?.taxCents,
    ],
  );

  // Nothing is due on a void one, as its PDF says.
  const balance =
    totals.balanceCents < 0 && !isVoid
      ? { label: "Credit", cents: -totals.balanceCents }
      : { label: totalLabel, cents: isVoid ? 0 : totals.balanceCents };

  const uncounted = editorLines.flatMap((line, i) =>
    !linesAsSaved && isUncounted(line) ? [i + 1] : [],
  );
  const uncountedText =
    uncounted.length === 0
      ? ""
      : uncounted.length > 1
        ? `Lines ${listed.format(uncounted.map(String))} are not in the total: their quantity or price can't be used.`
        : `Line ${uncounted[0]} is not in the total: its quantity or price can't be used.`;
  // Read out once the person leaves the lines, not at every key.
  const [told, setTold] = useState("");
  // Old news: the same words later on are to be read out again.
  if (told && told !== uncountedText) setTold("");
  const totalText = `${balance.label} is now ${formatMoney(balance.cents)}.`;
  // The total is read out once a box is left, and only if it changed.
  const [toldTotal, setToldTotal] = useState("");
  const [knownCents, setKnownCents] = useState(balance.cents);
  if (toldTotal && toldTotal !== totalText) setToldTotal("");
  // A line that is removed or put back is in the total once it is drawn.
  const [tellTotal, setTellTotal] = useState(false);
  if (tellTotal) {
    setTellTotal(false);
    if (balance.cents !== knownCents) {
      setKnownCents(balance.cents);
      setToldTotal(totalText);
    }
  }
  const [lineNews, setLineNews] = useState<string | null>(null);

  // A price typed before somebody else billed it can't be saved any more, and
  // it would keep the rest of the form from being saved.
  const [priceLost, setPriceLost] = useState(false);
  if (!locked && priceLost) setPriceLost(false);
  const priceTyped =
    !sameLines(editorLines, storedLines) || extras.some(({ same }) => !same);
  useLayoutEffect(() => {
    if (!locked || closed || sending || !priceTyped) return;
    setTyped((now) => ({ ...now, lines: undefined }));
    for (const extra of extras) extra.discard();
    setPriceLost(true);
    editsLost();
  });

  // The status while the price was typed. This page can turn to Accepted by
  // itself, and the server is to refuse that price once, as on a page that has
  // not shown it yet.
  const [pricedAt, setPricedAt] = useState(status.value);
  const [shownStatus, setShownStatus] = useState(status.value);
  if (!priceTyped && !closed && pricedAt !== status.value)
    setPricedAt(status.value);
  if (shownStatus !== status.value) {
    setShownStatus(status.value);
    // Not Accepted any more, so the next time it is counts as a new one.
    if (shownStatus === "accepted") setPricedAt(status.value);
  }
  const seen = status.value === "accepted" ? pricedAt : status.value;
  // An open question keeps the save it was opened with, and is told only once.
  const seenNow = useRef(seen);
  useLayoutEffect(() => {
    seenNow.current = seen;
  }, [seen]);

  const [sendRefused, setSendRefused] = useState(false);
  // It is not going out any more, so nothing keeps it back.
  if (sendRefused && goingOut === undefined) setSendRefused(false);
  const problemsAs = (as: DocumentStatus) =>
    status.needsReady?.includes(as)
      ? extras.flatMap((extra) => extra.sendProblem?.(totals.totalCents) ?? [])
      : [];
  const passes = (as: DocumentStatus, boxes: DateCheck[]) => {
    const toSend = problemsAs(as).flatMap(({ id, problem }) =>
      id === undefined ? [] : [{ id, problem }],
    );
    const pass = dates.ready([...boxes, ...toSend]);
    setSendRefused(!pass && toSend.some(({ problem }) => problem !== null));
    return pass;
  };
  /** Not while a save runs, either: a second one, sent before the first has
   * shown here, would pass for somebody else's change and be refused. Who can't
   * change it can't solve a problem in it either, so none stops them. */
  const ready = (as: DocumentStatus = status.value) =>
    !sending &&
    (!canEdit ||
      passes(as, [
        { id: date.id, problem },
        ...(linesAsSaved
          ? []
          : editorLines.flatMap((line) => lineProblem(line) ?? [])),
        ...extras.flatMap((extra) => extra.problems),
      ]));

  const stored = {
    po: doc.customerPo ?? "",
    notes: doc.notes ?? "",
    day: savedDay,
  };
  useStaleEdits(typed, stored, sending, (stale) =>
    setTyped((now) => without(now, stale)),
  );
  const { po, notes, day: typedDay } = typed;
  const { clashes, noteId, describedBy, sends } = useClashes(
    { po, notes, day: typedDay },
    stored,
    sending,
  );
  useFreshLines<EditorLine>(storedLines, sending, (next) =>
    setTyped((now) => (now.lines ? { ...now, lines: next(now.lines) } : now)),
  );
  const edit = (key: keyof typeof stored) => (value: string) => {
    // While a save runs, what is stored is about to change.
    const back = value === stored[key] && !sending;
    setTyped((now) => ({ ...now, [key]: back ? undefined : value }));
    markEdited();
  };

  const saveForm = useCallback(async () => {
    const more = extras.flatMap((extra) => extra.changes() ?? []);
    const patch: DocumentPatch = {
      ...(sameLines(editorLines, storedLines)
        ? {}
        : {
            lineItems: toSavedLines(editorLines),
            // As they are, not tidied: the server compares them.
            linesWere: withIds(doc.lineItems),
          }),
      ...(edits.po === undefined ? {} : { customerPo: edits.po.trim() }),
      ...(edits.notes === undefined ? {} : { notes: edits.notes.trim() }),
      ...(dateChanged ? { date: fromDateInputValue(day) } : {}),
      ...Object.assign({}, ...more.map(({ patch }) => patch)),
    };
    if (Object.keys(patch).length === 0) return;
    patch.were = {
      ...(patch.customerPo === undefined ? {} : { customerPo: doc.customerPo }),
      ...(patch.notes === undefined ? {} : { notes: doc.notes }),
      ...(patch.date === undefined ? {} : { date: date.saved }),
    };
    setSentDay(day);
    setNews((now) => (now.bySave ? NO_NEWS : now));
    await sendEdits(async () => {
      const changed = await sends(edits, () =>
        save(patch, seenNow.current),
      ).catch((err) => {
        if (failureText(err, "").endsWith(acceptedMeanwhile(noun)))
          setPricedAt("accepted");
        throw err;
      });
      if (changed) setNews({ ...changed, bySave: true });
      setTyped((now) => ({
        ...changedSince(now, edits),
        lines: linesAfterSave(
          now.lines,
          edits.lines,
          editorLines,
          (line) => !isBlankLine(line),
        ),
      }));
      for (const part of more) part.saved();
    });
  }, [
    sendEdits,
    sends,
    save,
    editorLines,
    storedLines,
    doc.lineItems,
    doc.customerPo,
    doc.notes,
    date.saved,
    edits,
    day,
    dateChanged,
    extras,
    noun,
  ]);

  const notSaved = `The ${noun} was not saved. Try again.`;
  // The PDF button saves too, without `run`.
  const working = busy || sending;
  const button = (name: string) => buttonState(name, { doing, working });
  const step: Step = (name, work, key = name) => ({
    ...button(key),
    onClick: () => {
      if (!ready()) return;
      void run(
        async () => {
          if (!saved && !closed) await saveForm();
          await work();
        },
        `"${name}" did not finish. Try again.`,
        key,
      );
    },
  });
  const toldByPart = extras.some(
    ({ tells }) => failed !== null && tells?.includes(failed),
  );
  // While a save runs, a change of what is saved can be this person's.
  const extraNews = sending || closed ? [] : extras.map(({ news }) => news);
  const partNews = [lineNews, ...extraNews].filter(Boolean).join(" ") || null;

  // Kept when somebody else's change closes the question, for the next one.
  const draft = useRef(NO_DRAFT);
  const statusChanged = () => {
    draft.current = NO_DRAFT;
    // Another one may have been picked while this one was saved.
    setPicked((now) => (now === nextStatus ? null : now));
    setPickedFrom(nextStatus);
    setPricedAt(nextStatus);
    setNews({
      text: `Status is now ${labelOf(nextStatus)}.`,
      about: nextStatus,
      onlyStatus: !saved && !formBeforeStatus,
    });
  };
  // What is typed is saved before a new status, but not when that would get in
  // the way of the status. A date saved on an expired one sets it to Sent by
  // itself, and one with a date can't be set to Expired by hand.
  const dateSetsStatus =
    dateChanged && (status.value === "expired" || nextStatus === "expired");
  // The server refuses these until the status has changed.
  const savedOnlyAfter =
    (status.value === "paid" &&
      totals.totalCents !== totalsFor(doc).totalCents) ||
    // To go out, it has to be ready anyway.
    (!status.needsReady?.includes(nextStatus) &&
      problemsAs(status.value).some(({ problem }) => problem !== null));
  const formBeforeStatus =
    !saved &&
    !closed &&
    !dateSetsStatus &&
    // Nothing can be changed after a void.
    (nextStatus === "void" || !savedOnlyAfter);
  // With nothing typed, a saved line that breaks a later rule must not stop it.
  const readyForStatus = () =>
    saved || closed
      ? passes(nextStatus, [{ id: date.id, problem }])
      : ready(nextStatus);
  /** `next` is what to do when somebody else's change stops it. */
  const saveFirst = (next: string) =>
    saveForm().catch(
      refusedAs(nextStatus === "void" ? "voided" : "updated", next),
    );
  const saveStatus = (
    formFirst: false | (() => Promise<void>),
    reason?: string,
  ) =>
    // All in one: another one picked while the form is saved is a new pick.
    pick.sendEdits(async () => {
      if (formFirst) await formFirst();
      // A line that can't be used counts as 0 here, so not for a saved one.
      const { totalCents } = sameLines(editorLines, storedLines)
        ? totalsFor(doc)
        : totals;
      await status.set(nextStatus, reason, totalCents);
    });
  const notYet =
    said && news.onlyStatus && !saved
      ? "Your other changes are not saved yet."
      : "";
  // The note by the Save button only speaks of saving, and can be a screen away.
  const overTheirs =
    formBeforeStatus &&
    !working &&
    nextStatus !== status.value &&
    (clashes.length > 0 || partNews)
      ? `Someone else has changed this ${noun} too. Update status saves your changes in place of theirs. The note under the Save changes button says what they changed.`
      : "";
  // A question about one change must not be answered for another.
  const stands = useRef({ status: status.value, archived, frozen });
  useEffect(() => {
    stands.current = { status: status.value, archived, frozen };
    recheckQuestions();
  }, [status.value, archived, frozen]);
  const askWhyStatus = () => {
    const voiding = nextStatus === "void";
    let formFirst = formBeforeStatus;
    if (!readyForStatus()) return;
    askWhy({
      text: voiding
        ? `Why are you voiding this ${noun}?`
        : `Why is this ${noun} going from ${labelOf(status.value)} to ${labelOf(nextStatus)}?`,
      more:
        [
          voiding &&
            "It comes off the lists and totals. You can undo this by picking another status.",
          !saved &&
            `Your other changes on this page will ${formFirst ? "be saved first" : "not be saved yet"}.`,
        ]
          .filter(Boolean)
          .join(" ") || undefined,
      yes: voiding ? `Void ${noun}` : `Set to ${labelOf(nextStatus)}`,
      holds: () =>
        stands.current.status === status.value && !stands.current.frozen,
      failedAway: () =>
        `The new status of the ${noun} ${doc.number} may not have been saved. Open it again to check.`,
      why: {
        kind: "words",
        example: voiding ? "billed the wrong job" : "picked the wrong one",
        noun,
        draft,
        fallback: "The status was not changed. Try again.",
        send: async (reason) => {
          await saveStatus(
            formFirst &&
              (async () => {
                // The note is behind this question.
                await saveFirst(
                  `Press Cancel, check the note under the Save changes button, then set the status to ${labelOf(nextStatus)} again.`,
                ).catch((err) => {
                  // The new status closes this question, and with it the words.
                  if (status.value !== "accepted") setPricedAt(status.value);
                  throw err;
                });
                // Not twice, when only what comes next is refused.
                formFirst = false;
              }),
            reason,
          ).catch(
            refusedBehind(`set the status to ${labelOf(nextStatus)} again.`),
          );
        },
      },
      onYes: statusChanged,
      onNo: () => {
        const now = stands.current;
        const drafted = isDrafted(draft.current);
        const lostToo = drafted ? " Your reason was not saved." : "";
        const clash = (text: string) =>
          setNews({ text, about: now.status, clash: true });
        if (now.frozen) {
          if (drafted) {
            setLost(
              `${now.archived ? `This ${noun} was archived while you were typing. ` : ""}Your reason was not saved, and the status you picked was not updated.`,
            );
          }
        } else if (now.status === nextStatus) {
          clash(`This was already set to ${labelOf(nextStatus)}.${lostToo}`);
        } else if (now.status !== status.value) {
          // The pick and the reason stay: they may still want this change, now
          // that they know.
          if (drafted) {
            clash(
              `This was set to ${labelOf(now.status)} while you were typing.${lostToo} To set it to ${labelOf(nextStatus)} instead, press Update status.`,
            );
          }
          return;
        } else setPicked(null);
        draft.current = NO_DRAFT;
      },
    });
  };

  return (
    <>
      <RecordHeader
        token={token}
        onOpenRoot={onOpenRoot}
        record={record}
        noun={noun}
        archived={archived}
        canArchive={canArchive}
        lost={lost}
        status={status.mark}
        onDiscard={() => {
          setTyped({});
          for (const extra of extras) extra.discard();
          setPicked(null);
          setLost("");
          dropEdits();
        }}
        back={back}
        title={doc.number}
        meta={doc.sendTo.name}
      />
      <ClosedNotice closed={isVoid && !archived}>
        {isVoid && !archived
          ? `This ${noun} is void. It is off the lists and totals.${canEdit ? ` To change it, pick another status in the Status box, then press Update status.${saved ? "" : HIDDEN_EDITS}` : ""}`
          : reopened && !archived
            ? `This ${noun} is no longer void.`
            : null}
      </ClosedNotice>
      <ClosedNotice
        closed={couldEdit && !canEdit && !archived}
        news={archived ? "" : lost}
      >
        {archived
          ? null
          : canEdit
            ? allowed && `You can change this ${noun} now.`
            : couldEdit &&
              `You can't change this ${noun} any more.${saved ? "" : HIDDEN_EDITS}`}
      </ClosedNotice>

      <TitleBlock
        label={`${wording.title} particulars`}
        cells={[
          ...cells,
          { label: "Job #", value: job?.number ?? "None", mono: true },
          { label: "Customer PO #", value: customerPo.trim() || "None" },
        ]}
      />

      <RecordForms closed={archived}>
        <div className="adm-split adm-split--editor">
          <div className="adm-split__main">
            <RecordForms closed={closed}>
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
                <h2 className="admin-card__title">{wording.title} details</h2>
                <div className="admin-grid-2">
                  <Input
                    label="Customer PO #"
                    hint="The customer's purchase order number, if they gave one."
                    value={customerPo}
                    onChange={edit("po")}
                    describedBy={describedBy("po")}
                  />
                  <DateField
                    id={date.id}
                    label={date.label}
                    hint={date.hint}
                    value={day}
                    onChange={edit("day")}
                    describedBy={describedBy("day")}
                    problem={problem}
                    reveal={dates.attempt}
                    empty={date.empty}
                    remove={date.remove}
                  />
                </div>
              </div>

              <div className="admin-card">
                <h2 className="admin-card__title">Work and materials</h2>
                <div className="admin-live" role="status">
                  {locked && !closed ? (
                    <p className="admin-note admin-card__lede">
                      {priceLocked}
                      {priceLost
                        ? " What you had typed there was not saved."
                        : ""}
                    </p>
                  ) : null}
                </div>
                <RecordForms closed={closed || locked}>
                  <LineItemEditor
                    lines={editorLines}
                    stored={storedLines}
                    edited={edits.lines}
                    asSaved={linesAsSaved}
                    laborRate={laborRate ?? null}
                    onChange={(change) => {
                      setTyped((now) => ({
                        ...now,
                        lines: changeLines(
                          now.lines,
                          storedLines,
                          blank,
                          change,
                        ),
                      }));
                      // The next one to start in is another line: this one may
                      // be removed, and brought back beside it.
                      if (editorLines.includes(blank)) {
                        setBlank(emptyLine(newLineId()));
                      }
                      markEdited();
                    }}
                    reveal={dates.attempt}
                    onNews={setLineNews}
                    onLeaveBox={() => setTellTotal(true)}
                    onLeave={() => setTold(uncountedText)}
                  />
                </RecordForms>
              </div>

              {extras.map((extra) =>
                extra.render({
                  totalCents: totals.totalCents,
                  before,
                  sending,
                  reveal: dates.attempt,
                  sendRefused,
                  markEdited,
                  step,
                  refused: failed === null ? null : { key: failed, error },
                }),
              )}

              <div className="admin-card">
                <h2 className="admin-card__title">{wording.notes}</h2>
                <NotesField
                  label={wording.notes}
                  box={INVOICE_NOTES}
                  value={edits.notes ?? doc.notes ?? ""}
                  onChange={edit("notes")}
                  describedBy={describedBy("notes")}
                />
                {wording.notesHint ? (
                  <p className="admin-note">{wording.notesHint}</p>
                ) : null}
              </div>
            </RecordForms>
          </div>

          <aside
            className="adm-split__side adm-stack"
            aria-label={`${wording.title} summary`}
          >
            <div className="admin-summary">
              {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for boxes, and this holds a button and messages too */}
              <div
                className="admin-status-form"
                ref={statusBox}
                role="group"
                aria-label="Update the status"
              >
                <ReadOnlyFields value={frozen}>
                  <Select
                    label="Status"
                    options={status.options}
                    value={nextStatus}
                    onChange={(value) => {
                      setNews(NO_NEWS);
                      draft.current = NO_DRAFT;
                      // While another one is being saved, the old one is a pick too.
                      setPicked(
                        value === status.value && !busy
                          ? null
                          : (value as DocumentStatus),
                      );
                      setPickedFrom(status.value);
                      pick.markEdited();
                      // Back to the saved one, there is nothing left to refuse.
                      if (value === status.value && statusError) setError("");
                    }}
                    hint={
                      nextStatus === status.value
                        ? canEdit
                          ? status.hint
                          : undefined
                        : doing === "status"
                          ? undefined
                          : "Not changed yet. Press Update status."
                    }
                  />
                </ReadOnlyFields>
                {frozen || onlyStatus ? null : (
                  <Button
                    variant="secondary"
                    size="sm"
                    {...button("status")}
                    onClick={async () => {
                      if (working) return;
                      if (nextStatus === status.value) {
                        setNews({
                          text: "Pick a different status first.",
                          about: status.value,
                        });
                        return;
                      }
                      setNews(NO_NEWS);
                      if (statusNeedsReason(status.value, nextStatus)) {
                        setError("");
                        askWhyStatus();
                        return;
                      }
                      if (!readyForStatus()) return;
                      const done = await run(
                        () =>
                          saveStatus(
                            formBeforeStatus &&
                              (() =>
                                saveFirst(
                                  "Check the note under the Save changes button, then press Update status again.",
                                )),
                          ),
                        "The status was not changed. Try again.",
                        "status",
                      );
                      if (done) statusChanged();
                    }}
                  >
                    {doing === "status" ? "Saving…" : "Update status"}
                  </Button>
                )}
                {statusError ? (
                  <p className="admin-gate__error" role="alert">
                    {statusError}
                  </p>
                ) : null}
                <p
                  className={
                    clashText || overTheirs
                      ? "admin-clash"
                      : said
                        ? "admin-note"
                        : "admin-sr-only"
                  }
                  role="status"
                >
                  {[clashText || said, notYet, overTheirs]
                    .filter(Boolean)
                    .join(" ")}
                </p>
              </div>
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
                {uncountedText ? (
                  <p className="admin-note">{uncountedText}</p>
                ) : null}
                <p className="admin-sr-only" role="status">
                  {toldTotal}
                </p>
                <p className="admin-sr-only" role="status">
                  {told}
                </p>
              </div>

              <div>
                <div className="admin-actions admin-actions--stack">
                  <DownloadPdfButton
                    busy={working}
                    saved={saved}
                    before={() => {
                      setError("");
                      return ready();
                    }}
                    generate={() =>
                      trackSave(async () => {
                        // Save first so the PDF can never disagree with the screen.
                        if (!saved && !closed) await saveForm();
                        return await trackAction(generate);
                      })
                    }
                    filename={`${doc.number}.pdf`}
                    notes={clashes.join() + (partNews ?? "")}
                  />
                  {closed ? null : (
                    <Button
                      variant="secondary"
                      {...button("save")}
                      onClick={() => {
                        if (ready()) void run(saveForm, notSaved, "save");
                      }}
                    >
                      {doing === "save"
                        ? "Saving…"
                        : saved
                          ? "Saved"
                          : "Save changes"}
                    </Button>
                  )}
                  {(archived ? [] : actions).map((action) => (
                    <Button
                      key={action.label}
                      variant="secondary"
                      {...step(action.label, action.run)}
                    >
                      {doing === action.label ? (
                        "Working…"
                      ) : (
                        <>
                          <Icon name={action.icon} />{" "}
                          <span>
                            {action.label}
                            {action.number ? (
                              <>
                                {" "}
                                <span className="adm-nowrap">
                                  {action.number}
                                </span>
                              </>
                            ) : null}
                          </span>
                        </>
                      )}
                    </Button>
                  ))}
                  <span role="status" className="admin-sr-only">
                    {busy
                      ? "Working…"
                      : !saved || frozen || saidBySave
                        ? null
                        : picked === null
                          ? "All changes are saved"
                          : "Everything else is saved. The status is not updated yet."}
                  </span>
                </div>
                <SaveNews
                  error={statusError || toldByPart ? "" : error}
                  noteId={noteId}
                  clashes={closed ? [] : clashes}
                  stored={stored}
                  names={{
                    po: "Customer PO #",
                    notes: wording.notes,
                    day: date.label,
                  }}
                  lines={partNews}
                />
              </div>
            </div>

            {aside}
            <SendTo
              noun={noun}
              sendTo={doc.sendTo}
              personNote={personNote}
              job={job?._id}
              onOpenJob={onOpenJob}
              customer={doc.customerId}
              onOpenCustomer={onOpenCustomer}
            />
          </aside>
        </div>
      </RecordForms>

      <RecordHistory token={token} record={record} />

      <div className="admin-sticky-total">
        <span className="admin-sticky-total__label">
          {balance.label}
          {uncounted.length > 0 ? ", incomplete" : ""}
        </span>
        <span className="admin-sticky-total__value">
          <Money cents={balance.cents} />
        </span>
      </div>
    </>
  );
}

/** Whether what was typed comes down to what is saved. */
function matches(
  typed: Edits,
  doc: PricedDocument,
  savedDay: string,
  storedLines: EditorLine[],
  blank: EditorLine,
) {
  return (
    sameForm(
      {
        po: typed.po ?? doc.customerPo ?? "",
        notes: typed.notes ?? doc.notes ?? "",
        day: typed.day ?? savedDay,
      },
      { po: doc.customerPo ?? "", notes: doc.notes ?? "", day: savedDay },
    ) && sameLines(shownLines(typed.lines, storedLines, blank), storedLines)
  );
}

/** How it starts when the save before a status was refused, not the status. */
const NOT_SAVED_FIRST = /^Not updated\./;

/** Why the save before a status was refused, for the person who asked for the
 * status and not for a save. */
const refusedAs =
  (what: "voided" | "updated", next: string) =>
  (err: unknown): never => {
    const why = failureText(err, "Your changes could not be saved. Try again.")
      .replace(/^Not saved\. /, "")
      // That note is not below this one, and lines are far from it.
      .replace(
        /(The note below says what they changed\. )?Check (it|them), then save again\.$/,
        next,
      );
    throw new ConvexError(`Not ${what}. ${why}`);
  };

/** Why a status was refused, in the question that asked for a reason. Update
 * status is behind it, and the question keeps the total it was opened with:
 * only Cancel, which drops the pick too, gets past that. */
const refusedBehind =
  (next: string) =>
  (err: unknown): never => {
    if (!(err instanceof ConvexError)) throw err;
    throw new ConvexError(
      String(err.data).replace(
        /(\w)([^.]*), then press Update status again\.$/,
        (_, first: string, rest: string) =>
          `Press Cancel, ${first.toLowerCase()}${rest}, then ${next}`,
      ),
    );
  };

const sameLines = (a: EditorLine[], stored: EditorLine[]) =>
  a === stored ||
  // A number that can't be used counts as 0, so it could pass for a saved 0.
  (a.every((line) => !lineProblem(line)) &&
    JSON.stringify(toSavedLines(a)) === JSON.stringify(toSavedLines(stored)));

function toEditorLines(lineItems: SavedLine[]): EditorLine[] {
  return withIds(lineItems).map((line) => ({
    id: line.id,
    qty: String(line.qty),
    unit: line.unit,
    description: line.description,
    rate: (line.rateCents / 100).toFixed(2),
    taxable: line.taxable,
  }));
}

export function TotalRow({
  label,
  cents,
  balance = false,
  tone,
}: {
  label: string;
  cents: number;
  balance?: boolean;
  /** The part of the bar above that this row is about. */
  tone?: SplitTone;
}) {
  return (
    <div
      className={
        balance ? "admin-total-row admin-total-row--balance" : "admin-total-row"
      }
    >
      <span className="admin-total-row__label">
        {tone && <SplitDot tone={tone} />}
        {label}
      </span>
      <span className="admin-total-row__value">
        <Money cents={cents} />
      </span>
    </div>
  );
}

/** The block the PDF prints, with where to change it. Nothing here is typed on
 * the document itself, so this is what answers "why does it say that?" */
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
                  <span key="phone" className="adm-phone">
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

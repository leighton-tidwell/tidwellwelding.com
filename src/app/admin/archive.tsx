"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button, ReadOnlyFields } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Root } from "../../../convex/lib/archiveAll";
import type { Reason } from "../../../convex/lib/reason";
import {
  focusUnderneath,
  isAsking,
  recheckQuestions,
  returnFocusTo,
  useAskWhy,
} from "./ask";
import { cannotFocus, keepFocusInView } from "./focus";
import { ScreenLink, type View } from "./links";
import { isDrafted, NO_DRAFT } from "./reason-form";
import { PageHeader, StatusMark } from "./shell";
import { leaveSafely, useHasUnsaved } from "./unsaved-changes";

/** The records whose PDF cannot be made while they are archived. */
const PRINTED = new Set(["quote", "invoice", "packing slip"]);

/** For a record that somebody else closed while it was being changed: its page
 * shows what is saved, so this says where the typing went. */
export const HIDDEN_EDITS =
  " What you typed is not saved, so it is not shown now. If this is opened for changes again while you stay on this page, it comes back.";

type RecordRef = FunctionArgs<typeof api.archive.set>["record"];
type Parent = NonNullable<FunctionReturnType<typeof api.archive.parent>>;

/** Points at that customer or job, since the record can't come back first. */
export function ParentNote({
  parent,
  onOpen,
}: {
  parent: Parent;
  onOpen: (root: Root) => void;
}) {
  if (parent === "hidden") {
    return "Ask someone who can open its job to restore it.";
  }
  const { root, label, together } = parent;
  const name = label ? (
    <>
      {root.kind}{" "}
      <ScreenLink
        className={`admin-linkish${root.kind === "job" ? " adm-number" : ""}`}
        to={{ name: root.kind, id: root.id } as View}
        onOpen={() => onOpen(root)}
      >
        {label}
      </ScreenLink>
    </>
  ) : (
    root.kind
  );
  return together ? (
    <>
      It was archived with the {name}. Restore the {root.kind}, and this comes
      back too.
    </>
  ) : (
    <>
      It is on the {name}, which is archived. Restore the {root.kind} first.
    </>
  );
}

function ArchiveButton({
  archived,
  onClick,
}: {
  archived: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      // A new button each way. When somebody else turns it round, one that kept
      // the focus would undo that on the next Enter.
      key={archived ? "restore" : "archive"}
      variant="secondary"
      size="sm"
      onClick={onClick}
    >
      {archived ? "Restore" : "Archive"}
    </Button>
  );
}

/**
 * One list on the page of a customer or job, or null to leave it out. What was
 * archived with it is not sent, so an empty list would say there never was any.
 */
export const listedOn = <Row,>(archived: boolean, rows: Row[] | null) =>
  archived && rows?.length === 0 ? null : rows;

/**
 * The header of a customer or a job. Its button opens the screen that lists
 * everything on it (archive-all.tsx), because it all goes together.
 */
export function RootHeader({
  token,
  root,
  archived,
  canArchive,
  status,
  archivedNote,
  onArchive,
  onOpenRoot,
  ...header
}: {
  token: string;
  root: Root;
  archived: boolean;
  canArchive: boolean;
  status?: ReactNode;
  /** What being archived means for it. */
  archivedNote: string;
  onArchive: () => void;
  onOpenRoot: (root: Root) => void;
} & Omit<ComponentProps<typeof PageHeader>, "aside">) {
  const [restored] = useReopened(archived);
  const parent = useQuery(
    api.archive.parent,
    archived && canArchive && root.kind === "job"
      ? { token, record: root }
      : "skip",
  );
  // A customer is on nothing else.
  const alone = root.kind === "customer" || parent === null;
  return (
    <>
      <PageHeader
        {...header}
        aside={
          <>
            {status}
            {canArchive && (!archived || alone) ? (
              <ArchiveButton archived={archived} onClick={onArchive} />
            ) : null}
          </>
        }
      />
      <ClosedNotice closed={archived}>
        {archived ? (
          <>
            This {root.kind} is archived. {archivedNote}{" "}
            {!canArchive ? (
              "Ask someone who can edit it to restore it."
            ) : alone ? (
              "To use it again, press Restore. You can check what comes back before you confirm."
            ) : parent ? (
              <ParentNote parent={parent} onOpen={onOpenRoot} />
            ) : null}
          </>
        ) : restored ? (
          `This ${root.kind} is restored.`
        ) : null}
      </ClosedNotice>
    </>
  );
}

/** Opens the notice about a record that somebody else archived, or restored,
 * while this person was saying why they were doing it. */
export const reasonLostNews = (noun: string, archived: boolean) =>
  `This ${noun} was ${archived ? "archived while you were typing" : "already restored"}. Your reason was not saved.`;

/**
 * The header of one record: its status beside the title, and the button that
 * puts it away or brings it back. Nothing is deleted (convex/lib/archive.ts).
 * It asks why either way, and before that when typing would be lost.
 */
export function RecordHeader({
  token,
  record,
  noun,
  title,
  archived,
  canArchive,
  status,
  lost = "",
  onDiscard,
  onOpenRoot,
  ...header
}: {
  token: string;
  record: RecordRef;
  /** "quote", "packing slip" */
  noun: string;
  /** Its number, such as TSWS-Q-1. */
  title: string;
  archived: boolean;
  canArchive: boolean;
  status?: ReactNode;
  /** What came to nothing when somebody else archived it. */
  lost?: string;
  /** Drops what was typed and not saved, once the record is archived. Left out
   * where the page has no boxes to type in. */
  onDiscard?: () => void;
  /** Opens the archived customer or job it went with. */
  onOpenRoot: (root: Root) => void;
} & Omit<ComponentProps<typeof PageHeader>, "aside" | "title">) {
  const set = useMutation(api.archive.set);
  // Undefined until it is known, and null when it can be restored by itself.
  const parent = useQuery(
    api.archive.parent,
    archived && canArchive ? { token, record } : "skip",
  );
  const askWhy = useAskWhy();
  const [sending, setSending] = useState(false);
  // Not while this button archives it: that drops them.
  const hidesEdits = useHasUnsaved() && !sending;

  const [restored, setRestored] = useReopened(archived);
  const draft = useRef(NO_DRAFT);
  const [reasonLost, setReasonLost] = useState(false);
  // A question about archiving it, or restoring it, has no point once somebody
  // else has.
  const archivedNow = useRef(archived);
  useEffect(() => {
    archivedNow.current = archived;
    recheckQuestions();
  }, [archived]);

  const send = async (reason: Reason) => {
    setRestored(false);
    setSending(true);
    try {
      await set({ token, record, archived: !archived, reason });
      if (!archived) onDiscard?.();
    } finally {
      setSending(false);
    }
  };
  const press = () => {
    setReasonLost(false);
    draft.current = NO_DRAFT;
    askWhy({
      text: `Why are you ${archived ? "restoring" : "archiving"} this ${noun}?`,
      yes: archived ? "Restore" : "Archive",
      holds: () => archivedNow.current === archived,
      failedAway: (failure) =>
        `You tried to ${archived ? "restore" : "archive"} the ${noun} ${title}. ${failure}`,
      why: {
        ...(archived
          ? { kind: "words", example: "archived the wrong one" }
          : { kind: "pick" }),
        noun,
        draft,
        fallback: `The ${noun} was not ${archived ? "restored" : "archived"}. Try again.`,
        send,
      },
      onNo: () =>
        setReasonLost(
          archivedNow.current !== archived && isDrafted(draft.current),
        ),
    });
  };
  // Restoring keeps what was typed, so only archiving asks about it.
  const pressSafely = () =>
    archived
      ? press()
      : leaveSafely(press, {
          stillLeaving: () => !archivedNow.current,
          words: {
            none: {
              text: `This ${noun} has changes that are not saved. Archive it without them?`,
              yes: "Archive without saving",
            },
            some: {
              text: `Some changes to this ${noun} are not saved, and others are still being sent. Archive it without the ones that are not saved?`,
              yes: "Archive without saving",
            },
            all: {
              text: `Changes to this ${noun} are still being sent. If you archive it now, they may still be saved, but you won't be told if they are not. Archive it anyway?`,
              yes: "Archive anyway",
            },
          },
        });
  const wayBack = !canArchive ? (
    "Ask someone who can edit it to restore it."
  ) : parent ? (
    <ParentNote parent={parent} onOpen={onOpenRoot} />
  ) : parent === undefined ? null : PRINTED.has(noun) ? (
    "To change it or download its PDF, press Restore."
  ) : (
    "To change it, press Restore."
  );

  const news = reasonLost
    ? reasonLostNews(noun, archived)
    : archived && !sending
      ? lost
      : "";

  return (
    <>
      <PageHeader
        {...header}
        title={title}
        aside={
          status || canArchive || archived ? (
            <>
              {archived ? <StatusMark status="archived" /> : status}
              {canArchive && (!archived || parent === null) ? (
                <ArchiveButton archived={archived} onClick={pressSafely} />
              ) : null}
            </>
          ) : null
        }
      />
      <ClosedNotice closed={archived} news={news}>
        {archived ? (
          <>
            This {noun} is archived. It is off the lists and totals. {wayBack}
            {hidesEdits ? HIDDEN_EDITS : null}
          </>
        ) : restored && !news ? (
          `This ${noun} is restored.`
        ) : null}
      </ClosedNotice>
    </>
  );
}

/** Whether a record that was closed on this page is open again, and a way to
 * stop saying so. */
export function useReopened(closed: boolean) {
  const [was, setWas] = useState(closed);
  const [reopened, setReopened] = useState(false);
  if (was !== closed) {
    setWas(closed);
    setReopened(was);
  }
  return [reopened, setReopened] as const;
}

/** Says why a record can't be changed, or that it can be again. For a customer
 * it says only that it is archived: that one can still be changed. When
 * somebody else closes a record, the box being typed in turns into text and the
 * focus is lost, so it goes here. Always on the page, so a screen reader hears it change. */
export function ClosedNotice({
  closed,
  news = "",
  children,
}: {
  closed: boolean;
  /** What just happened to what this person was doing. Comes first. */
  news?: string;
  children: ReactNode;
}) {
  const notice = useRef<HTMLDivElement>(null);
  const was = useRef(closed);
  useEffect(() => {
    if (was.current === closed) return;
    was.current = closed;
    // Under a question, it is for when that is answered or dropped.
    if (isAsking()) {
      if (cannotFocus(focusUnderneath())) returnFocusTo(notice.current);
    } else if (cannotFocus(document.activeElement)) notice.current?.focus();
    // Boxes turning into text, or back, moves everything below them.
    else keepFocusInView();
  }, [closed]);
  return (
    <div
      className={
        closed
          ? "adm-archived"
          : children || news
            ? "admin-note adm-reopened"
            : "admin-sr-only"
      }
      role="status"
      ref={notice}
      tabIndex={-1}
    >
      {news ? (
        <>
          <p className="adm-archived__line">{news}</p>
          {children ? <p className="adm-archived__line">{children}</p> : null}
        </>
      ) : (
        children
      )}
    </div>
  );
}

/** Holds the forms of a record. While it is closed, such as archived, none of
 * them can be used and their boxes read as plain text; links still work. */
export function RecordForms({
  closed,
  children,
}: {
  closed: boolean;
  children: ReactNode;
}) {
  return (
    <ReadOnlyFields value={closed}>
      <fieldset className="adm-forms" disabled={closed}>
        {children}
      </fieldset>
    </ReadOnlyFields>
  );
}

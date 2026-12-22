"use client";

import { useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button, ReadOnlyFields } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { PageHeader, StatusMark } from "./shell";
import { leaveSafely, useHasUnsaved } from "./unsaved-changes";
import { useWork } from "./use-work";

/** The records whose PDF cannot be made while they are archived. */
const PRINTED = new Set(["quote", "invoice", "packing slip"]);

/** For a record that somebody else closed while it was being changed: its page
 * shows what is saved, so this says where the typing went. */
export const HIDDEN_EDITS =
  " What you typed is not saved. It comes back here once this is open again, unless you leave this page.";

/**
 * The header of one record: its status beside the title, and the button that
 * puts it away or brings it back. Nothing is deleted (convex/lib/archive.ts),
 * so it asks first only when typing would be lost: pressing the same button
 * again undoes the rest.
 */
export function RecordHeader({
  token,
  record,
  noun,
  archived,
  canArchive,
  status,
  answers,
  onDiscard,
  ...header
}: {
  token: string;
  record: FunctionArgs<typeof api.archive.set>["record"];
  /** "quote", "packing slip" */
  noun: string;
  archived: boolean;
  canArchive: boolean;
  status?: ReactNode;
  /** A new value drops what the last press said: a new status can be the answer
   * to why the record could not be archived. */
  answers?: string;
  /** Drops what was typed and not saved, once the record is archived. Left out
   * where the page has no boxes to type in. */
  onDiscard?: () => void;
} & Omit<ComponentProps<typeof PageHeader>, "aside">) {
  const set = useMutation(api.archive.set);
  const { busy, error, setError, run } = useWork();
  // Not while this button archives it: that drops them.
  const hidesEdits = useHasUnsaved() && !busy;

  /** Brought back while on screen, by anyone, so it says so where it said
   * "archived". */
  const [restored, setRestored] = useState(false);
  const [last, setLast] = useState({ archived, answers });
  if (last.archived !== archived || last.answers !== answers) {
    setLast({ archived, answers });
    setError("");
    if (last.archived !== archived) setRestored(last.archived);
  }

  const press = async () => {
    setRestored(false);
    await run(
      async () => {
        await set({ token, record, archived: !archived });
        if (!archived) onDiscard?.();
      },
      `The ${noun} was not ${archived ? "restored" : "archived"}. Try again.`,
    );
  };
  // Restoring keeps what was typed, so only archiving asks about it.
  const pressSafely = () =>
    archived
      ? void press()
      : leaveSafely(() => void press(), {
          words: {
            text: `This ${noun} has changes that are not saved. Archive it without them?`,
            yes: "Archive without saving",
          },
        });
  const wayBack = !canArchive
    ? "Ask someone who can edit it to restore it."
    : PRINTED.has(noun)
      ? "To change it or download its PDF, press Restore."
      : "To change it, press Restore.";

  return (
    <>
      <PageHeader
        {...header}
        aside={
          status || canArchive || archived ? (
            <>
              {archived ? <StatusMark status="archived" /> : status}
              {canArchive ? (
                <Button
                  // A new button each way. When somebody else turns it round,
                  // one that kept the focus would undo that on the next Enter.
                  key={archived ? "restore" : "archive"}
                  variant="secondary"
                  size="sm"
                  ariaBusy={busy}
                  onClick={pressSafely}
                >
                  {archived ? "Restore" : "Archive"}
                </Button>
              ) : null}
            </>
          ) : null
        }
      />
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
      <ClosedNotice closed={archived}>
        {archived
          ? `This ${noun} is archived. It is off the lists and totals. ${wayBack}${hidesEdits ? HIDDEN_EDITS : ""}`
          : restored
            ? `This ${noun} is restored.`
            : null}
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

/** Says why a record can't be changed, or that it can be again. When somebody
 * else did that, the box being typed in turns into text and the focus is lost,
 * so it goes here. Always on the page, so a screen reader hears it change. */
export function ClosedNotice({
  closed,
  children,
}: {
  closed: boolean;
  children: ReactNode;
}) {
  const notice = useRef<HTMLParagraphElement>(null);
  const was = useRef(closed);
  useEffect(() => {
    if (was.current === closed) return;
    was.current = closed;
    // A browser lets go of a hidden or disabled control only when it next
    // draws the page, so until then it still counts as focused.
    const at = document.activeElement;
    if (
      at === document.body ||
      at?.matches(":disabled") ||
      at?.closest("[hidden]")
    )
      notice.current?.focus();
  }, [closed]);
  return (
    <p
      className={
        closed
          ? "adm-archived"
          : children
            ? "admin-note adm-reopened"
            : "admin-sr-only"
      }
      role="status"
      ref={notice}
      tabIndex={-1}
    >
      {children}
    </p>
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

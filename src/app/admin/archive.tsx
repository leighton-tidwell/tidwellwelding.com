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
import { leaveSafely } from "./unsaved-changes";
import { useWork } from "./use-work";

/** The records whose PDF cannot be made while they are archived. */
const PRINTED = new Set(["quote", "invoice", "packing slip"]);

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
  /** Drops what was typed and not saved, once the record is archived. Left out
   * where the page has no boxes to type in. */
  onDiscard?: () => void;
} & Omit<ComponentProps<typeof PageHeader>, "aside">) {
  const set = useMutation(api.archive.set);
  const { busy, error, run } = useWork();

  /** Brought back from this screen, so it says so where it said "archived". */
  const [restored, setRestored] = useState(false);

  // When somebody else archives it, the box being typed in turns into text and
  // the focus is lost, so it goes to the notice that says what happened.
  const notice = useRef<HTMLParagraphElement>(null);
  const was = useRef(archived);
  useEffect(() => {
    if (was.current === archived) return;
    was.current = archived;
    if (document.activeElement === document.body) notice.current?.focus();
  }, [archived]);

  const press = async () => {
    setRestored(false);
    const done = await run(
      () => set({ token, record, archived: !archived }),
      `The ${noun} was not ${archived ? "restored" : "archived"}. Try again.`,
    );
    if (!done) return;
    if (archived) setRestored(true);
    else onDiscard?.();
  };
  const pressSafely = () =>
    leaveSafely(() => void press(), {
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
      {/* Always there, so a screen reader hears it change. */}
      <p
        className={
          archived ? "adm-archived" : restored ? "admin-note" : "admin-sr-only"
        }
        role="status"
        ref={notice}
        tabIndex={-1}
      >
        {archived
          ? `This ${noun} is archived. It is off the lists and totals. ${wayBack}`
          : restored
            ? `This ${noun} is restored.`
            : null}
      </p>
    </>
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

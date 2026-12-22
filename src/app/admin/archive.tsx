"use client";

import { useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { ask } from "./ask";
import { PageHeader } from "./shell";
import { hasUnsaved } from "./unsaved-changes";
import { useWork } from "./use-work";

/**
 * The header of one record: its status beside the title, and the button that
 * puts it away or brings it back. Nothing is deleted (convex/lib/archive.ts),
 * so it does not ask first: pressing the same button again undoes it.
 */
export function RecordHeader({
  token,
  record,
  noun,
  archived,
  canArchive,
  status,
  ...header
}: {
  token: string;
  record: FunctionArgs<typeof api.archive.set>["record"];
  /** "quote", "packing slip" */
  noun: string;
  archived: boolean;
  canArchive: boolean;
  status?: ReactNode;
} & Omit<ComponentProps<typeof PageHeader>, "aside">) {
  const set = useMutation(api.archive.set);
  const { busy, error, run } = useWork();

  const press = () => {
    if (!archived && hasUnsaved()) {
      ask({
        text: `This ${noun} has changes that are not saved. Save them first, or leave without them, then archive it.`,
        yes: "OK",
      });
      return;
    }
    void run(
      () => set({ token, record, archived: !archived }),
      `The ${noun} was not ${archived ? "restored" : "archived"}. Try again.`,
    );
  };

  return (
    <>
      <PageHeader
        {...header}
        aside={
          status || canArchive ? (
            <>
              {status}
              {canArchive ? (
                <Button
                  variant="secondary"
                  size="sm"
                  ariaBusy={busy}
                  onClick={press}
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
      <p className={archived ? "adm-archived" : "admin-sr-only"} role="status">
        {archived
          ? `This ${noun} is archived. It is off the lists and totals, and cannot be changed until it is restored.`
          : null}
      </p>
    </>
  );
}

/** Holds the forms of a record. None of them can be used while it is archived;
 * links still work. */
export function RecordForms({
  archived,
  children,
}: {
  archived: boolean;
  children: ReactNode;
}) {
  return (
    <fieldset className="adm-forms" disabled={archived}>
      {children}
    </fieldset>
  );
}

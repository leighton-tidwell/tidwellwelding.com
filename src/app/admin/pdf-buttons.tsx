"use client";

import { Button, Icon } from "@/components/ds";
import type { usePdf } from "./use-pdf";
import { buttonState } from "./use-work";

const Spinner = () => <span className="admin-spinner" aria-hidden="true" />;

/** Open and Download, for one PDF. */
export function PdfButtons({
  pdf,
  wait = false,
}: {
  pdf: ReturnType<typeof usePdf>;
  /** Something else on the page has to finish first. */
  wait?: boolean;
}) {
  const { doing } = pdf;
  const working = wait || doing !== null;
  // Such a button still gets the press, so that it can keep the focus.
  const unlessWaiting = (send: () => void) => () => {
    if (!wait) send();
  };
  return (
    <div className="ob-paper__buttons">
      <Button
        variant="secondary"
        onClick={unlessWaiting(pdf.open)}
        iconLeft={doing === "open" ? <Spinner /> : <Icon name="eye" />}
        {...buttonState("open", { doing, working })}
      >
        Open
      </Button>
      <Button
        variant="secondary"
        onClick={unlessWaiting(pdf.download)}
        iconLeft={doing === "download" ? <Spinner /> : <Icon name="download" />}
        {...buttonState("download", { doing, working })}
      >
        Download
      </Button>
    </div>
  );
}

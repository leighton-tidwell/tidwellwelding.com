"use client";

import { Button, Icon } from "@/components/ds";
import type { usePdf } from "./use-pdf";
import { buttonState } from "./use-work";

const Spinner = () => <span className="admin-spinner" aria-hidden="true" />;

/** Open and Download, for one PDF. */
export function PdfButtons({ pdf }: { pdf: ReturnType<typeof usePdf> }) {
  const { doing } = pdf;
  const working = doing !== null;
  return (
    <div className="ob-paper__buttons">
      <Button
        variant="secondary"
        onClick={pdf.open}
        iconLeft={doing === "open" ? <Spinner /> : <Icon name="eye" />}
        {...buttonState("open", { doing, working })}
      >
        Open
      </Button>
      <Button
        variant="secondary"
        onClick={pdf.download}
        iconLeft={doing === "download" ? <Spinner /> : <Icon name="download" />}
        {...buttonState("download", { doing, working })}
      >
        Download
      </Button>
    </div>
  );
}

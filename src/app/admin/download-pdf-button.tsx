"use client";

import { useCallback, useRef, useState } from "react";
import { Button, Icon } from "@/components/ds";
import { failureText } from "./failure-text";

export type DownloadPdfButtonProps = {
  /** Resolves with the file: the bytes of a PDF the server built, or a stored
   * file as it is. */
  generate: () => Promise<ArrayBuffer | Blob>;
  /** Filename the browser should save as, e.g. "TSWS-091426.pdf". */
  filename: string;
  label?: string;
  /** Read out after the label, to tell several buttons on one screen apart. */
  what?: string;
  /**
   * Runs first. Return false to stop before any work starts, when the form
   * still has a problem and is already showing it.
   */
  before?: () => boolean;
  /** Whether other work, such as a save, has to end first. */
  busy?: boolean;
};

type Phase = "idle" | "working" | "ready" | "failed";

/**
 * Generating an invoice PDF is a server round trip that takes a moment. Without
 * a busy state an impatient triple-tap fires three generations and three
 * downloads, so the in-flight guard here is a correctness feature, not polish:
 * the ref blocks re-entry synchronously, before React has re-rendered.
 */
export default function DownloadPdfButton({
  generate,
  filename,
  label = "Download PDF",
  what,
  before,
  busy = false,
}: DownloadPdfButtonProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [problem, setProblem] = useState("");
  const inFlight = useRef(false);

  const handleClick = useCallback(async () => {
    if (inFlight.current || busy) return;
    if (before && !before()) {
      // The form says what is wrong; an old failure note would only confuse.
      setPhase("idle");
      return;
    }
    inFlight.current = true;
    setPhase("working");

    try {
      const made = await generate();
      const file =
        made instanceof Blob
          ? made
          : new Blob([made], { type: "application/pdf" });
      const blobUrl = URL.createObjectURL(file);

      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = filename;
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();

      // Release the object URL once the download has been handed off.
      setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000);

      setPhase("ready");
    } catch (err) {
      // The save that runs first can be refused, with a reason to read.
      setProblem(
        failureText(
          err,
          "We could not build that PDF. Check your connection and try again.",
        ),
      );
      setPhase("failed");
    } finally {
      inFlight.current = false;
    }
  }, [generate, filename, before, busy]);

  const working = phase === "working";

  return (
    <div className="admin-download">
      <Button onClick={handleClick} ariaBusy={working || busy}>
        {working ? (
          <>
            <span className="admin-spinner" aria-hidden="true" /> Building the
            PDF…
          </>
        ) : (
          <>
            <Icon name="file-text" /> {label}
            {what ? (
              <>
                {" "}
                <span className="admin-sr-only">{what}</span>
              </>
            ) : null}
          </>
        )}
      </Button>

      {/* Progress for screen readers. Polite so it never interrupts typing. */}
      <span role="status" aria-live="polite" className="admin-sr-only">
        {phase === "working" ? "Building the PDF" : null}
        {phase === "ready" ? "Your PDF is ready and downloading" : null}
      </span>

      {phase === "failed" ? (
        <p role="alert" className="admin-gate__error">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

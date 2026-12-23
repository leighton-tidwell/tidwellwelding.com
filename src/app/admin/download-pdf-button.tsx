"use client";

import { useCallback, useRef, useState } from "react";
import { Button, Icon } from "@/components/ds";
import { failureText } from "./failure-text";
import { useFailureInView } from "./focus";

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
  /** Whether other work, such as a save, has to end first. A press says so. */
  busy?: boolean;
  /** Nothing on the page is waiting to be saved. */
  saved?: boolean;
  /** What the page says about somebody else's changes, which can move the
   * reason a save failed. */
  notes?: string | null;
};

type Phase = "idle" | "waiting" | "working" | "ready" | "failed";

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
  saved = false,
  notes,
}: DownloadPdfButtonProps) {
  // A stored file can be a photo.
  const isPdf = /\.pdf$/i.test(filename);
  const [phase, setPhase] = useState<Phase>("idle");
  const [problem, setProblem] = useState("");
  const inFlight = useRef(false);
  // With the button at the top, so that what the page says below it shows too.
  const box = useFailureInView<HTMLDivElement>(
    phase === "failed" ? problem : "",
    notes ?? "",
    "start",
  );
  // Another button was pressed since, so the old failure is no news.
  const [wasBusy, setWasBusy] = useState(busy);
  if (busy !== wasBusy) {
    setWasBusy(busy);
    if (busy && phase === "failed") setPhase("idle");
  }
  // So is why its save was refused, once nothing is left to save.
  const [wasSaved, setWasSaved] = useState(saved);
  if (saved !== wasSaved) {
    setWasSaved(saved);
    if (saved && phase === "failed") setPhase("idle");
  }

  const handleClick = useCallback(async () => {
    if (inFlight.current) return;
    if (busy) {
      setPhase("waiting");
      return;
    }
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
          `We could not ${isPdf ? "build that PDF" : "get that file"}. Check your connection and try again.`,
        ),
      );
      setPhase("failed");
    } finally {
      inFlight.current = false;
    }
  }, [generate, filename, isPdf, before, busy]);

  const working = phase === "working";
  const doing = isPdf ? "Building the PDF" : "Getting the file";
  const waiting = phase === "waiting";

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for boxes, and this holds a button and messages
    <div
      className="admin-download"
      ref={box}
      role="group"
      aria-label={
        what ? `About the download of ${what}` : "About this download"
      }
    >
      <Button
        onClick={handleClick}
        ariaBusy={working}
        ariaDisabled={busy && !working}
      >
        {working ? (
          <>
            <span className="admin-spinner" aria-hidden="true" /> {doing}…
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

      <div role="status" className="admin-live">
        {/* The button shows these two, so they are for screen readers only. */}
        {working ? <span className="admin-sr-only">{doing}</span> : null}
        {phase === "ready" ? (
          <span className="admin-sr-only">
            Your {isPdf ? "PDF" : "file"} is ready and downloading
          </span>
        ) : null}
        {waiting ? (
          <p className="admin-note">
            {busy
              ? `Wait for the current change to finish, then press ${label} again.`
              : `Press ${label} again.`}
          </p>
        ) : null}
      </div>

      {phase === "failed" ? (
        <p role="alert" className="admin-gate__error">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

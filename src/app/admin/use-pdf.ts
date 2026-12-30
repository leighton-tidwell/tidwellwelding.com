"use client";

import { useEffect, useRef, useState } from "react";
import { failureText } from "./failure-text";

type How = "open" | "download";

/** Why a PDF isn't there. */
export type PdfFault = { title: string; help?: string };

const HELP = "Check the connection, then try again.";
const FAILED: Record<How, PdfFault> = {
  open: { title: "This PDF didn't open.", help: HELP },
  download: { title: "This PDF didn't download.", help: HELP },
};

/** A title can hold what a file's name can't. */
const fileName = (title: string) =>
  `${title.replace(/[\\/:*?"<>|\s]+/g, " ").trim()}.pdf`;

function save(address: string, name: string) {
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}

/**
 * Opens a PDF in a new tab, or downloads it. Each press asks the server for the
 * file again. Its address works in this browser only, and ends when the next
 * file comes or the page closes. `onSent` runs once the file is on its way to the
 * person, not when the tab was blocked or closed first. `get` gives null when
 * there is no file yet, and says so on the page itself.
 */
export function usePdf<T extends { file: ArrayBuffer; fileName?: string }>(
  get: () => Promise<T | null>,
  {
    title,
    failed = FAILED,
    onSent,
  }: {
    /** Names the download, unless the file comes with a name. */
    title: string;
    /** What to say when the server gave no reason. */
    failed?: Record<How, PdfFault>;
    onSent?: (got: T) => void;
  },
) {
  const [doing, setDoing] = useState<How | null>(null);
  const [fault, setFault] = useState<PdfFault | null>(null);
  const running = useRef(false);
  const onPage = useRef(false);
  const address = useRef("");

  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
      URL.revokeObjectURL(address.current);
    };
  }, []);

  async function run(how: How) {
    if (running.current) return;
    // Before anything is waited for: later, the browser would block it.
    const tab = how === "open" ? window.open("", "_blank") : null;
    if (how === "open" && !tab) {
      setFault({
        title:
          "Your browser blocked the new tab. Press Open again, or use Download.",
      });
      return;
    }
    running.current = true;
    setDoing(how);
    setFault(null);
    try {
      const got = await get();
      if (!got || !onPage.current) tab?.close();
      if (!got || !onPage.current || tab?.closed) return;
      URL.revokeObjectURL(address.current);
      address.current = URL.createObjectURL(
        new Blob([got.file], { type: "application/pdf" }),
      );
      if (tab) tab.location.href = address.current;
      else save(address.current, got.fileName ?? fileName(title));
      onSent?.(got);
    } catch (err) {
      tab?.close();
      const reason = failureText(err, "");
      setFault(reason ? { title: reason } : failed[how]);
    } finally {
      running.current = false;
      setDoing(null);
    }
  }

  return {
    doing,
    fault,
    /** For when the page has something newer to say than why it failed. */
    dropFault: () => setFault(null),
    open: () => run("open"),
    download: () => run("download"),
  };
}

"use client";

import { useEffect, useRef, useState } from "react";
import { failureText } from "./failure-text";

/** How long a tab has to read its file after this screen is gone. */
const KEPT_MS = 60_000;

/** Opens a PDF in a new tab, one at a time. `get` gives the file, or null when there
 * is none yet. The tab opens before `get` runs: a browser lets a page open one only
 * in the press itself. So a blocked tab never asks for the file. A file that comes after
 * this screen is gone gets no address, and its tab closes. */
export function useOpenPdf() {
  const running = useRef(false);
  const onPage = useRef(false);
  const addresses = useRef<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
      const old = addresses.current;
      addresses.current = [];
      setTimeout(
        () => old.forEach((at) => void URL.revokeObjectURL(at)),
        KEPT_MS,
      );
    };
  }, []);

  const open = async (
    get: () => Promise<ArrayBuffer | null>,
    words: { blocked: string; notYet: string; failed: string },
  ) => {
    if (running.current) return;
    setProblem("");
    const tab = window.open("", "_blank");
    if (!tab) {
      setProblem(words.blocked);
      return;
    }
    // Not with "noopener": the browser then gives no tab to put the file in.
    tab.opener = null;
    running.current = true;
    setBusy(true);
    try {
      const file = await get();
      if (!onPage.current) {
        tab.close();
      } else if (file) {
        const at = URL.createObjectURL(
          new Blob([file], { type: "application/pdf" }),
        );
        addresses.current.push(at);
        tab.location.href = at;
      } else {
        tab.close();
        setProblem(words.notYet);
      }
    } catch (err) {
      tab.close();
      setProblem(failureText(err, words.failed));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return { open, busy, problem };
}

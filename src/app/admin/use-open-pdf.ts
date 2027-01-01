"use client";

import { useEffect, useRef, useState } from "react";
import { failureText } from "./failure-text";

/** How long a tab has to read its file after this screen is gone. */
const KEPT_MS = 60_000;

type Get = () => Promise<ArrayBuffer | null>;

/** Opens a PDF in a new tab, or saves it, one at a time. `get` gives the file, or null
 * when there is none yet. The tab opens before `get` runs: a browser lets a page open
 * one only in the press itself. So a blocked tab never asks for the file. A file that
 * comes after this screen is gone gets no address: its tab closes, nothing is saved. */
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

  /** True when the file is there and `use` has its address. */
  const fetchFile = async (
    get: Get,
    words: { notYet: string; failed: string },
    use: (address: string) => void,
    giveUp?: () => void,
  ) => {
    running.current = true;
    setBusy(true);
    try {
      const file = await get();
      if (file && onPage.current) {
        const at = URL.createObjectURL(
          new Blob([file], { type: "application/pdf" }),
        );
        addresses.current.push(at);
        use(at);
        return true;
      }
      giveUp?.();
      setProblem(words.notYet);
    } catch (err) {
      giveUp?.();
      setProblem(failureText(err, words.failed));
    } finally {
      running.current = false;
      setBusy(false);
    }
    return false;
  };

  const open = async (
    get: Get,
    words: { blocked: string; notYet: string; failed: string },
  ): Promise<"opened" | "blocked" | "failed"> => {
    if (running.current) return "failed";
    setProblem("");
    const tab = window.open("", "_blank");
    if (!tab) {
      setProblem(words.blocked);
      return "blocked";
    }
    // Not with "noopener": the browser then gives no tab to put the file in.
    tab.opener = null;
    const opened = await fetchFile(
      get,
      words,
      (at) => {
        tab.location.href = at;
      },
      () => tab.close(),
    );
    return opened ? "opened" : "failed";
  };

  const download = async (
    get: Get,
    words: { name: string; notYet: string; failed: string },
  ): Promise<boolean> => {
    if (running.current) return false;
    setProblem("");
    return fetchFile(get, words, (at) => {
      const link = document.createElement("a");
      link.href = at;
      link.download = words.name;
      link.click();
    });
  };

  return { open, download, busy, problem };
}

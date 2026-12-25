import { useEffect } from "react";
import { NAME } from "@/lib/business";

let wanted: string | undefined;

/** Names the browser tab after what is on screen. */
export function nameTab(first: string | null | undefined) {
  document.title = first ? `${first} | ${NAME}` : NAME;
  // As the browser gives it back, with double spaces closed up. Compared as
  // typed, it would never match, and be set again without end.
  wanted = document.title;
}

/** Keeps that name. Back from another page can make Next fetch this one again,
 * and the page's own title, "Admin", would replace the screen's when it arrives. */
export function useKeepTabName() {
  useEffect(() => {
    const observer = new MutationObserver(() => {
      if (wanted && document.title !== wanted) document.title = wanted;
    });
    observer.observe(document.head, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, []);
}

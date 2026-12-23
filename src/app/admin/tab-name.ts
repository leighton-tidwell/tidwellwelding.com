import { useEffect } from "react";
import { NAME } from "@/lib/business";

let wanted: string | undefined;

/** Names the browser tab after what is on screen. */
export function nameTab(first: string | null | undefined) {
  wanted = first ? `${first} | ${NAME}` : NAME;
  document.title = wanted;
}

/** Keeps that name. After a reload, Back makes Next fetch the page again, and
 * the page's own title, "Admin", would replace the screen's when it arrives. */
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

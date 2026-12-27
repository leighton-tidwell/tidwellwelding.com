"use client";

import { useEffect, useState } from "react";
import { focusScreenHeading } from "./focus";
import type { View } from "./links";
import { losesReason } from "./reason-form";
import { losesEdits } from "./unsaved-changes";

/** Said when a new task closes the rest of the console. */
export const lockedWords = ({
  silent,
  lost,
}: {
  silent: boolean;
  lost: boolean;
}) =>
  [
    "You have a new required task.",
    !silent && "Finish it and the rest of the admin opens again.",
    lost && "What you were typing was not saved.",
  ]
    .filter(Boolean)
    .join(" ");

/**
 * How `locked` last changed while the person was in the console, until they
 * leave the screen it happened on. Null when it didn't, also after a reload.
 * `silent`: the screen they were on is still there, so the change is only for a
 * screen reader. Not so when the last change was on this screen too: the page
 * that said they were done goes away then.
 */
export function useLockChange(
  locked: boolean,
  visit: number,
  on: View["name"] | undefined,
) {
  const [before, setBefore] = useState(locked);
  const [change, setChange] = useState<{
    visit: number;
    silent: boolean;
    /** Something typed went with the screen. */
    lost: boolean;
    /** The focus was in what goes with the lock, or comes back without it. */
    hadFocus: boolean;
  } | null>(null);
  // In the same draw, while the old screen and its edits are still there.
  if (before !== locked) {
    const onTasks = on === "tasks" || on === "task";
    setBefore(locked);
    setChange({
      visit,
      silent: onTasks && change?.visit !== visit,
      lost: !onTasks && (losesEdits() || losesReason()),
      hadFocus:
        document.activeElement?.closest(".adm-side, .locked-clock") != null,
    });
  }
  useEffect(() => {
    if (change?.hadFocus) focusScreenHeading();
  }, [change]);
  return change?.visit === visit ? change : null;
}

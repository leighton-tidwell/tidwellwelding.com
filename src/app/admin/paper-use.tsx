"use client";

import { useMutation } from "convex/react";
import { useState } from "react";
import { Button } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { useAskHere } from "./ask";
import { notInUse } from "./paper";
import type { PaperProps } from "./paper-common";
import { useWork } from "./use-work";

/** Stops a document being given to anyone new, or lets it be given again. The server
 * says which of the two this account can do. */
export function UseIt({ token, paper, onDid }: PaperProps) {
  const stop = useMutation(api.onboarding.retireTask);
  const bringBack = useMutation(api.onboarding.unretireTask);
  const askHere = useAskHere();
  const { busy, error, run } = useWork();
  const { taskId, title, editionLabel, change } = paper;
  /** What the error is about. Somebody else may have done it since. */
  const [tried, setTried] = useState(change);
  if (!change) return null;

  const { send, fallback, ...question } =
    change === "stop"
      ? {
          text: `Stop using "${title}"?`,
          more: "It comes off nobody's list by itself. People who have it open keep it. It can't be given to anyone new.",
          yes: "Stop using it",
          no: "Keep it",
          send: stop,
          fallback: "It is still in use. Try again.",
        }
      : {
          text: `Use "${title}" again?`,
          more: `This gives it to nobody by itself. Its last edition, ${editionLabel}, can be given to people again from now on.`,
          yes: "Bring it back",
          no: "Not now",
          send: bringBack,
          fallback: "It is still not in use. Try again.",
        };
  const onYes = async () => {
    setTried(change);
    if (!(await run(() => send({ token, taskId }), fallback))) return;
    onDid({
      taskId,
      says: (now) => {
        if (now.active === (change === "stop")) return null;
        return now.active
          ? { icon: "circle-check", title: "It is in use again." }
          : notInUse(now);
      },
    });
  };
  return (
    <>
      <div className="admin-actions">
        <Button
          variant="secondary"
          harmless
          ariaBusy={busy}
          onClick={() => (busy ? undefined : askHere({ ...question, onYes }))}
        >
          {question.yes}
        </Button>
      </div>
      {error && tried === change ? (
        <div className="admin-gate__error" role="alert">
          {error}
        </div>
      ) : null}
    </>
  );
}

"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { recheckQuestions, useAskHere } from "./ask";
import { editionDayOf } from "./figures";
import { About } from "./paper";
import { useHere } from "./paper-common";
import { PaperFiles, useLook } from "./paper-files";
import { PublishIt, type PublishProps } from "./paper-publish";
import { LoadingState, PageHeader, RecordGone } from "./shell";
import { useWork } from "./use-work";

export type DraftProps = Pick<
  PublishProps,
  "token" | "back" | "onPublished"
> & {
  /** Opens the page to change its words or its file. Only for the accounts that
   * run signing. */
  onChange?: () => void;
  /** It can't be shown here any more, and why. */
  onGone: (why: string) => void;
};

/** One document that was loaded and waits to be published. */
export function PaperDraft({ id, ...props }: DraftProps & { id: string }) {
  const { token, back } = props;
  const drafts = useQuery(api.paperLook.loaded, { token });
  /** Once it is published it is not in that list, and the answer may come later. */
  const [sent, setSent] = useState<Draft | null>(null);
  const draft = drafts?.find(({ sha256 }) => sha256 === id) ?? sent;
  const wasHere = useRef(false);
  if (draft) {
    wasHere.current = true;
    return (
      <DraftPage
        {...props}
        draft={draft}
        onSent={(on) => setSent(on ? draft : null)}
      />
    );
  }
  if (!drafts) return <LoadingState rows={5} />;
  return <RecordGone noun="document" back={back} wasHere={wasHere.current} />;
}

type Draft = FunctionReturnType<typeof api.paperLook.loaded>[number];

type PageProps = DraftProps & Pick<PublishProps, "draft" | "onSent">;

function DraftPage(props: PageProps) {
  const { token, draft, back, onChange } = props;
  const { sha256, pages, words } = draft;
  const look = useLook(token, sha256, true);
  const editionDate = editionDayOf(words.editionDate);
  /** No answer came, so the page can't say that it isn't published. */
  const [unanswered, setUnanswered] = useState(false);
  return (
    <>
      <PageHeader
        title={words.title}
        meta={unanswered ? undefined : "Not published yet"}
        back={back}
      />
      <div className="adm-paper adm-stack">
        <About paper={{ ...words, pages, editionDate }}>
          {onChange && !unanswered ? (
            <ChangeIt {...props} onChange={onChange} />
          ) : null}
        </About>
        <PaperFiles title={words.title} look={look} />
        <PublishIt
          {...props}
          look={look}
          onUnanswered={() => setUnanswered(true)}
        />
      </div>
    </>
  );
}

/** What can still be done with it while nobody has it. */
function ChangeIt({
  token,
  draft: { sha256, words, wordsSha256 },
  onSent,
  onChange,
  onGone,
}: PageProps & { onChange: () => void }) {
  const throwAway = useMutation(api.paperUpload.throwAway);
  const askHere = useAskHere();
  const here = useHere();
  const { busy, error, run } = useWork();
  const [isOther, setIsOther] = useState(false);
  const now = useRef(wordsSha256);
  useEffect(() => {
    now.current = wordsSha256;
    // A yes was for the words that were there when it was asked.
    recheckQuestions();
  }, [wordsSha256]);

  const send = async () => {
    let result = "";
    setIsOther(false);
    // It leaves the list before the answer is here.
    onSent(true);
    const isDone = await run(async () => {
      ({ result } = await throwAway({ token, sha256, wordsSha256 }));
    }, "We didn't get an answer. Look at the list before you try again.");
    if (!isDone || result === "changed") {
      onSent(false);
      setIsOther(isDone);
    } else if (here.current)
      onGone(
        result === "published"
          ? `${words.title} is published already, so it can't be thrown away.`
          : `${words.title} is gone.`,
      );
  };
  const press = () => {
    if (busy) return;
    askHere({
      text: `Throw away ${words.title}?`,
      more: "Nobody has it. The file and what you typed are gone for good.",
      yes: "Throw it away",
      no: "Keep it",
      onYes: send,
      holds: () => now.current === wordsSha256,
    });
  };

  return (
    <>
      <div className="admin-actions">
        <Button
          variant="secondary"
          onClick={() => (busy ? undefined : onChange())}
          harmless
        >
          Change the words
        </Button>
        <Button variant="secondary" ariaBusy={busy} onClick={press}>
          Throw it away
        </Button>
      </div>
      {isOther || error ? (
        <div className="admin-gate__error" role="alert">
          {error ||
            "This document was changed meanwhile, so it wasn't thrown away. Look at it before you try again."}
        </div>
      ) : null}
    </>
  );
}

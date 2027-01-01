"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { editionDayOf } from "./figures";
import { About } from "./paper";
import { PaperFiles, useLook } from "./paper-files";
import { PublishIt, type PublishProps } from "./paper-publish";
import { LoadingState, PageHeader, RecordGone } from "./shell";

type DraftProps = Pick<PublishProps, "token" | "back" | "onPublished">;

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

function DraftPage(props: Omit<PublishProps, "look" | "onUnanswered">) {
  const { token, draft, back } = props;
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
          <p className="admin-note">
            You can't change these here. If anything is wrong, don't publish it.
            Tell whoever looks after the site.
          </p>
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

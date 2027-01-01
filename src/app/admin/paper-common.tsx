"use client";

import { type ComponentProps, type ReactNode, useEffect, useRef } from "react";
import { Button } from "@/components/ds";
import { focusScreenHeading, useFocusOnOpen } from "./focus";
import { Note } from "./note";
import type { Paper } from "./paper";

export type NoteProps = ComponentProps<typeof Note>;

/** What they did last with one document, and what there is to say about it for as long
 * as that holds. */
export type Did = {
  taskId: Paper["taskId"];
  says: (paper: Paper) => NoteProps | null;
};

/** What a part of the page of a published document gets when something can be done
 * in it. */
export type PaperProps = {
  token: string;
  paper: Paper;
  /** Opens the people, for an account that may. */
  onOpenPeople?: () => void;
  onDid: (did: Did) => void;
};

/** The ID of somebody's name in "Who has it". It tells their buttons from the same ones
 * of the others. */
export const nameId = (assignmentId: string) => `ob-name-${assignmentId}`;

export const NO_OWNER =
  "The owner's account isn't set for signing, or it isn't an active Owner account. Ask whoever looks after the site.";

/** Right after they did something, on top of the page. It takes the focus, as the
 * button they pressed may be gone. */
export function News(props: NoteProps) {
  const news = useRef<HTMLDivElement>(null);
  useEffect(() => news.current?.focus(), []);
  return (
    <div ref={news} role="status" tabIndex={-1}>
      <Note {...props} />
    </div>
  );
}

/** Whether this screen is still open, for when an answer comes late. */
export function useHere() {
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return here;
}

/** The button that was pressed is gone, so this is read instead. */
export function Refused({ children }: { children: ReactNode }) {
  return (
    <div
      ref={useFocusOnOpen<HTMLDivElement>()}
      tabIndex={-1}
      className="admin-gate__error"
      role="alert"
    >
      {children}
    </div>
  );
}

/** What they did is on the page by itself, once the answer to that is here. */
export function Unanswered({
  unknown,
  children,
  onAgain,
}: {
  /** What we can't tell. */
  unknown: string;
  children?: ReactNode;
  onAgain: () => void;
}) {
  return (
    <div
      ref={useFocusOnOpen<HTMLDivElement>()}
      tabIndex={-1}
      className="adm-stack"
    >
      <div className="admin-gate__error" role="alert">
        <strong>We didn't get an answer.</strong>
        <p>
          We can't tell if {unknown}. Look again before you do anything else.
        </p>
      </div>
      {children}
      <Again
        onClick={() => {
          onAgain();
          focusScreenHeading();
        }}
      />
    </div>
  );
}

export const Again = ({ onClick }: { onClick: () => void }) => (
  <div className="admin-actions admin-actions--flush">
    <Button variant="secondary" onClick={onClick}>
      Look again
    </Button>
  </div>
);

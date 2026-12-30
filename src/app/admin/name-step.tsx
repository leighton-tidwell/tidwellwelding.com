"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Icon, Input } from "@/components/ds";
import { ScreenLink } from "./links";
import { ACTS, nameFault, tidyName } from "./sign-paper";

export const TickMissing = ({ id, show }: { id: string; show: boolean }) =>
  show && (
    <p className="tsws-field__error" id={id} role="alert">
      Tick this to go on.
    </p>
  );

const focusOn = (field: HTMLElement | null) =>
  field?.querySelector("input")?.focus();

/** The statement to tick, and the person's name. */
export function NameStep({
  paper,
  ticked,
  onTick,
  name,
  onName,
  refusedName,
  onReview,
  onNoPaper,
  onProfile,
}: {
  /** Null until the file has come. */
  paper: { act: keyof typeof ACTS; statement: string } | null;
  ticked: boolean;
  onTick: (ticked: boolean) => void;
  name: string;
  onName: (name: string) => void;
  /** What the server said about this name, or "". */
  refusedName: string;
  onReview: () => void;
  onNoPaper: () => void;
  /** Where they can correct their name, if they can. */
  onProfile?: () => void;
}) {
  /** They pressed Review, so what is missing shows, and goes as they fix it. */
  const [tried, setTried] = useState(false);
  const [hadPaper] = useState(paper !== null);
  const tick = useRef<HTMLDivElement>(null);
  const nameBox = useRef<HTMLDivElement>(null);
  const refusedOnOpen = useRef(refusedName);
  useEffect(() => {
    if (refusedOnOpen.current) focusOn(nameBox.current);
  }, []);

  const fault = nameFault(tidyName(name));
  const review = () => {
    if (!paper) return onNoPaper();
    setTried(true);
    if (!ticked) focusOn(tick.current);
    else if (fault || refusedName) focusOn(nameBox.current);
    else onReview();
  };

  const act = paper && ACTS[paper.act];
  const tickMissing = tried && !ticked;
  return (
    <>
      <div className="admin-card ob-form">
        <p className="admin-sr-only" role="status">
          {paper && !hadPaper && "The statement is ready on this page."}
        </p>
        {act ? (
          // biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks, and its legend can't be this tag.
          <div className="ob-form" role="group" aria-labelledby="statement-act">
            <p
              className={`adm-tag ob-act ob-act--${paper.act}`}
              id="statement-act"
            >
              {act.tag}
            </p>
            <p className="ob-legal">{paper.statement}</p>
            <div ref={tick}>
              <Checkbox
                label={act.tick}
                describedBy={
                  [
                    tickMissing && "statement-missing",
                    paper.act === "received" && "statement-only",
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                checked={ticked}
                onChange={onTick}
              />
              <TickMissing id="statement-missing" show={tickMissing} />
              {paper.act === "received" && (
                <p className="tsws-field__hint" id="statement-only">
                  This does not say you agree with it.
                </p>
              )}
            </div>
          </div>
        ) : (
          <p>Press Open or Download. The statement you sign then shows here.</p>
        )}
        <div ref={nameBox}>
          <Input
            label="Type your full name"
            hint="Same as the name on your account."
            autoComplete="off"
            size="lg"
            value={name}
            onChange={onName}
            error={refusedName || (tried && fault)}
          />
        </div>
      </div>
      <div className="ob-buttons">
        <Button onClick={review} iconRight={<Icon name="arrow-right" />}>
          Review
        </Button>
        {onProfile && (
          <ScreenLink
            className="tsws-btn tsws-btn--quiet tsws-btn--md"
            to={{ name: "profile" }}
            onOpen={onProfile}
          >
            <span className="tsws-btn__label">
              My name is wrong, fix my profile
            </span>
          </ScreenLink>
        )}
      </div>
    </>
  );
}

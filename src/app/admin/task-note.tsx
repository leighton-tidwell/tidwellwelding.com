"use client";

import type { ReactNode } from "react";
import { Icon } from "@/components/ds";
import type { IconName } from "@/components/ds/icon";
import { useFocusOnOpen } from "./focus";

type Tone = "plain" | "good" | "problem";

const ICONS: Record<Tone, { name: IconName; color?: string }> = {
  plain: { name: "info" },
  good: { name: "circle-check", color: "var(--adm-ok)" },
  problem: { name: "triangle-alert", color: "var(--adm-danger)" },
};

type Props = {
  tone?: Tone;
  title: ReactNode;
  children?: ReactNode;
};

const Words = ({ tone = "plain", title, children }: Props) => (
  <>
    <Icon {...ICONS[tone]} className="ob-message__icon" />
    <div>
      <p className="ob-message__title">{title}</p>
      {children}
    </div>
  </>
);

/** A calm message box on the page of a required task. A problem is read out. */
export const TaskNote = (props: Props) => (
  <div
    className={`ob-message ob-message--${props.tone ?? "plain"}`}
    role={props.tone === "problem" ? "alert" : undefined}
  >
    <Words {...props} />
  </div>
);

/** One that takes the place of what the person was doing, and so the focus. With
 * `onElsewhere` it doesn't when they have gone on to something else, and says so. */
export function TaskNoteInPlace({
  onElsewhere,
  ...props
}: Props & { onElsewhere?: (elsewhere: true) => void }) {
  const box = useFocusOnOpen<HTMLDivElement>(onElsewhere);
  return (
    <div
      className={`ob-message ob-message--${props.tone ?? "plain"}`}
      ref={box}
      tabIndex={-1}
    >
      <Words {...props} />
    </div>
  );
}

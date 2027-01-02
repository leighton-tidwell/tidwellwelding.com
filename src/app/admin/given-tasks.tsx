"use client";

import type { ReactNode } from "react";
import type {
  GivenList,
  NotGiven,
} from "../../../convex/lib/onboardingGiveList";
import { listed } from "./clashes";
import { ScreenLink } from "./links";
import { Note } from "./note";
import { countOf } from "./shell";

type Given = Partial<GivenList>;

/** Undefined for somebody who can't open Onboarding. */
export type OpenOnboarding = (() => void) | undefined;

const WHY: Record<NotGiven["reason"], string> = {
  w9Off: "couldn't be given yet, because it isn't turned on.",
  notReady: "couldn't be given yet, because the video isn't ready.",
  videosOff: "couldn't be given yet, because videos can't be given yet.",
  notApproved: "couldn't be given yet, because it has to be approved again.",
  workType: "wasn't given, because it isn't for their work type.",
  notInUse: "wasn't given, because it is no longer in use.",
  withdrawn: "wasn't given, because it was withdrawn.",
};

function leftOutText(leftOut: NotGiven[]): string {
  const titles = leftOut.flatMap(({ title }) => title ?? []);
  // The server names every task but a video this viewer can't see.
  const hidden = leftOut.length - titles.length;
  const videos = hidden > 0 ? [countOf(hidden, "video")] : [];
  const names = listed.format([...titles, ...videos]);
  if (titles.length === 0) return `${names} couldn't be given yet.`;
  const [first, ...more] = leftOut;
  if (first && more.length === 0) {
    const name = first.reason === "w9Off" ? "The W-9" : names;
    return `${name} ${WHY[first.reason]}`;
  }
  return `${leftOut.length} tasks couldn't be given: ${names}.`;
}

/** Without a title, what was left out is all there is to say. */
function GivenNote({
  title,
  leftOut = [],
  onOpenOnboarding,
}: {
  title?: string;
  leftOut?: NotGiven[];
  onOpenOnboarding: OpenOnboarding;
}) {
  const missing = leftOut.length > 0 ? leftOutText(leftOut) : "";
  const link = missing && onOpenOnboarding && (
    <ScreenLink
      to={{ name: "onboarding", id: "not-given" }}
      onOpen={onOpenOnboarding}
    >
      See it in Onboarding
    </ScreenLink>
  );
  const more = title ? missing : "";
  return (
    <Note
      icon={title ? "circle-check" : "circle-alert"}
      title={title ?? missing}
    >
      {more || link ? (
        <p>
          {more} {link}
        </p>
      ) : null}
    </Note>
  );
}

/** What a new person got. `unsent` is said first when the invite's email isn't
 * known to have gone out. */
export function invitedNote(
  { given, notGiven }: Given,
  unsent: string | null,
  onOpenOnboarding: OpenOnboarding,
): ReactNode {
  const got =
    given === undefined
      ? null
      : given > 0
        ? `They got ${countOf(given, "task")}.`
        : notGiven?.length
          ? "They have no tasks yet."
          : "Their default list is empty, so they have no tasks.";
  if (unsent && !got) return unsent;
  return (
    <>
      {unsent}
      <GivenNote
        title={[!unsent && "Invite sent.", got].filter(Boolean).join(" ")}
        leftOut={notGiven}
        onOpenOnboarding={onOpenOnboarding}
      />
    </>
  );
}

/** What somebody who was here already got by a change. Null when there is
 * nothing to say. */
export function moreGivenNote(
  // Null when the change was none.
  answer: Given | null | undefined,
  onOpenOnboarding: OpenOnboarding,
): ReactNode {
  const { given, notGiven } = answer ?? {};
  if (!given && !notGiven?.length) return null;
  return (
    <GivenNote
      title={given ? `They got ${countOf(given, "more task")}.` : undefined}
      leftOut={notGiven}
      onOpenOnboarding={onOpenOnboarding}
    />
  );
}

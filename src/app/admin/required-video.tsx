"use client";

import { useRef } from "react";
import { Button, Icon } from "@/components/ds";
import type { Id } from "../../../convex/_generated/dataModel";
import { ErrorState } from "./shell";
import { useRequiredVideo } from "./use-required-video";

type Props = {
  token: string;
  assignmentId: Id<"onboardingAssignments">;
  title: string;
  /** Addresses, each undefined when there is none (yet). */
  files: { video?: string; cover?: string };
  /** Asks again for access to the files. */
  renew: () => Promise<void>;
};

/** The player for a video somebody has to watch. */
export function RequiredVideo(props: Props) {
  return <Player key={props.assignmentId} {...props} />;
}

function Player({ token, assignmentId, title, files, renew }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const { shown, player } = useRequiredVideo(video, { token, assignmentId });
  const { phase, paused, broken, renewing } = shown;
  const toStart = phase === null || phase === "ready";

  const tryAgain = () => {
    // Its own button goes away.
    box.current?.querySelector("button")?.focus();
    void player.current?.loadAgain(renew);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div
      className="adm-stack adm-required-video"
      ref={box}
      role="group"
      aria-label={`${title}, video`}
    >
      <div className="adm-video">
        {/* biome-ignore lint/a11y/useMediaCaption: captions are not passed in yet */}
        <video
          ref={video}
          src={files.video}
          poster={files.cover}
          preload="metadata"
          playsInline
          disablePictureInPicture
          disableRemotePlayback
        />
      </div>
      <Button
        block
        ariaDisabled={!phase || broken || renewing || !files.video}
        iconLeft={<Icon name={paused ? "play" : "pause"} />}
        onClick={() =>
          paused ? player.current?.play() : player.current?.pause()
        }
      >
        {paused ? (toStart ? "Start video" : "Play") : "Pause"}
      </Button>
      <div className="admin-live" role="status">
        {phase === "finished" && (
          <>
            <strong>Done. This one is finished.</strong>
            <p className="admin-note">You can watch it again any time.</p>
          </>
        )}
      </div>
      {broken && (
        <ErrorState title="This video didn't load." onRetry={tryAgain}>
          Check the connection, then try again.
        </ErrorState>
      )}
    </div>
  );
}

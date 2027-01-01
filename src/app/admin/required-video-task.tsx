"use client";

import type { FunctionReturnType } from "convex/server";
import { type ReactNode, useState } from "react";
import { Button, Icon } from "@/components/ds";
import type { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  focusScreenHeading,
  useFailureInView,
  useFocusPassedOn,
} from "./focus";
import { hrefOf } from "./links";
import { Note } from "./note";
import { Points, RequiredVideo, StartOnPicture } from "./required-video";
import { useResourceFiles } from "./resource-files";
import { ErrorState } from "./shell";
import { useWork } from "./use-work";

/** A call that can't reach the server waits for the connection, and says
 * nothing. */
const START_WAIT_MS = 10_000;

type Props = {
  token: string;
  task: FunctionReturnType<typeof api.onboarding.mine>["tasks"][number];
  /** `onboarding.start`. */
  start: (task: {
    token: string;
    assignmentId: Id<"onboardingAssignments">;
  }) => Promise<unknown>;
};

/** The page of a required video, below its title. */
export function RequiredVideoTask(props: Props) {
  return <VideoTask key={props.task.assignmentId} {...props} />;
}

/** The office can open a finished task again while somebody watches it. Then the
 * start view takes the place of this, and the focus goes to the heading. */
function Watching({ children }: { children: ReactNode }) {
  const box = useFocusPassedOn<HTMLDivElement>(focusScreenHeading);
  return (
    <div className="adm-stack" ref={box}>
      {children}
    </div>
  );
}

function VideoTask({ token, task, start }: Props) {
  const { assignmentId, title, state, seconds } = task;
  const files = useResourceFiles(token);
  const [started, setStarted] = useState(false);
  const { busy, error, run } = useWork();
  const refusal = useFailureInView<HTMLDivElement>(error);
  const done = state === "done";

  // Also while the task was just finished or closed: the player says so.
  if (started || done) {
    return (
      <Watching>
        <RequiredVideo
          token={token}
          assignmentId={assignmentId}
          title={title}
          files={{
            video: files.taskAddressOf(assignmentId, "file"),
            cover: files.taskAddressOf(assignmentId, "cover"),
          }}
          finishedSeconds={done ? seconds : null}
          renew={files.renew}
          failed={files.failed}
          pressed={started}
        />
        {done && (
          // The console reads the address when it loads, so this is a plain
          // link, and the target is what makes it one.
          <div className="adm-required-video">
            <Button
              variant="secondary"
              href={hrefOf({ name: "tasks" })}
              target="_self"
            >
              Back to your required tasks
            </Button>
          </div>
        )}
      </Watching>
    );
  }
  if (state !== "open") {
    return (
      <div role="status">
        <Note icon="circle-check" title="This task no longer has to be done." />
      </div>
    );
  }

  /** The server writes down which version they watch, and only then gives the
   * files of it. A second start changes nothing. */
  const onStart = async () => {
    const answered = await run(
      () =>
        Promise.race([
          start({ token, assignmentId }),
          new Promise((_, fail) => setTimeout(fail, START_WAIT_MS)),
        ]),
      "The video didn't start. Check the connection, then try again.",
    );
    if (answered) setStarted(true);
  };
  return (
    <div className="adm-split adm-split--alone adm-required-video">
      <div className="adm-split__main">
        <div className="ob-player">
          <div className="adm-video ob-player__picture">
            <StartOnPicture unready={busy} onClick={onStart} />
          </div>
        </div>
        <div className="ob-player__under">
          <Points />
          <Button
            block
            ariaBusy={busy}
            iconLeft={<Icon name="play" />}
            onClick={onStart}
          >
            Start video
          </Button>
        </div>
        {error && (
          <div ref={refusal}>
            <ErrorState title={error} />
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import { useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { ScreenBoundary } from "./shell";
import { useLocationPending, usePunchPending } from "./unsaved-changes";
import { usePunch } from "./use-punch";
import { useSlow } from "./use-slow";

const SLOW = <p>Not saved yet. Keep this page open.</p>;
const LOCATING = <p>Adding your location.</p>;

type ClockProps = {
  token: string;
  /** They were clocked in here, so they are told that they no longer are. */
  wasIn: boolean;
  onIn: () => void;
};

function Clock({ token, wasIn, onIn }: ClockProps) {
  const day = useQuery(api.timeClock.myDay, { token });
  const clockOut = useMutation(api.timeClock.clockOut);
  const switchTo = useMutation(api.timeClock.switchTo);
  const open = day?.open;
  // Which button the last punch came from.
  const [pressed, setPressed] = useState<"out" | "shop">();
  const isIn = Boolean(open);
  useEffect(() => {
    if (isIn) onIn();
  }, [isIn, onIn]);
  const punch = usePunch({
    token,
    now: open ? `${open.kind} ${open.since}` : "out",
    // The clock is on Time once the console is open again.
    place: "your required tasks or Time",
  });
  const { busy, status } = punch;

  const line = open
    ? {
        shop: "You're clocked in",
        job: "You're clocked in on a job",
        break: "You're on a break",
      }[open.kind]
    : day && wasIn
      ? "You're clocked out."
      : "";
  // Read out when it changes, unless it took the focus, which reads it too.
  const [said, setSaid] = useState("");
  const before = useRef("");
  useEffect(() => {
    const changed = before.current !== "" && before.current !== line;
    before.current = line;
    const read = document.activeElement === status.current;
    setSaid(changed && !read ? line : "");
  }, [line, status]);

  // Also for a punch from before this was on screen.
  if (!line && !punch.slow && !punch.locating) return null;
  return (
    <section className="admin-card locked-clock" aria-label="Your clock">
      {line ? (
        <p
          className="locked-clock__line adm-focus-start"
          ref={status}
          tabIndex={-1}
        >
          {line}
        </p>
      ) : null}
      {open ? (
        <div className="locked-clock__actions">
          {open.kind === "job" ? (
            <Button
              variant="secondary"
              ariaBusy={busy}
              onClick={() =>
                punch.act(() => {
                  setPressed("shop");
                  return switchTo({ token, kind: "shop" });
                })
              }
            >
              {busy && pressed === "shop"
                ? "Switching…"
                : "Switch to shop time"}
            </Button>
          ) : null}
          <Button
            key="out"
            variant="secondary"
            ariaBusy={busy}
            onClick={() =>
              punch.punchWithLocation("out", () => {
                setPressed("out");
                return clockOut({ token });
              })
            }
          >
            {busy && pressed === "out" ? "Clocking out…" : "Clock out"}
          </Button>
        </div>
      ) : null}
      {/* Always here, so a screen reader hears what appears in it. */}
      <div className="time-punch__saving" aria-live="polite">
        {said ? <p className="admin-sr-only">{said}</p> : null}
        {punch.slow ? SLOW : null}
        {busy && punch.tooEarly ? (
          <p>Your last change is still being saved. Try again after that.</p>
        ) : null}
        {punch.locating ? LOCATING : null}
      </div>
      {open && punch.error ? (
        <p className="admin-gate__error" role="alert">
          {pressed === "out" ? "Not clocked out." : "Not switched."}{" "}
          {punch.error}
        </p>
      ) : null}
    </section>
  );
}

/** For a punch or its location on its way while the clock itself can't be
 * read. */
const SlowPunch = () => (
  <div className="time-punch__saving locked-clock__slow" aria-live="polite">
    {useSlow(usePunchPending()) ? SLOW : null}
    {useSlow(useLocationPending()) ? LOCATING : null}
  </div>
);

/** What is left of the time clock while the console is locked: a way to end a
 * shift that is running. */
export function LockedClock({ token }: { token: string }) {
  // Here, so it is still known after the clock couldn't be read for a while.
  const [wasIn, setWasIn] = useState(false);
  const onIn = useCallback(() => setWasIn(true), []);
  return (
    <ScreenBoundary
      says="We can't see if you're clocked in."
      below={<SlowPunch />}
    >
      <Clock token={token} wasIn={wasIn} onIn={onIn} />
    </ScreenBoundary>
  );
}

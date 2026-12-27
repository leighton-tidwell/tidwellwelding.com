"use client";

import { useMutation } from "convex/react";
import type { Infer } from "convex/values";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { punchLocationValidator } from "../../../convex/lib/punchLocation";
import { ask, isAsking } from "./ask";
import { failureText } from "./failure-text";
import {
  currentSession,
  sessionEnded,
  signOutWaits,
  trackLocation,
  trackPunch,
  useLocationPending,
  usePunchPending,
} from "./unsaved-changes";
import { useSlow } from "./use-slow";

/** A location read longer than this before its punch was saved is read again. */
const STALE_LOCATION_MS = 60_000;

type PunchLocation = Infer<typeof punchLocationValidator>;

/**
 * Where the device is right now, for a punch. Never throws: a denied prompt,
 * no signal or an old browser becomes a reason, and the punch goes ahead.
 */
function currentLocation(): Promise<PunchLocation> {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    return Promise.resolve({ ok: false, reason: "Location not supported" });
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve({
          ok: true,
          lat: coords.latitude,
          lng: coords.longitude,
          accuracyM: Math.round(coords.accuracy),
        }),
      (err) =>
        resolve({
          ok: false,
          reason:
            err.code === err.PERMISSION_DENIED
              ? "Location permission denied"
              : err.code === err.TIMEOUT
                ? "Location timed out"
                : "Location unavailable",
        }),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  });
}

/** Sends punches for whatever shows the buttons: one at a time, with the
 * location added afterwards, and a word about each that is slow or refused. */
export function usePunch({
  token,
  now,
  place,
  onSend,
  onSaved,
}: {
  token: string;
  /** Changes when the buttons do. */
  now: string;
  /** The screen with these buttons, as in "Open Time and try again." */
  place: string;
  onSend?: () => void;
  onSaved?: () => void;
}) {
  const addLocation = useMutation(api.timeClock.addPunchLocation);
  const [error, setError] = useState("");
  // Shared, so coming back to this screen can't offer a waiting punch again.
  const busy = usePunchPending();
  const slow = useSlow(busy);
  const locating = useSlow(useLocationPending());
  // A punch was pressed while the last one was still being saved.
  const [tooEarly, setTooEarly] = useState(false);
  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  // The button that was pressed gives way to others once its punch is saved.
  // The focus then goes to the line that says what the punch did, so a second
  // Enter can't start a break right after the clock in.
  const status = useRef<HTMLParagraphElement>(null);
  const punched = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` is what says that the buttons changed.
  useEffect(() => {
    if (punched.current && document.activeElement === document.body) {
      status.current?.focus();
    }
    punched.current = false;
  }, [now]);

  const act = async (fn: () => Promise<unknown>) => {
    // The buttons keep the focus while a punch is sent, so they can be pressed.
    if (busy) {
      setTooEarly(true);
      return;
    }
    setTooEarly(false);
    onSend?.();
    setError("");
    punched.current = true;
    const mine = currentSession();
    let covered = false;
    try {
      await trackPunch(async () => {
        try {
          await fn();
        } catch (err) {
          // Before the recheck that follows can drop a question.
          covered = isAsking();
          throw err;
        }
      });
      onSaved?.();
    } catch (err) {
      punched.current = false;
      setError(failureText(err));
      // The buttons are gone or behind a question, so the error text could go
      // unseen. The next person to sign in on this tab is not told about it,
      // and Sign out tells it itself while it waits.
      if (
        (covered || !onScreen.current) &&
        mine === currentSession() &&
        !signOutWaits()
      ) {
        const next = onScreen.current
          ? "Try again."
          : `Open ${place} and try again.`;
        const afterwards = `A time clock change was not saved. Open ${place} to check.`;
        ask({
          // Whoever reads it after a sign-out may be somebody else.
          text: sessionEnded()
            ? afterwards
            : `Your time clock change was not saved. ${failureText(err, next)}`,
          yes: "OK",
          afterwards,
        });
      }
    }
  };

  /** Clocks in or out. The punch is sent at once, because a phone may be put
   * away before its location arrives; the location is added when it does. */
  const punchWithLocation = (
    punch: "in" | "out",
    send: () => Promise<Id<"shifts">>,
  ) =>
    act(async () => {
      const mine = currentSession();
      const tapped = Date.now();
      const atTap = currentLocation();
      const shiftId = await send();
      // Signed out meanwhile: the server would refuse the location.
      if (sessionEnded() || mine !== currentSession()) return;
      // The time counts from now. After a long wait for a connection, where the
      // phone was at the tap says nothing about that time.
      const where =
        Date.now() - tapped > STALE_LOCATION_MS ? currentLocation() : atTap;
      void trackLocation(mine, where, (location) =>
        addLocation({ token, shiftId, punch, location }),
      );
    });

  return {
    busy,
    slow,
    locating,
    tooEarly,
    error,
    status,
    act,
    punchWithLocation,
  };
}

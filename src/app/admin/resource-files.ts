"use client";

import { ConvexError } from "convex/values";
import { useCallback, useEffect, useState } from "react";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  fileRefusal,
  PART_BYTES,
  RESOURCE_FILES,
  type ResourceFile,
} from "../../../convex/lib/resources";

/** Well inside the 15 minutes for which the server lets this tab open files. */
const RENEW_MS = 5 * 60 * 1000;

const SESSION = "/admin/resources/session";

const asSignedIn = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Addresses of resource files, which work in this browser while the person is
 * signed in: undefined until the server knows who that is. `failed` is whether
 * it could not be told, and `renew` resolves to whether it was. `renewals` counts
 * how often it was: what did not load before the last one may load now. */
export function useResourceFiles(token: string) {
  const [renewals, setRenewals] = useState(0);
  const [tab, setTab] = useState<string>();
  const [failed, setFailed] = useState(false);

  const renew = useCallback(async () => {
    const answer = await fetch(SESSION, {
      method: "POST",
      headers: asSignedIn(token),
    })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    setFailed(!answer);
    if (!answer) return false;
    setTab(answer.tab);
    setRenewals((now) => now + 1);
    return true;
  }, [token]);

  useEffect(() => {
    void renew();
    const timer = setInterval(renew, RENEW_MS);
    // A sleeping laptop runs no timers, and its time may be over.
    const onShow = () => {
      if (document.visibilityState === "visible") void renew();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [renew]);

  /** `version` is the `files` of the resource, so that a replaced file has
   * another address and the page loads it. `tab` is which sign-in to open it
   * with, since another tab can have another one. */
  const addressOf = (
    id: string,
    part: "file" | "captions" | "cover",
    version: string,
  ) =>
    tab
      ? `/admin/resources/${id}/${part}?${new URLSearchParams({ v: version, tab })}`
      : undefined;

  /** The same for a video task the person has started. The server knows which
   * version they were given. */
  const taskAddressOf = (id: string, part: "file" | "captions" | "cover") =>
    tab
      ? `/admin/resources/task/${id}/${part}?${new URLSearchParams({ tab })}`
      : undefined;
  return { addressOf, taskAddressOf, failed, renew, renewals };
}

/** Signing out: this sign-in opens no more files in this browser. If the server
 * can't be told, that ends by itself within 15 minutes. */
export const forgetFiles = (token: string) =>
  fetch(SESSION, {
    method: "DELETE",
    headers: asSignedIn(token),
    keepalive: true,
  }).catch(() => {});

/** A picked file as it will be sent, or why it can't be. */
export async function readPick(
  what: ResourceFile,
  picked: File,
): Promise<{ file: Blob } | { refusal: string }> {
  if (what === "cover") {
    const cover = await asCover(picked);
    return cover
      ? { file: cover }
      : { refusal: "Choose a JPG, PNG or WebP picture." };
  }
  const { accept, type } = RESOURCE_FILES[what];
  // Some computers don't know what a .vtt is, and give it no type.
  const ending = accept.split(",")[0] ?? "";
  const known = picked.name.toLowerCase().endsWith(ending);
  const refusal = fileRefusal(what, {
    size: picked.size,
    type: known ? type : picked.type,
  });
  if (refusal) return { refusal };
  if (what === "captions") {
    // Fails for a file that was moved or deleted after they picked it.
    const top = await picked
      .slice(0, 16)
      .text()
      .catch(() => null);
    if (top === null) {
      return { refusal: "That file can't be read. Choose it again." };
    }
    // Any file can be called .vtt, and a player says nothing about a wrong one.
    if (!/^\uFEFF?WEBVTT(\s|$)/.test(top)) {
      return {
        refusal:
          "That file holds no captions. The first line of a captions file says WEBVTT.",
      };
    }
  }
  return { file: picked };
}

/** Any picture the browser can read, as a JPG no wider than it is shown on a
 * sharp screen. That also leaves out where a photo was taken. */
async function asCover(picked: File): Promise<Blob | null> {
  try {
    const picture = await createImageBitmap(picked);
    const scale = Math.min(1, 1280 / picture.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(picture.width * scale);
    canvas.height = Math.round(picture.height * scale);
    canvas
      .getContext("2d")
      ?.drawImage(picture, 0, 0, canvas.width, canvas.height);
    return await new Promise((done) =>
      canvas.toBlob(done, RESOURCE_FILES.cover.type, 0.85),
    );
  } catch {
    return null;
  }
}

/** How long a video is, or undefined when the browser can't tell. */
export function secondsOf(file: Blob): Promise<number | undefined> {
  return new Promise((done) => {
    const video = document.createElement("video");
    const address = URL.createObjectURL(file);
    const finish = (seconds?: number) => {
      clearTimeout(timer);
      URL.revokeObjectURL(address);
      done(seconds);
    };
    const timer = setTimeout(finish, 5000);
    video.preload = "metadata";
    video.onloadedmetadata = () => finish(video.duration);
    video.onerror = () => finish();
    video.src = address;
  });
}

const DROPPED =
  "Not uploaded. The connection dropped. Your other details are still here.";
const REFUSED =
  "Not uploaded. The site didn't accept the file. Your other details are still here.";

type Sending = {
  token: string;
  signal: AbortSignal;
  onSent: (bytes: number) => void;
};

/** Sends a file to the place `startUpload` made for it. */
export async function sendFile(
  id: Id<"looseFiles">,
  file: Blob,
  { token, signal, onSent }: Sending,
) {
  const address = `/admin/resources/upload/${id}`;
  const quiet = { token, signal, onSent: () => {} };
  await ask("POST", address, null, quiet);
  const etags: unknown[] = [];
  // Else the parts that did arrive stay in the bucket until the row runs out.
  const giveUp = () =>
    void fetch(address, {
      method: "DELETE",
      headers: asSignedIn(token),
      keepalive: true,
    }).catch(() => {});
  // Closing or reloading the page ends the upload without an error to catch.
  window.addEventListener("pagehide", giveUp);
  try {
    for (let from = 0; from < file.size; from += PART_BYTES) {
      const part = file.slice(from, from + PART_BYTES);
      const { etag } = await ask(
        "PUT",
        `${address}?part=${etags.length + 1}`,
        part,
        { token, signal, onSent: (bytes) => onSent(from + bytes) },
      );
      etags.push(etag);
    }
    await ask("PATCH", address, JSON.stringify({ etags }), quiet);
  } catch (error) {
    giveUp();
    throw error;
  } finally {
    window.removeEventListener("pagehide", giveUp);
  }
}

/** One request, and the JSON it is answered with. Not `fetch`, which can't tell
 * how much has been sent. */
function ask(
  method: "POST" | "PUT" | "PATCH",
  address: string,
  body: Blob | string | null,
  { token, signal, onSent }: Sending,
): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    const request = new XMLHttpRequest();
    const cancel = () => request.abort();
    const wrong = (why: string) => () => {
      signal.removeEventListener("abort", cancel);
      fail(new ConvexError(why));
    };
    request.open(method, address);
    request.setRequestHeader("Authorization", `Bearer ${token}`);
    request.responseType = "json";
    request.upload.onprogress = ({ loaded }) => onSent(loaded);
    request.onerror = wrong(DROPPED);
    request.onabort = wrong("Upload cancelled. Nothing was saved.");
    request.onload = () => {
      if (request.status !== 200) {
        wrong(request.status < 500 ? REFUSED : DROPPED)();
        return;
      }
      signal.removeEventListener("abort", cancel);
      done(request.response);
    };
    if (signal.aborted) {
      wrong("Upload cancelled. Nothing was saved.")();
      return;
    }
    signal.addEventListener("abort", cancel);
    request.send(body);
  });
}

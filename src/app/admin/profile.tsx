"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useRef, useState } from "react";
import { Button, Input } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { formatPhone } from "../../../convex/emailTemplates";
import { FIELD_MAX, isQuotePhone } from "../../../convex/fieldLimits";
import { sameBox } from "../../../convex/lib/boxes";
import { unnamed } from "../../../convex/lib/names";
import { ROLE_LABELS } from "../../../convex/lib/permissions";
import { SaveNews } from "./clashes";
import { useDateGate } from "./date-field";
import { failureText } from "./failure-text";
import { formatDay } from "./figures";
import type { View } from "./links";
import { OptionalVideosCard } from "./required-tasks";
import { Email, LoadingState, PageHeader, TitleBlock } from "./shell";
import { SAVED_BEFORE, useBoxes, without } from "./use-boxes";
import { useClearedOnceSaved, useWork } from "./use-work";

type Details = NonNullable<FunctionReturnType<typeof api.people.myProfile>>;
type Box = "name" | "phone";

/** The same as on the server, which has the last word. */
const MAX_NAME = 100;

const BOX_ID = { name: "profile-name", phone: "profile-phone" };

/** The signed-in person's own details, and the way to their optional videos. It
 * asks the server only for what is their own, so it can be open to everyone. */
export default function Profile({
  token,
  onOpen,
}: {
  token: string;
  /** Goes to another screen. */
  onOpen: (view: View) => void;
}) {
  // Null once the session has ended: the console is about to say so.
  const details = useQuery(api.people.myProfile, { token });
  return (
    <>
      <PageHeader title="Profile" />
      <OptionalVideosCard token={token} onOpen={onOpen} />
      {details ? (
        <div className="adm-profile">
          <YourDetails token={token} details={details} />
          <WorkDetails details={details} />
        </div>
      ) : (
        <LoadingState rows={5} />
      )}
    </>
  );
}

/** The box that the server refused, when it says which. */
function refusedBox(err: unknown): Box | null {
  const field = err instanceof ConvexError ? err.data?.field : null;
  return field === "name" || field === "phone" ? field : null;
}

function YourDetails({ token, details }: { token: string; details: Details }) {
  const save = useMutation(api.people.updateMyProfile);
  const stored = {
    name: details.name ?? "",
    phone: formatPhone(details.phone ?? ""),
  };
  const {
    form,
    set,
    save: saveBoxes,
    saved,
    clashes,
    noteId,
    describedBy,
  } = useBoxes(stored);
  const { busy, error, setError, run } = useWork();
  useClearedOnceSaved(saved, setError);
  const gate = useDateGate();
  const [refused, setRefused] = useState<{ box: Box; why: string } | null>(
    null,
  );
  const [said, setSaid] = useState("");
  /** The boxes typed in since the last save began. */
  const typed = useRef(new Set<Box>());
  const formRef = useRef<HTMLFormElement>(null);

  // One space between words, as the server stores it.
  const name = form.name.replace(/\p{Zs}+/gu, " ").trim();
  const phone = form.phone.trim();
  const same = (box: Box, value = form[box]) =>
    sameBox(box, value, stored[box]);
  // What is stored may be older than these rules, so only a change is checked.
  const problems = {
    name: !name
      ? "Enter your name."
      : name.length > MAX_NAME && !same("name")
        ? `Keep the name under ${MAX_NAME + 1} characters.`
        : null,
    phone:
      !phone || same("phone")
        ? null
        : phone.length > FIELD_MAX.phone
          ? `Keep the phone number under ${FIELD_MAX.phone + 1} characters.`
          : isQuotePhone(phone)
            ? null
            : "Enter a 10-digit number.",
  };
  const shown = (box: Box) =>
    (gate.attempt > 0 ? problems[box] : null) ??
    // A manager can store the refused name meanwhile, as the refusal advises.
    (refused?.box === box && !same(box) ? refused.why : undefined);

  const change = (box: Box) => (value: string) => {
    set(box, value);
    typed.current.add(box);
    if (refused?.box === box) {
      setRefused(null);
      setError("");
    }
    // "Details saved." is no longer true of what is in the boxes.
    setSaid("");
  };

  const submit = async () => {
    if (busy) return;
    if (
      !gate.ready([
        { id: BOX_ID.name, problem: problems.name },
        { id: BOX_ID.phone, problem: problems.phone },
      ])
    ) {
      return;
    }
    setSaid("");
    setRefused(null);
    // Else the name it stores reads as somebody else's change.
    if (!same("name")) set("name", name);
    typed.current.clear();
    await run(async () => {
      try {
        const all = await saveBoxes(async (edits) => {
          // A number typed with other punctuation is no change.
          const changed = without(
            edits,
            (["name", "phone"] as const).filter((box) => same(box, edits[box])),
          );
          if (Object.keys(changed).length > 0) {
            await save({ token, ...changed });
          }
        });
        gate.reset();
        setSaid(all ? "Details saved." : SAVED_BEFORE);
      } catch (err) {
        const box = refusedBox(err);
        if (!box) throw err;
        // Why it was refused is not about what the box says by now.
        if (typed.current.has(box)) throw new Error("Refused", { cause: err });
        const why = failureText(err);
        setRefused({ box, why });
        // Someone typing in the other box by now goes on there, as does someone
        // who has left this form: the page may be open again, with its boxes.
        if (typed.current.size === 0 && formRef.current) {
          gate.ready([{ id: BOX_ID[box], problem: why }]);
        }
        // A waiting Sign out has to know that nothing was saved.
        throw err;
      }
    }, "Your details were not saved. Try again.");
  };

  return (
    <form
      ref={formRef}
      className="admin-card"
      aria-labelledby="your-details"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h2 className="admin-card__title" id="your-details">
        Your details
      </h2>
      <p className="admin-note admin-card__lede">
        You can change these yourself. Your name shows on jobs and timesheets.
      </p>
      <div className="admin-grid-2">
        <Input
          id={BOX_ID.name}
          label="Full name"
          required
          autoComplete="name"
          hint={
            details.name
              ? undefined
              : `No name yet. Others see “${unnamed(details.role)}” until you add one.`
          }
          error={shown("name")}
          value={form.name}
          onChange={change("name")}
          describedBy={describedBy("name")}
        />
        <Input
          id={BOX_ID.phone}
          label="Phone"
          autoComplete="tel"
          inputMode="tel"
          hint="US number with area code."
          keepHint
          error={shown("phone")}
          value={form.phone}
          onChange={change("phone")}
          // The same number laid out in another way is nothing to lose. While
          // a save runs, what is stored is about to change.
          onBlur={() => {
            if (!busy && form.phone !== stored.phone && same("phone")) {
              set("phone", stored.phone);
            }
          }}
          describedBy={describedBy("phone")}
        />
      </div>
      <SaveNews
        // The refused box says why itself.
        error={refused ? "" : error}
        noteId={noteId}
        clashes={clashes}
        stored={stored}
        names={{ name: "Full name", phone: "Phone" }}
      />
      <div className="admin-actions">
        <Button type="submit" ariaBusy={busy}>
          {busy ? "Saving…" : "Save changes"}
        </Button>
      </div>
      <div className="admin-live" role="status">
        {said ? <p className="admin-note">{said}</p> : null}
      </div>
    </form>
  );
}

function WorkDetails({ details }: { details: Details }) {
  const orNotSet = (value: string | null) =>
    value ?? <span className="adm-missing">Not set</span>;
  return (
    <section className="adm-profile__sec" aria-labelledby="work-details">
      <h2 className="adm-section-title" id="work-details">
        Work details
      </h2>
      <p className="admin-note">Ask HR or the owner if something is wrong.</p>
      <TitleBlock
        label="Work details"
        cells={[
          {
            label: "Email",
            value: <Email address={details.email} />,
            wide: true,
          },
          { label: "Role", value: ROLE_LABELS[details.role] },
          { label: "Job title", value: orNotSet(details.title) },
          { label: "Supervisor", value: orNotSet(details.supervisorName) },
          {
            label: "Hired",
            value: orNotSet(
              details.hiredAt === null ? null : formatDay(details.hiredAt),
            ),
          },
        ]}
      />
    </section>
  );
}

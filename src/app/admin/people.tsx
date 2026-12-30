"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { type SubmitEvent, useEffect, useMemo, useRef, useState } from "react";
import { Button, Icon, Input, Select } from "@/components/ds";
import { SHOP_TIME_ZONE } from "@/lib/invoice-dates";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { isEmail } from "../../../convex/emailTemplates";
import { LINK_HOURS } from "../../../convex/lib/accountLinks";
import { dayOf, dayProblem, dayTimeToInstant } from "../../../convex/lib/dates";
import { unnamed } from "../../../convex/lib/names";
import type { WorkType } from "../../../convex/lib/onboarding";
import {
  assignableRoles,
  NO_ROLE_LABEL,
  neverGranted,
  outranks,
  PERMISSION_LABELS,
  type Permission,
  ROLE_LABELS,
  type Role,
} from "../../../convex/lib/permissions";
import DateField, { useDateGate } from "./date-field";
import { failureText } from "./failure-text";
import { formatDay } from "./figures";
import { FilteredList, type FilterProps } from "./filter-bar";
import { focusScreenHeading } from "./focus";
import { ScreenLink } from "./links";
import { type Facts, textOf } from "./list-filters";
import {
  type Back,
  Dotted,
  Email,
  EmptyState,
  monogram,
  PageHeader,
  StatStrip,
  StatusMark,
  TitleBlock,
} from "./shell";
import {
  sameForm,
  trackAction,
  trackSave,
  useUnsavedChanges,
} from "./unsaved-changes";
import { WORK_TYPE_LABELS, WorkTypeChoice } from "./work-type";

/**
 * People: invite, re-send, deactivate, role, supervisor and overrides. The
 * controls shown follow the viewer's permissions, but every call is checked
 * again on the server (convex/people.ts).
 *
 * The list sits beside the invite form, like the other list screens; opening
 * someone shows their record on its own screen, with a title block of
 * particulars over the access controls.
 */

export type Me = NonNullable<FunctionReturnType<typeof api.people.me>>;
type Person = FunctionReturnType<typeof api.people.list>[number];
type Actor = { role: Role; permissions: Set<Permission> };

/** Runs an async call, one at a time, keeping what came of it for display.
 * True when it worked. A second press lands before React has drawn the button
 * as busy, so a ref is what stops it. */
function useRun() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const run = async <T,>(
    fn: () => Promise<T>,
    done: string | ((result: T) => string),
    doing = "Saving…",
    failed?: string,
  ) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError("");
    setNote(doing);
    try {
      const result = await trackSave(fn);
      setNote(typeof done === "string" ? done : done(result));
      return true;
    } catch (err) {
      setNote("");
      setError(failureText(err, failed));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const feedback = (
    <>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
      {/* Always here, so a screen reader hears what appears in it. */}
      <p className={note ? "admin-note" : "admin-sr-only"} role="status">
        {note}
      </p>
    </>
  );
  return {
    run,
    busy,
    error,
    note,
    feedback,
    clear: () => {
      setNote("");
      setError("");
    },
  };
}

/** What became of an email with a link. */
const EMAIL_SAID = {
  sent: (what: string) => `${what} emailed.`,
  unsure: () =>
    "We can't tell if the email went out. Ask them to check for it before you send another.",
  refused: (what: string) =>
    `${what} not sent: the email didn't go out. You can send it again.`,
};

/** Their name, or their role until one is added. The email always stands beside
 * or under it, so two unnamed people can be told apart. */
const displayName = (person: Person) => person.name ?? unnamed(person.role);

const personFacts = (person: Person): Omit<Facts, "row"> => ({
  text: textOf([
    displayName(person),
    person.email,
    person.title,
    person.role === null ? NO_ROLE_LABEL : ROLE_LABELS[person.role],
  ]),
  status: person.status,
  role: person.role ?? "no_role",
  name: displayName(person),
});

/** Runs its form's checks on Save, one message per box. */
const boxError = (gate: { attempt: number }, problem: string | null) =>
  gate.attempt > 0 ? (problem ?? undefined) : undefined;

/** "Dec 21, 2026, 3:04 PM", in the shop's time zone like every other date. */
function formatMoment(ms: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_TIME_ZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
}

export default function People({
  token,
  me,
  openId,
  onOpen,
  back,
  onGone,
  onOpenTasks,
  ...filtering
}: FilterProps & {
  token: string;
  me: Me;
  /** Whose page is open. Without one, or when they are gone, it is the list. */
  openId?: Id<"adminUsers">;
  /** Opens someone's page. */
  onOpen: (id: Id<"adminUsers">) => void;
  /** To the list again, as it was left. Asks first about lost edits. */
  back: Back;
  /** `openId` is nobody on the list, so the address must not keep it. */
  onGone: () => void;
  /** Undefined for someone who may not manage the tasks. */
  onOpenTasks?: () => void;
}) {
  const people = useQuery(api.people.list, { token });
  const actor: Actor = { role: me.role, permissions: new Set(me.permissions) };
  const open = people?.find((p) => p.id === openId);
  // The server gives the oldest first.
  const newestFirst = useMemo(() => people?.toReversed(), [people]);
  const gone = people !== undefined && openId !== undefined && !open;
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);

  if (open && people) {
    return (
      <PersonDetail
        key={open.id}
        token={token}
        me={me}
        actor={actor}
        person={open}
        people={people}
        back={back}
      />
    );
  }

  const count = (status: Person["status"]) =>
    (people ?? []).filter((p) => p.status === status).length;
  const unassigned = (people ?? []).filter((p) => p.role === null).length;
  const canInvite = actor.permissions.has("users.invite");

  return (
    <FilteredList
      {...filtering}
      rows={newestFirst}
      facts={personFacts}
      meta={
        people?.length === 0
          ? "Everyone with an account on this console."
          : undefined
      }
      aside={
        onOpenTasks && (
          <ScreenLink
            className="tsws-btn tsws-btn--secondary tsws-btn--md"
            to={{ name: "task-list" }}
            onOpen={onOpenTasks}
          >
            Tasks and documents
          </ScreenLink>
        )
      }
      stats={
        people?.length ? (
          <StatStrip
            stats={[
              { label: "Active", value: count("active"), tone: "ok" },
              { label: "Invited", value: count("invited") },
              { label: "Deactivated", value: count("deactivated") },
              {
                label: NO_ROLE_LABEL,
                value: unassigned,
                tone: unassigned > 0 ? "accent" : undefined,
              },
            ]}
          />
        ) : null
      }
      side={
        canInvite ? (
          <InviteCard token={token} actor={actor} people={people ?? []} />
        ) : null
      }
      empty={
        <EmptyState title="No accounts yet">
          Invite the first person with the form.
        </EmptyState>
      }
    >
      {(shown) => (
        <div className="admin-list admin-list--people">
          {shown.map((person) => (
            <ScreenLink
              key={person.id}
              to={{ name: "people", id: person.id }}
              className="admin-row"
              onOpen={() => onOpen(person.id)}
            >
              <span className="admin-row__avatar" aria-hidden="true">
                {monogram(displayName(person))}
              </span>
              <span className="admin-row__main">
                <span className="admin-row__title">{displayName(person)}</span>
                <span className="admin-row__meta">
                  <Dotted
                    parts={[
                      person.title,
                      <Email key="email" address={person.email} />,
                    ]}
                  />
                </span>
              </span>
              <span className="admin-row__marks">
                <RoleTag role={person.role} />
                {person.status !== "active" ? (
                  <StatusMark status={person.status} />
                ) : null}
              </span>
              <Icon name="chevron-right" className="admin-row__chev" />
            </ScreenLink>
          ))}
        </div>
      )}
    </FilteredList>
  );
}

/** A role, set in the drawing-label face. A missing role is the one thing on
 * this screen that needs someone's attention, so it alone takes the accent. */
function RoleTag({ role }: { role: Role | null }) {
  return (
    <span className={role === null ? "adm-role adm-role--none" : "adm-role"}>
      {role === null ? NO_ROLE_LABEL : ROLE_LABELS[role]}
    </span>
  );
}

function supervisorOptions(people: Person[], except?: Id<"adminUsers">) {
  return [
    { value: "", label: "No supervisor" },
    ...people
      .filter((p) => p.status !== "deactivated" && p.id !== except)
      .map((p) => ({
        value: p.id,
        // The email tells apart two people with the same name.
        label: `${displayName(p)} (${p.email})`,
      })),
  ];
}

const NO_INVITE = {
  name: "",
  email: "",
  title: "",
  role: "employee",
  supervisorId: "",
  workType: "contractor",
};

/** Everyone else always gets a work type in the invite. */
const mayLeaveOutWorkType = (role: string) =>
  role === "owner" || role === "developer";

function InviteCard({
  token,
  actor,
  people,
}: {
  token: string;
  actor: Actor;
  people: Person[];
}) {
  const invite = useAction(api.people.invite);
  const { run, busy, error, note, feedback, clear } = useRun();
  // The panel is taller than a laptop's window, and what came of the invite is
  // said at its end.
  const said = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (note || error) said.current?.scrollIntoView({ block: "nearest" });
  }, [note, error]);
  const gate = useDateGate();
  const [form, setForm] = useState(NO_INVITE);
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: sameForm(form, NO_INVITE),
  });
  const roles = actor.permissions.has("roles.assign")
    ? assignableRoles(actor)
    : (["employee"] as Role[]);
  const set = (key: keyof typeof form) => (value: string) => {
    if (!busy) clear();
    markEdited();
    setForm((f) => ({ ...f, [key]: value }));
  };
  const nameProblem = form.name.trim() ? null : "Enter their name.";
  const emailProblem = isEmail(form.email.trim())
    ? null
    : "Enter a valid email address.";
  const optional = mayLeaveOutWorkType(form.role);

  const send = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) return;
    const ready = gate.ready([
      { id: "invite-name", problem: nameProblem },
      { id: "invite-email", problem: emailProblem },
    ]);
    if (!ready) return;
    const { supervisorId, title, workType, ...who } = form;
    const sent = await sendEdits(() =>
      run(
        () =>
          trackAction(() =>
            invite({
              token,
              ...who,
              title: title || undefined,
              role: form.role as Role,
              supervisorId: (supervisorId || undefined) as
                | Id<"adminUsers">
                | undefined,
              ...(workType ? { workType: workType as WorkType } : {}),
            }),
          ),
        ({ email }) =>
          email === "refused"
            ? "Account added, but the email didn't go out. Open their page to send the invite again."
            : EMAIL_SAID[email]("Invite"),
        "Sending…",
      ),
    );
    if (!sent) return;
    gate.reset();
    // Unless the next person was typed meanwhile.
    setForm((now) => (now === form ? NO_INVITE : now));
  };

  return (
    <form
      className="admin-card adm-split__side adm-split__side--in-page"
      aria-labelledby="invite-person"
      noValidate
      onSubmit={send}
    >
      <h2 className="admin-card__title" id="invite-person">
        Invite someone
      </h2>
      <p className="admin-note admin-card__lede">
        They get an email with a link to set their password. It lasts{" "}
        {LINK_HOURS.invite} hours.
      </p>
      <div className="admin-grid-2">
        <Input
          id="invite-name"
          label="Name"
          required
          value={form.name}
          onChange={set("name")}
          error={boxError(gate, nameProblem)}
        />
        <Input
          id="invite-email"
          label="Email"
          required
          error={boxError(gate, emailProblem)}
          value={form.email}
          onChange={set("email")}
          inputMode="email"
        />
        <Input label="Title" value={form.title} onChange={set("title")} />
        <Select
          label="Role"
          options={roles.map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
          value={form.role}
          onChange={(role) => {
            if (mayLeaveOutWorkType(role) !== optional) {
              set("workType")(optional ? NO_INVITE.workType : "");
            }
            set("role")(role);
          }}
        />
        <Select
          label="Supervisor"
          options={supervisorOptions(people)}
          value={form.supervisorId}
          onChange={set("supervisorId")}
        />
      </div>
      <WorkTypeChoice
        id="invite-work-type"
        legend={<span className="tsws-field__label">Work type</span>}
        hint={
          optional
            ? "You can leave this empty for an owner or developer."
            : "This starts as Contractor. Change it if they are on payroll."
        }
        value={form.workType as WorkType | ""}
        onChange={set("workType")}
      />
      {optional && form.workType ? (
        <Button
          variant="quiet"
          onClick={() => {
            set("workType")("");
            // This button goes away with the choice.
            document.getElementById("invite-work-type")?.focus();
          }}
        >
          Clear choice
        </Button>
      ) : null}
      <div className="admin-actions">
        <Button type="submit" block ariaBusy={busy}>
          <Icon name="plus" /> Send invite
        </Button>
      </div>
      <div ref={said} className="adm-said">
        {feedback}
      </div>
    </form>
  );
}

/** Also on your own account: the first accounts were made without a name. */
function NameCard({ token, person }: { token: string; person: Person }) {
  const setName = useMutation(api.people.setName);
  const { run, busy, error, note, clear } = useRun();
  const gate = useDateGate();
  const [name, setText] = useState(person.name ?? "");
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: name.trim() === (person.name ?? "").trim(),
  });
  const problem = name.trim() ? null : "Enter a name.";
  return (
    <section className="admin-card" aria-labelledby="person-name">
      <h2 className="admin-card__title" id="person-name">
        Name
      </h2>
      <p className="admin-note admin-card__lede">
        Shown on jobs, timesheets and the record of who changed what.
      </p>
      <form
        noValidate
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || !gate.ready([{ id: "full-name", problem }])) return;
          const saved = await sendEdits(() =>
            run(
              () => setName({ token, userId: person.id, name }),
              "Name saved.",
            ),
          );
          if (!saved) {
            // Why it was refused is under the box, so that is where to be.
            document.getElementById("full-name")?.focus();
            return;
          }
          // As it was stored, unless more was typed meanwhile.
          setText((now) => (now === name ? name.trim() : now));
        }}
      >
        <Input
          id="full-name"
          label="Full name"
          required
          value={name}
          onChange={(next) => {
            markEdited();
            if (!busy) clear();
            setText(next);
          }}
          hint={
            person.name
              ? undefined
              : `No name yet. Others see “${unnamed(person.role)}” until you add one.`
          }
          error={boxError(gate, problem) ?? (error || undefined)}
        />
        <div className="admin-actions">
          <Button type="submit" variant="secondary" ariaBusy={busy}>
            Save name
          </Button>
        </div>
        <p className={note ? "admin-note" : "admin-sr-only"} role="status">
          {note}
        </p>
      </form>
    </section>
  );
}

/** A choice that takes effect on its own button. Saving it as it is picked
 * would change someone's access while a keyboard steps through the list. */
function PickAndSave({
  label,
  options,
  placeholder,
  value,
  button,
  hint,
  save,
  done,
  onSaved,
}: {
  label: string;
  options: { value: string; label: string }[];
  placeholder?: string;
  value: string;
  button: string;
  /** Shown while the pick is not saved. */
  hint: string;
  save: (value: string) => Promise<unknown>;
  done: string;
  /** Also runs when the save took this choice off the screen. */
  onSaved?: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: picked === null,
  });
  const { run, busy, error, note, clear } = useRun();
  const [asked, setAsked] = useState(false);
  const next = picked ?? value;
  return (
    <div className="adm-stack adm-pick">
      <Select
        label={label}
        options={options}
        placeholder={placeholder}
        value={next}
        onChange={(to) => {
          if (!busy) clear();
          setAsked(false);
          // While a save runs, the stored value is about to change, so a pick
          // of the old one is a new choice and not a way back.
          setPicked(to === value && !busy ? null : to);
          markEdited();
        }}
        hint={next === value ? undefined : hint}
        error={
          asked && next === value
            ? `Pick a different ${label.toLowerCase()} first.`
            : undefined
        }
      />
      <div className="admin-actions">
        <Button
          variant="secondary"
          size="sm"
          ariaBusy={busy}
          onClick={async () => {
            if (busy) return;
            if (next === value) {
              setAsked(true);
              return;
            }
            const failed = `The ${label.toLowerCase()} was not changed. Try again.`;
            const saved = await sendEdits(() =>
              run(() => save(next), done, undefined, failed),
            );
            if (!saved) {
              // The old one, picked meanwhile, is still what is stored.
              setPicked((now) => (now === value ? null : now));
              return;
            }
            // Unless another one was picked meanwhile.
            setPicked((now) => (now === next ? null : now));
            onSaved?.();
          }}
        >
          {button}
        </Button>
      </div>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
      <p className={note ? "admin-note" : "admin-sr-only"} role="status">
        {note}
      </p>
    </div>
  );
}

/** Never on your own page: the server refuses that too. */
function WorkTypeCard({ token, person }: { token: string; person: Person }) {
  const setWorkType = useMutation(api.people.setWorkType);
  const { run, busy, feedback, clear } = useRun();
  const gate = useDateGate();
  // Null follows what is stored, so somebody else's change shows here too,
  // and a choice not saved yet outlasts it.
  const [picked, setPicked] = useState<WorkType | null>(null);
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: picked === null || picked === person.workType,
  });
  const next = picked ?? person.workType;
  const problem = next ? null : "Choose Contractor or On payroll.";
  return (
    <form
      className="admin-card"
      aria-labelledby="person-work-type"
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !gate.ready([{ id: "work-type", problem }]) || !next) {
          return;
        }
        const saved = await sendEdits(() =>
          run(
            () => setWorkType({ token, userId: person.id, workType: next }),
            "Work type saved.",
            undefined,
            "The work type was not changed. Try again.",
          ),
        );
        // Unless the other one was picked meanwhile.
        const stored = saved ? next : person.workType;
        setPicked((now) => (now === stored ? null : now));
      }}
    >
      <WorkTypeChoice
        id="work-type"
        legend={
          <h2 className="admin-card__title" id="person-work-type">
            Work type
          </h2>
        }
        hint={`This records how they work for the shop and decides which documents they can be given. It doesn't change their role, access or pay.${person.workType ? "" : " It isn't set yet."}`}
        error={boxError(gate, problem)}
        value={next ?? ""}
        onChange={(to) => {
          if (!busy) clear();
          markEdited();
          // Back on what is stored, there is nothing of yours to keep.
          setPicked(to === person.workType && !busy ? null : to);
        }}
      />
      <div className="admin-actions">
        <Button type="submit" variant="secondary" ariaBusy={busy}>
          Save work type
        </Button>
      </div>
      {feedback}
    </form>
  );
}

const ROLE_CHANGED = "Role changed. They have been signed out.";

function PersonDetail({
  token,
  me,
  actor,
  person,
  people,
  back,
}: {
  token: string;
  me: Me;
  actor: Actor;
  person: Person;
  people: Person[];
  back: Back;
}) {
  const sendLink = useAction(api.people.sendLink);
  const setActive = useMutation(api.people.setActive);
  const setRole = useMutation(api.people.setRole);
  const setSupervisor = useMutation(api.people.setSupervisor);
  const removeOverride = useMutation(api.people.removeOverride);
  const { run, busy, feedback } = useRun();
  const removal = useRun();
  const overridesHeading = useRef<HTMLHeadingElement>(null);

  const can = (p: Permission) => actor.permissions.has(p);
  const below = person.id !== me.id && outranks(actor.role, person.role);
  const roles = assignableRoles(actor);
  const supervisor = people.find((p) => p.id === person.supervisorId);
  const canRename = can("users.manage") && (below || person.id === me.id);
  const canChangeRole = can("roles.assign") && below;
  const canSupervise = can("supervision.manage");
  const canSendLink =
    below &&
    person.status !== "deactivated" &&
    can(person.status === "invited" ? "users.invite" : "users.manage");
  const canDeactivate = below && can("users.manage");
  const canSetWorkType = below && can("users.manage");
  const canOverride = can("overrides.manage") && below;

  // Given your own rank, they are no longer below you, so the choice that said
  // so and had the focus goes away. It is said, and the focus kept, up here.
  const [roleSaved, setRoleSaved] = useState(false);
  const outOfReach = roleSaved && !canChangeRole;
  useEffect(() => {
    if (outOfReach && document.activeElement === document.body) {
      focusScreenHeading();
    }
  }, [outOfReach]);

  const linkNote =
    person.status === "invited"
      ? person.linkExpiresAt
        ? `The invite link works until ${formatMoment(person.linkExpiresAt)}.`
        : "No invite link works right now. Send a new one."
      : person.linkExpiresAt
        ? `Account ${person.status}. The reset link works until ${formatMoment(person.linkExpiresAt)}.`
        : `Account ${person.status}.`;

  return (
    <>
      <PageHeader back={back} title={displayName(person)} meta={person.title} />

      <p className={outOfReach ? "admin-note" : "admin-sr-only"} role="status">
        {outOfReach ? ROLE_CHANGED : ""}
      </p>

      <TitleBlock
        label="Account particulars"
        className="adm-tb--thirds"
        cells={[
          {
            label: "Email",
            value: <Email address={person.email} />,
            wide: true,
          },
          { label: "Role", value: <RoleTag role={person.role} /> },
          { label: "Status", value: <StatusMark status={person.status} /> },
          {
            label: "Work type",
            value: person.workType
              ? WORK_TYPE_LABELS[person.workType]
              : "Not set",
          },
          {
            label: "Supervisor",
            value: supervisor
              ? (supervisor.name ??
                `${displayName(supervisor)} (${supervisor.email})`)
              : "None",
          },
          { label: "Overrides", value: person.overrides.length },
        ]}
      />

      <div className="adm-split">
        <div className="adm-split__main">
          {canRename ? <NameCard token={token} person={person} /> : null}
          {canChangeRole || canSupervise ? (
            <section className="admin-card" aria-labelledby="person-access">
              <h2 className="admin-card__title" id="person-access">
                Role and reporting
              </h2>
              <div className="admin-grid-2">
                {canChangeRole ? (
                  <PickAndSave
                    label="Role"
                    placeholder={NO_ROLE_LABEL}
                    options={roles.map((r) => ({
                      value: r,
                      label: ROLE_LABELS[r],
                    }))}
                    value={person.role ?? ""}
                    button="Change role"
                    hint="Not changed yet. Changing it signs them out."
                    save={(role) =>
                      setRole({ token, userId: person.id, role: role as Role })
                    }
                    done={ROLE_CHANGED}
                    onSaved={() => setRoleSaved(true)}
                  />
                ) : null}
                {canSupervise ? (
                  <PickAndSave
                    label="Supervisor"
                    options={supervisorOptions(people, person.id)}
                    value={person.supervisorId ?? ""}
                    button="Change supervisor"
                    hint="Not changed yet. Press Change supervisor."
                    save={(id) =>
                      setSupervisor({
                        token,
                        userId: person.id,
                        supervisorId: (id || null) as Id<"adminUsers"> | null,
                      })
                    }
                    done="Supervisor saved."
                  />
                ) : null}
              </div>
            </section>
          ) : null}

          {canSetWorkType ? (
            <WorkTypeCard token={token} person={person} />
          ) : null}

          <section className="admin-card" aria-labelledby="person-overrides">
            <h2
              className="admin-card__title adm-focus-start"
              id="person-overrides"
              ref={overridesHeading}
              tabIndex={-1}
            >
              Overrides
            </h2>
            {person.overrides.length === 0 ? (
              <p className="admin-note admin-card__lede">
                None. This account has exactly its role's permissions.
              </p>
            ) : (
              <div className="admin-list admin-list--overrides">
                {person.overrides.map((o) => (
                  <div key={o.id} className="admin-row">
                    <span className="admin-row__main">
                      <span className="admin-row__title">
                        {PERMISSION_LABELS[o.permission]}
                      </span>
                      <span className="admin-row__meta">
                        {[
                          o.reason,
                          o.expiresAt ? `until ${formatDay(o.expiresAt)}` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ") || "No reason given"}
                      </span>
                    </span>
                    <StatusMark status={o.effect} />
                    {canOverride ? (
                      <Button
                        variant="quiet"
                        size="sm"
                        ariaLabel={`Remove “${PERMISSION_LABELS[o.permission]}”`}
                        ariaBusy={removal.busy}
                        onClick={async () => {
                          const removed = await removal.run(
                            () => removeOverride({ token, overrideId: o.id }),
                            `Override “${PERMISSION_LABELS[o.permission]}” removed.`,
                            "Removing…",
                          );
                          // Its button goes with the row.
                          if (removed) overridesHeading.current?.focus();
                        }}
                      >
                        Remove
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            )}

            {removal.feedback}

            {canOverride ? (
              <OverrideForm token={token} me={me} person={person} />
            ) : null}
          </section>
        </div>

        <aside
          className="adm-split__side admin-card"
          aria-label="Account actions"
        >
          <h2 className="admin-card__title">Account</h2>
          <p className="admin-note admin-card__lede">{linkNote}</p>
          {canSendLink && person.status === "active" && person.hasPassword ? (
            <p className="admin-note admin-card__lede">
              Sending a reset doesn't sign anybody out. Their old password keeps
              working until they use the link. To shut somebody out right away,
              deactivate the account.
            </p>
          ) : null}
          {canSendLink || canDeactivate ? (
            <div className="admin-actions admin-actions--stack">
              {canSendLink ? (
                <Button
                  variant="secondary"
                  block
                  ariaBusy={busy}
                  onClick={() =>
                    run(
                      async () => {
                        const { email } = await trackAction(() =>
                          sendLink({ token, userId: person.id }),
                        );
                        const said = EMAIL_SAID[email](
                          person.status === "invited"
                            ? "New invite"
                            : "Reset link",
                        );
                        // Shown like every other refusal.
                        if (email === "refused") throw new ConvexError(said);
                        return said;
                      },
                      (said) => said,
                      "Sending…",
                    )
                  }
                >
                  <Icon name="mail" />{" "}
                  {person.status === "invited"
                    ? "Re-send invite"
                    : "Send reset"}
                </Button>
              ) : null}
              {canDeactivate ? (
                <Button
                  variant="secondary"
                  block
                  ariaBusy={busy}
                  onClick={() =>
                    run(
                      () =>
                        setActive({
                          token,
                          userId: person.id,
                          active: person.status === "deactivated",
                        }),
                      person.status === "deactivated"
                        ? "Account reactivated."
                        : "Account deactivated.",
                    )
                  }
                >
                  {person.status === "deactivated"
                    ? "Reactivate"
                    : "Deactivate"}
                </Button>
              ) : null}
            </div>
          ) : null}
          {feedback}
        </aside>
      </div>
    </>
  );
}

const NO_RULE = { permission: "", effect: "grant", reason: "", expires: "" };

/** Gives or takes one permission, whatever the person's role says. */
function OverrideForm({
  token,
  me,
  person,
}: {
  token: string;
  me: Me;
  person: Person;
}) {
  const setOverride = useMutation(api.people.setOverride);
  const { run, busy, feedback, clear } = useRun();
  const gate = useDateGate();
  const [rule, setRule] = useState(NO_RULE);
  const { markEdited, sendEdits } = useUnsavedChanges({
    same: sameForm(rule, NO_RULE),
  });
  // A picked permission that the new effect cannot use, so it was cleared.
  const [cleared, setCleared] = useState<Permission | null>(null);
  // Read once per mount: "today" only has to be right to the day.
  const [today] = useState(() => dayOf(Date.now()));

  // Some permissions a role may never be granted. They can still be denied.
  const allowed = (effect: string, p: Permission) =>
    effect !== "grant" || !neverGranted(person.role, p);
  const change = (next: Partial<typeof rule>) => {
    if (!busy) clear();
    markEdited();
    setRule((r) => ({ ...r, ...next }));
  };

  const permissionProblem = rule.permission ? null : "Pick a permission.";
  const reasonProblem = rule.reason.trim()
    ? null
    : "Say why this override is needed.";
  // An override that expires has to outlast today; empty means it never does.
  const expiresProblem = dayProblem(rule.expires, {
    notBefore: {
      day: today,
      message:
        "An override cannot expire in the past. Pick today or a later date.",
    },
  });

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) return;
    const ready = gate.ready([
      { id: "override-permission", problem: permissionProblem },
      { id: "override-reason", problem: reasonProblem },
      { id: "override-expires", problem: expiresProblem },
    ]);
    if (!ready) return;
    const saved = await sendEdits(() =>
      run(
        () =>
          setOverride({
            token,
            userId: person.id,
            permission: rule.permission as Permission,
            effect: rule.effect as "grant" | "deny",
            reason: rule.reason,
            // To the end of that day at the shop, wherever this is pressed.
            expiresAt: rule.expires
              ? (dayTimeToInstant(`${rule.expires}T23:59`) ?? undefined)
              : undefined,
          }),
        "Override saved.",
      ),
    );
    if (!saved) return;
    gate.reset();
    // Unless the next one was started meanwhile.
    setRule((now) => (now === rule ? NO_RULE : now));
  };

  return (
    <form aria-labelledby="person-overrides" noValidate onSubmit={save}>
      <div className="admin-grid-2">
        <div>
          <Select
            id="override-permission"
            label="Permission"
            required
            error={boxError(gate, permissionProblem)}
            placeholder="Pick a permission"
            options={me.permissions
              .filter((p) => allowed(rule.effect, p))
              .map((p) => ({ value: p, label: PERMISSION_LABELS[p] }))}
            value={rule.permission}
            onChange={(permission) => {
              setCleared(null);
              change({ permission });
            }}
          />
          <p className={cleared ? "admin-note" : "admin-sr-only"} role="status">
            {cleared
              ? `“${PERMISSION_LABELS[cleared]}” can only be denied to this account, so it was cleared. Pick another permission.`
              : ""}
          </p>
        </div>
        <Select
          label="Effect"
          options={[
            { value: "grant", label: "Grant" },
            { value: "deny", label: "Deny" },
          ]}
          value={rule.effect}
          onChange={(effect) => {
            const picked = rule.permission as Permission | "";
            const drop = picked && !allowed(effect, picked) ? picked : null;
            setCleared(drop);
            change(drop ? { effect, permission: "" } : { effect });
          }}
        />
        <Input
          id="override-reason"
          label="Reason"
          required
          value={rule.reason}
          onChange={(reason) => change({ reason })}
          error={boxError(gate, reasonProblem)}
        />
        <DateField
          id="override-expires"
          label="Expires (optional)"
          value={rule.expires}
          onChange={(expires) => change({ expires })}
          min={today}
          problem={expiresProblem}
          reveal={gate.attempt}
        />
      </div>
      <div className="admin-actions">
        <Button type="submit" ariaBusy={busy}>
          Save override
        </Button>
      </div>
      {feedback}
    </form>
  );
}

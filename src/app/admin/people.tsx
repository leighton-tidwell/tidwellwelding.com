"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { Button, Icon, Input, Select } from "@/components/ds";
import { SHOP_TIME_ZONE } from "@/lib/invoice-dates";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { dayOf, dayProblem } from "../../../convex/lib/dates";
import { unnamed } from "../../../convex/lib/names";
import {
  assignableRoles,
  NO_ROLE_LABEL,
  neverGranted,
  outranks,
  type Permission,
  ROLE_LABELS,
  type Role,
} from "../../../convex/lib/permissions";
import DateField, { useDateGate } from "./date-field";
import { failureText } from "./failure-text";
import { formatDay } from "./figures";
import {
  EmptyState,
  LoadingState,
  monogram,
  PageHeader,
  StatStrip,
  StatusMark,
  TitleBlock,
} from "./shell";
import { mayLeave, useUnsavedChanges } from "./unsaved-changes";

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

/** Runs an async call, keeping its error for display. True when it worked. */
function useRun() {
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const run = async <T,>(
    fn: () => Promise<T>,
    done?: string | ((result: T) => string),
  ) => {
    setError("");
    setNote("");
    try {
      const result = await fn();
      if (done) setNote(typeof done === "string" ? done : done(result));
      return true;
    } catch (err) {
      setError(failureText(err));
      return false;
    }
  };
  const feedback = (
    <>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
      {note ? (
        <p className="admin-note" role="status">
          {note}
        </p>
      ) : null}
    </>
  );
  return { run, feedback, clear: () => setNote("") };
}

const emailed = (r: { emailed: boolean }, what: string) =>
  r.emailed ? `${what} emailed.` : `${what} created, but email is not set up.`;

const displayName = (person: Person) => person.name ?? person.email;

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

export default function People({ token, me }: { token: string; me: Me }) {
  const people = useQuery(api.people.list, { token });
  const [openId, setOpenId] = useState<Id<"adminUsers"> | null>(null);
  const actor: Actor = { role: me.role, permissions: new Set(me.permissions) };
  const open = people?.find((p) => p.id === openId);

  if (open && people) {
    return (
      <PersonDetail
        key={open.id}
        token={token}
        me={me}
        actor={actor}
        person={open}
        people={people}
        onBack={() => {
          if (mayLeave()) setOpenId(null);
        }}
      />
    );
  }

  const count = (status: Person["status"]) =>
    (people ?? []).filter((p) => p.status === status).length;
  const unassigned = (people ?? []).filter((p) => p.role === null).length;
  const canInvite = actor.permissions.has("users.invite");

  return (
    <>
      <PageHeader
        title="People"
        meta={
          people === undefined
            ? "Everyone with an account on this console."
            : `${people.length} ${people.length === 1 ? "account" : "accounts"}`
        }
      />

      {people && people.length > 0 ? (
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
      ) : null}

      <div className={canInvite ? "adm-split adm-split--list" : "adm-stack"}>
        {canInvite ? (
          <InviteCard token={token} actor={actor} people={people ?? []} />
        ) : null}

        <div className={canInvite ? "adm-split__main" : undefined}>
          {people === undefined ? (
            <LoadingState />
          ) : people.length === 0 ? (
            <EmptyState title="No accounts yet">
              Invite the first person with the form.
            </EmptyState>
          ) : (
            <div className="admin-list admin-list--people">
              {people.map((person) => (
                <button
                  key={person.id}
                  type="button"
                  className="admin-row"
                  onClick={() => setOpenId(person.id)}
                >
                  <span className="admin-row__avatar" aria-hidden="true">
                    {monogram(displayName(person))}
                  </span>
                  <span className="admin-row__main">
                    <span className="admin-row__title">
                      {displayName(person)}
                    </span>
                    <span className="admin-row__meta">
                      {[person.title, person.email].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <span className="admin-row__marks">
                    <RoleTag role={person.role} />
                    {person.status !== "active" ? (
                      <StatusMark status={person.status} />
                    ) : null}
                  </span>
                  <Icon name="chevron-right" className="admin-row__chev" />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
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
      .map((p) => ({ value: p.id, label: displayName(p) })),
  ];
}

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
  const { run, feedback } = useRun();
  const blank = { name: "", email: "", title: "", role: "employee" };
  const [form, setForm] = useState(blank);
  const [supervisorId, setSupervisorId] = useState("");
  const roles = actor.permissions.has("roles.assign")
    ? assignableRoles(actor)
    : (["employee"] as Role[]);
  const set = (key: keyof typeof blank) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  return (
    <section
      className="admin-card adm-split__side"
      aria-labelledby="invite-person"
    >
      <h2 className="admin-card__title" id="invite-person">
        Invite someone
      </h2>
      <p className="admin-note admin-card__lede">
        They get an email with a link to set their password. It lasts 72 hours.
      </p>
      <div className="admin-grid-2">
        <Input label="Name" value={form.name} onChange={set("name")} />
        <Input
          label="Email"
          value={form.email}
          onChange={set("email")}
          inputMode="email"
        />
        <Input label="Title" value={form.title} onChange={set("title")} />
        <Select
          label="Role"
          options={roles.map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
          value={form.role}
          onChange={set("role")}
        />
        <Select
          label="Supervisor"
          options={supervisorOptions(people)}
          value={supervisorId}
          onChange={setSupervisorId}
        />
      </div>
      <div className="admin-actions">
        <Button
          block
          onClick={() =>
            run(
              async () => {
                const r = await invite({
                  token,
                  name: form.name,
                  email: form.email,
                  title: form.title || undefined,
                  role: form.role as Role,
                  supervisorId: (supervisorId || undefined) as
                    | Id<"adminUsers">
                    | undefined,
                });
                setForm(blank);
                setSupervisorId("");
                return r;
              },
              (r) => emailed(r, "Invite"),
            )
          }
        >
          <Icon name="plus" /> Send invite
        </Button>
      </div>
      {feedback}
    </section>
  );
}

/** Also on your own account: the first accounts were made without a name. */
function NameCard({ token, person }: { token: string; person: Person }) {
  const setName = useMutation(api.people.setName);
  const { run, feedback, clear } = useRun();
  const { markEdited, startSave } = useUnsavedChanges();
  const gate = useDateGate();
  const [name, setText] = useState(person.name ?? "");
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
          if (!gate.ready([{ id: "full-name", problem }])) return;
          const finishSave = startSave();
          const saved = await run(
            () => setName({ token, userId: person.id, name }),
            "Name saved.",
          );
          if (!saved) return;
          finishSave();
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
            clear();
            setText(next);
          }}
          hint={
            person.name
              ? undefined
              : `No name yet. Others see “${unnamed(person.role)}” until you add one.`
          }
          error={gate.attempt > 0 ? (problem ?? undefined) : undefined}
        />
        <div className="admin-actions">
          <Button type="submit" variant="secondary">
            Save name
          </Button>
        </div>
        {feedback}
      </form>
    </section>
  );
}

function PersonDetail({
  token,
  me,
  actor,
  person,
  people,
  onBack,
}: {
  token: string;
  me: Me;
  actor: Actor;
  person: Person;
  people: Person[];
  onBack: () => void;
}) {
  const sendLink = useAction(api.people.sendLink);
  const setActive = useMutation(api.people.setActive);
  const setRole = useMutation(api.people.setRole);
  const setSupervisor = useMutation(api.people.setSupervisor);
  const setOverride = useMutation(api.people.setOverride);
  const removeOverride = useMutation(api.people.removeOverride);
  const { run, feedback } = useRun();
  const [rule, setRule] = useState({
    permission: "",
    effect: "grant",
    reason: "",
    expires: "",
  });
  // A picked permission that the new effect cannot use, so it was cleared.
  const [cleared, setCleared] = useState("");
  // Read once per mount: "today" only has to be right to the day.
  const [today] = useState(() => dayOf(Date.now()));
  const dates = useDateGate();
  // An override that expires has to outlast today; empty means it never does.
  const expiresProblem = dayProblem(rule.expires, {
    notBefore: {
      day: today,
      message:
        "An override cannot expire in the past. Pick today or a later date.",
    },
  });

  const can = (p: Permission) => actor.permissions.has(p);
  const below = person.id !== me.id && outranks(actor.role, person.role);
  const roles = assignableRoles(actor);
  // Some permissions a role may never be granted. They can still be denied.
  const allowed = (effect: string, p: string) =>
    effect !== "grant" || !neverGranted(person.role, p as Permission);
  const supervisor = people.find((p) => p.id === person.supervisorId);
  const canRename = can("users.manage") && (below || person.id === me.id);
  const canChangeRole = can("roles.assign") && below;
  const canSupervise = can("supervision.manage");
  const canSendLink =
    below &&
    person.status !== "deactivated" &&
    can(person.status === "invited" ? "users.invite" : "users.manage");
  const canDeactivate = below && can("users.manage");
  const canOverride = can("overrides.manage") && below;

  const linkNote =
    person.status === "invited"
      ? person.linkExpiresAt
        ? `Invite link live until ${formatMoment(person.linkExpiresAt)}.`
        : "Invite link expired or used. Send a new one."
      : `Account ${person.status}.`;

  return (
    <>
      <PageHeader
        back={{ label: "All people", onClick: onBack }}
        title={displayName(person)}
        meta={person.title}
      />

      <TitleBlock
        label="Account particulars"
        cells={[
          { label: "Email", value: person.email, wide: true },
          { label: "Role", value: <RoleTag role={person.role} /> },
          { label: "Status", value: <StatusMark status={person.status} /> },
          {
            label: "Supervisor",
            value: supervisor ? displayName(supervisor) : "None",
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
                  <Select
                    label="Role"
                    placeholder={NO_ROLE_LABEL}
                    options={roles.map((r) => ({
                      value: r,
                      label: ROLE_LABELS[r],
                    }))}
                    value={person.role ?? ""}
                    onChange={(role) =>
                      run(
                        () =>
                          setRole({
                            token,
                            userId: person.id,
                            role: role as Role,
                          }),
                        "Role changed. They have been signed out.",
                      )
                    }
                  />
                ) : null}
                {canSupervise ? (
                  <Select
                    label="Supervisor"
                    options={supervisorOptions(people, person.id)}
                    value={person.supervisorId ?? ""}
                    onChange={(id) =>
                      run(
                        () =>
                          setSupervisor({
                            token,
                            userId: person.id,
                            supervisorId: (id ||
                              null) as Id<"adminUsers"> | null,
                          }),
                        "Supervisor saved.",
                      )
                    }
                  />
                ) : null}
              </div>
            </section>
          ) : null}

          <section className="admin-card" aria-labelledby="person-overrides">
            <h2 className="admin-card__title" id="person-overrides">
              Overrides
            </h2>
            {person.overrides.length === 0 ? (
              <p className="admin-note">
                None. This account has exactly its role's permissions.
              </p>
            ) : (
              <div className="admin-list admin-list--overrides">
                {person.overrides.map((o) => (
                  <div key={o.id} className="admin-row">
                    <span className="admin-row__main">
                      <span className="admin-row__title adm-permission">
                        {o.permission}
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
                        onClick={() =>
                          run(() => removeOverride({ token, overrideId: o.id }))
                        }
                      >
                        Remove
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            )}

            {canOverride ? (
              <>
                <div className="admin-grid-2">
                  <Select
                    label="Permission"
                    placeholder="Pick a permission"
                    options={me.permissions.filter((p) =>
                      allowed(rule.effect, p),
                    )}
                    value={rule.permission}
                    onChange={(permission) => {
                      setCleared("");
                      setRule((r) => ({ ...r, permission }));
                    }}
                  />
                  <Select
                    label="Effect"
                    options={[
                      { value: "grant", label: "Grant" },
                      { value: "deny", label: "Deny" },
                    ]}
                    value={rule.effect}
                    onChange={(effect) => {
                      const keep = allowed(effect, rule.permission);
                      setCleared(keep ? "" : rule.permission);
                      setRule((r) => ({
                        ...r,
                        effect,
                        permission: keep ? r.permission : "",
                      }));
                    }}
                  />
                  <Input
                    label="Reason"
                    value={rule.reason}
                    onChange={(reason) => setRule((r) => ({ ...r, reason }))}
                  />
                  <DateField
                    id="override-expires"
                    label="Expires (optional)"
                    value={rule.expires}
                    onChange={(expires) => setRule((r) => ({ ...r, expires }))}
                    min={today}
                    problem={expiresProblem}
                    reveal={dates.attempt}
                  />
                </div>
                <p
                  className={cleared ? "admin-note" : "admin-sr-only"}
                  role="status"
                >
                  {cleared
                    ? `${cleared} can only be denied to this account, so it was cleared. Pick another permission.`
                    : ""}
                </p>
                <div className="admin-actions">
                  <Button
                    disabled={!rule.permission}
                    onClick={() => {
                      const ready = dates.ready([
                        { id: "override-expires", problem: expiresProblem },
                      ]);
                      if (!ready) return;
                      return run(async () => {
                        await setOverride({
                          token,
                          userId: person.id,
                          permission: rule.permission as Permission,
                          effect: rule.effect as "grant" | "deny",
                          reason: rule.reason,
                          expiresAt: rule.expires
                            ? new Date(`${rule.expires}T23:59:59`).getTime()
                            : undefined,
                        });
                        setRule({
                          permission: "",
                          effect: "grant",
                          reason: "",
                          expires: "",
                        });
                      }, "Override saved.");
                    }}
                  >
                    Save override
                  </Button>
                </div>
              </>
            ) : null}
          </section>
        </div>

        <aside
          className="adm-split__side admin-card"
          aria-label="Account actions"
        >
          <h2 className="admin-card__title">Account</h2>
          <p className="admin-note admin-card__lede">{linkNote}</p>
          {canSendLink || canDeactivate ? (
            <div className="admin-actions admin-actions--stack">
              {canSendLink ? (
                <Button
                  variant="secondary"
                  block
                  onClick={() =>
                    run(
                      () => sendLink({ token, userId: person.id }),
                      (r) =>
                        emailed(
                          r,
                          person.status === "invited"
                            ? "New invite"
                            : "Reset link",
                        ),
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
                  onClick={() =>
                    run(() =>
                      setActive({
                        token,
                        userId: person.id,
                        active: person.status === "deactivated",
                      }),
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

"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button, Input } from "@/components/ds";
import { NAME } from "@/lib/business";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { isEmail, SIGN_IN_LINK_SUBJECT } from "../../../convex/emailTemplates";
import type { Root } from "../../../convex/lib/archiveAll";
import {
  ARCHIVE_NEEDS,
  OTHERS_COPIES,
  type Permission,
  ROLE_LABELS,
} from "../../../convex/lib/permissions";
import { shopWeekStart } from "../../../convex/lib/timesheet";
import { ArchiveAll } from "./archive-all";
import { Questions } from "./ask";
import { CustomerDetail, CustomerList } from "./customers";
import { DefaultLists } from "./default-lists";
import { unbroken } from "./figures";
import { focusScreenHeading } from "./focus";
import { type Given, GiveTasks } from "./give-tasks";
import { InvoiceEditor, InvoiceList } from "./invoices";
import { JobDetail, JobList } from "./jobs";
import { filtersOf, isList, SECTION_OF, type View } from "./links";
import {
  configOf,
  type Filters,
  LISTS,
  type ListName,
  tidy,
} from "./list-filters";
import {
  openingSection,
  type Section,
  type SectionId,
  visibleSections,
} from "./nav";
import { Onboarding } from "./onboarding";
import { OnboardingDoor } from "./onboarding-progress";
import Overview from "./overview";
import { PackingSlipEditor, PackingSlipList } from "./packing-slips";
import { PaperPage } from "./paper";
import { PaperAdd } from "./paper-add";
import { PaperList } from "./papers";
import People from "./people";
import { PersonTask } from "./person-task";
import Profile from "./profile";
import { RequestInbox, RequestList } from "./quote-requests";
import { RequiredTask } from "./required-task";
import { RequiredTasks, RequiredTasksCard } from "./required-tasks";
import {
  EditResource,
  NewResource,
  ResourceList,
  ResourcePage,
} from "./resources";
import ShopSettings from "./settings";
import {
  AdminShell,
  type Back,
  Email,
  EmptyState,
  monogram,
  PageHeader,
} from "./shell";
import { QuoteEditor, QuoteList } from "./shop-quotes";
import { nameTab, useKeepTabName } from "./tab-name";
import { TaskList } from "./task-list";
import TimeClock from "./time-clock";
import { endSession, signOutSafely, startSession } from "./unsaved-changes";
import { useAdminSession } from "./use-admin-session";
import {
  forgetSearches,
  listsBefore,
  sameScreen,
  useForgetBetweenPeople,
  useScreens,
  withList,
} from "./use-screens";
import { useSignInLink } from "./use-sign-in-link";
import "./tokens.css";
import "./admin.css";

export default function AdminConsole() {
  useKeepTabName();
  const { token, ready, signIn, signOut } = useAdminSession();
  const logout = useMutation(api.auth.logout);
  const link = useSignInLink(ready, token !== null);
  // Whether the console was on screen before the sign-in form.
  const [left, setLeft] = useState(false);
  useForgetBetweenPeople(ready, token !== null);

  if (!ready) return <div className="adm adm-blank" />;
  return (
    <>
      {token ? (
        <Console
          token={token}
          onEnded={() => {
            endSession();
            setLeft(true);
            signOut();
          }}
          onSignOut={() => {
            // This tab lets go first, so a slow or failed call never keeps the
            // console on screen. Convex sends the call again once the server is
            // back. If the tab closes before that, no copy of the token is left
            // on the device, and the session expires.
            endSession();
            setLeft(true);
            // At once: what a screen still saves when it goes, such as how far
            // a video was watched, has to be sent before the session ends.
            flushSync(signOut);
            forgetSearches();
            logout({ token }).catch(() => {});
          }}
        />
      ) : (
        <LoginScreen
          // A link opened in this tab starts the form again.
          key={link.later}
          focusHeading={left || link.later > 0}
          link={link.code}
          onSignedIn={(next) => {
            startSession();
            signIn(next);
          }}
        />
      )}
      <Questions />
    </>
  );
}

/* ---------------------------------------------------------------- login --- */

const askedAt = unbroken(
  new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }),
);

/** How long the form waits for an answer when it asks for a link. Convex holds a
 * request until there is a connection, so without one it never fails. */
const ASK_WAIT_MS = 10_000;

/** What the form says under its fields, one thing at a time. A new `id` makes a
 * screen reader read it again, also when the words are the same. */
type Message =
  { id: number; alert: string } | { id: number; email: string; at: number };

function LoginScreen({
  focusHeading,
  link,
  onSignedIn,
}: {
  /** After the console, or after a link opened in this tab. What had the focus
   * is gone, so the heading takes it and says where the person is now. */
  focusHeading: boolean;
  /** The code from an emailed sign-in link. */
  link?: string;
  onSignedIn: (token: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusHeading) heading.current?.focus();
  }, [focusHeading]);
  const login = useMutation(api.auth.login);
  const requestLink = useMutation(api.auth.requestSignInLink);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailError, setEmailError] = useState("");
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState<"signing" | "asking" | null>(null);
  // Whether a link by email is offered: only once the email's tries are used up.
  const [offer, setOffer] = useState(false);
  const asked = message && "email" in message ? message : null;

  // After Sign out the tab would still name the last record that was open.
  useEffect(() => {
    nameTab("Admin");
  }, []);

  const alertWith = (alert: string) =>
    setMessage((last) => ({ id: (last?.id ?? 0) + 1, alert }));

  const submit = async () => {
    if (busy) return;
    setBusy("signing");
    setEmailError("");
    if (!asked) setMessage(null);
    try {
      const result = await login({ email: email.trim(), password, link });
      setOffer(result.limited === "email");
      if (result.ok && result.token) {
        onSignedIn(result.token);
      } else if (result.limited === "email") {
        alertWith(
          link
            ? "Too many sign-in attempts. The link you opened doesn’t work for this email address. Check the address, or ask for a new link."
            : "Too many sign-in attempts. Try again later, or ask for a link by email.",
        );
      } else {
        // The server's message is deliberately vague about which field was
        // wrong; the rate-limit case is the one place it says more.
        alertWith(result.error ?? "That email and password did not match.");
      }
    } catch {
      alertWith("Could not reach the server. Check your connection.");
    } finally {
      setBusy(null);
    }
  };

  const ask = async () => {
    if (busy) return;
    const to = email.trim();
    if (!isEmail(to)) {
      setEmailError(
        to
          ? "Enter a valid email address."
          : "Enter your email address, then ask for a link.",
      );
      document.getElementById("sign-in-email")?.focus();
      return;
    }
    setBusy("asking");
    try {
      // A request that is still waiting goes out later. Asking again as well is
      // fine: the server doesn't send a second email for it.
      await Promise.race([
        requestLink({ email: to }),
        new Promise((_, reject) => setTimeout(reject, ASK_WAIT_MS)),
      ]);
      // The server says the same for every address, so this does too.
      setMessage((last) => ({
        id: (last?.id ?? 0) + 1,
        email: to,
        at: Date.now(),
      }));
    } catch {
      alertWith(
        "Could not reach the server. Check your connection, then ask again.",
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="adm admin-gate">
      <form
        className="admin-gate__plate"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="admin-gate__ws">
          <span className="adm-ws__mark" aria-hidden="true">
            {monogram(NAME)}
          </span>
          {NAME}
        </p>
        <h1 className="admin-gate__title" ref={heading} tabIndex={-1}>
          Shop admin
        </h1>
        <p className="admin-gate__sub">
          {link
            ? "You opened your sign-in link. Sign in with the email address we sent it to, and your password."
            : "Sign in to quotes, invoices and slips."}
        </p>

        <div className="admin-gate__fields">
          <Input
            id="sign-in-email"
            label="Email"
            type="email"
            value={email}
            error={emailError}
            onChange={(next) => {
              setEmail(next);
              setEmailError("");
            }}
            autoComplete="username"
          />
          <Input
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
          <Button type="submit" block ariaBusy={busy === "signing"}>
            {busy === "signing" ? "Checking…" : "Sign in"}
          </Button>
          {/* Always here, so a screen reader hears the words change. */}
          <span role="status" className="admin-sr-only">
            {busy ? (busy === "signing" ? "Checking…" : "Asking…") : ""}
          </span>
        </div>

        {message && "alert" in message ? (
          <p className="admin-gate__error" role="alert" key={message.id}>
            {message.alert}
          </p>
        ) : null}
        {/* Always here too, for the same reason. */}
        <div role="status">
          {asked ? (
            <div className="admin-gate__more" key={asked.id}>
              <div className="admin-origin admin-gate__answer">
                <p className="admin-note">
                  <strong>Check your email</strong>
                </p>
                <p className="admin-note">
                  If{" "}
                  <strong>
                    <Email address={asked.email} />
                  </strong>{" "}
                  can sign in here, look for “{SIGN_IN_LINK_SUBJECT}”. It can
                  take a few minutes.
                </p>
                <p className="admin-note">
                  Not there? Look in spam, and for an earlier one. Each link
                  works for 12 hours.
                </p>
                <p className="admin-note">
                  You asked at {askedAt.format(asked.at)}. Still nothing after
                  10 minutes? Ask again.
                </p>
              </div>
            </div>
          ) : null}
        </div>
        {offer ? (
          <div className="admin-gate__more">
            {asked ? null : (
              <p className="admin-note" id="link-offer">
                {link ? "A new link" : "The link"} opens this form with a few
                more tries. You still need your password.
              </p>
            )}
            <Button
              variant="secondary"
              block
              ariaBusy={busy === "asking"}
              ariaDescribedBy={asked ? undefined : "link-offer"}
              onClick={() => void ask()}
            >
              {busy === "asking"
                ? "Asking…"
                : asked
                  ? "Ask again"
                  : "Email me a link"}
            </Button>
          </div>
        ) : null}
      </form>
    </div>
  );
}

/* -------------------------------------------------------------- console --- */

/** Where each section's nav item lands. A section with no screen yet is never
 * visible (see nav.ts), so it needs no entry. */
const HOME_OF: Partial<Record<SectionId, View>> = {
  overview: { name: "overview" },
  jobs: { name: "jobs" },
  invoices: { name: "invoices" },
  requests: { name: "requests" },
  quotes: { name: "quotes" },
  proposals: { name: "proposals" },
  customers: { name: "customers" },
  slips: { name: "slips" },
  people: { name: "people" },
  onboarding: { name: "onboarding" },
  time: { name: "time" },
  settings: { name: "settings" },
  resources: { name: "resources" },
};

/** Whether this account may open a screen. The address may be a link from
 * someone who sees more, or from before a role change. */
function mayOpen(
  view: View,
  sections: Section[],
  can: (permission: Permission) => boolean,
): boolean {
  // Reading one slip takes less than the list asks for: HR opens it from a
  // customer.
  if (view.name === "slip") return can("jobs.read.all");
  if (view.name === "newResource" || view.name === "editResource") {
    return can("resources.manage");
  }
  // The way there, and the way back, is People.
  if (view.name === "person-task") {
    return can("onboarding.manage") && can("users.read");
  }
  if (view.name === "archiveJob" && !can(ARCHIVE_NEEDS.job)) return false;
  if (view.name === "archiveCustomer" && !can(ARCHIVE_NEEDS.customer)) {
    return false;
  }
  // Anyone signed in: it reads and changes only their own details.
  if (view.name === "profile") return true;
  const section = SECTION_OF[view.name];
  return section === null || sections.some((s) => s.id === section);
}

/** The view as this account sees it, without what it can't open inside it:
 * archived records for someone who may not archive them, or balances for
 * someone who sees no money. Only someone who reads other people's hours can
 * open a person on the Time screen. For them that screen always names its week,
 * so a page left open or a link still means that week once a new one starts. */
function asSeen(view: View, can: (permission: Permission) => boolean): View {
  if (isList(view)) {
    const { name } = view;
    return { name, ...tidy(configOf(name, can), view) };
  }
  if (view.name !== "time") return view;
  if (can("time.read.team") || can("time.read.all")) {
    return { ...view, week: view.week ?? shopWeekStart(Date.now()) };
  }
  return view.id === undefined ? view : { name: "time", week: view.week };
}

type Me = NonNullable<FunctionReturnType<typeof api.people.me>>;

function Console({
  token,
  onEnded,
  onSignOut,
}: {
  token: string;
  onEnded: () => void;
  onSignOut: () => void;
}) {
  const me = useQuery(api.people.me, { token });

  // The session ended under us (deactivated, role changed, expired).
  useEffect(() => {
    if (me === null) onEnded();
  }, [me, onEnded]);

  if (!me) return <div className="adm adm-blank" />;
  return <Screens key={me.id} token={token} me={me} onSignOut={onSignOut} />;
}

function Screens({
  token,
  me,
  onSignOut,
}: {
  token: string;
  me: Me;
  onSignOut: () => void;
}) {
  const { view: picked, moved, visit, go, settle } = useScreens(me.id);
  /** The document they published last, and at which visit. */
  const [published, setPublished] = useState<{ id: string; visit: number }>();

  const sections = useMemo(() => {
    const held = new Set(me.permissions);
    return visibleSections((p) => held.has(p)).filter(
      ({ id }) => id !== "resources" || me.seesResources,
    );
  }, [me]);

  const can = (permission: Permission) => me.permissions.includes(permission);
  const opening = openingSection(me.role, sections);
  const refused =
    picked !== null &&
    (!mayOpen(picked, sections, can) ||
      (picked.name === "paper-add" && !me.runsSigning));
  const first = opening && HOME_OF[opening];
  const asked = picked && !refused ? picked : first;
  const view = asked ? asSeen(asked, can) : null;
  const closesTasks = me.role === "owner" || me.role === "developer";
  // One person opens inside Time, which stays the first screen. In People they
  // get their own page in place of the list, and that isn't.
  const onFirst =
    view?.name === first?.name && !(view?.name === "people" && view.id);

  // The screen shown instead of one that is not for them, until they leave it.
  const [instead, setInstead] = useState<View | null>(null);
  if (instead && view && !refused && !sameScreen(instead, view))
    setInstead(null);
  // What they just did on a screen that is gone now, until they leave the one
  // it took them to.
  // `quiet` is for a screen reader only: the page shows it in its own way.
  const [done, setDone] = useState<{
    text: string;
    on: string;
    quiet: boolean;
    given?: Given & { visit: number };
  }>({ text: "", on: "", quiet: false });
  // Back can lead to an older Onboarding, which what they gave isn't about.
  const isOlder = done.given !== undefined && done.given.visit !== visit;
  if (done.text && (view?.name !== done.on || isOlder))
    setDone({ text: "", on: "", quiet: false });
  /** Who is ticked in Progress, by ID, until they are given something. */
  const [ticked, setTicked] = useState<readonly string[]>([]);
  // How each list was last left, for the way back from one of its records.
  const [lists, setLists] = useState(() => listsBefore(me.id));
  const listsNow = withList(lists, view);
  if (listsNow !== lists) setLists(listsNow);

  // The address always says what is on screen, so it can be copied from there.
  useEffect(() => {
    if (!view || sameScreen(picked, view)) return;
    if (refused) setInstead(view);
    settle(view);
  }, [picked, view, refused, settle]);

  /** What a list needs to keep its filters in the address. */
  const filtered = (name: ListName) => ({
    filters: view ? filtersOf(view) : {},
    onFilters: (filters: Filters, how?: { typing: boolean }) =>
      settle({ name, ...filters }, how),
    config: configOf(name, can),
  });
  /** Back to a list the way it was left, also in a new tab. */
  const back = (name: ListName): Back => {
    const to = lists[name] ?? { name };
    return {
      label: name === "resources" ? "Resources" : `All ${LISTS[name].many}`,
      to,
      onOpen: () => go(to),
    };
  };

  const openPapers = () => go({ name: "papers" });
  const toOnboarding: Back = {
    label: "Onboarding",
    to: { name: "onboarding" },
    onOpen: () => go({ name: "onboarding" }),
  };
  const openJob = (id: Id<"jobs">) => go({ name: "job", id });
  const openRequest = (id: Id<"quoteRequests">) => go({ name: "request", id });
  const openQuote = (id: Id<"shopQuotes">) => go({ name: "quote", id });
  const openProposal = (id: Id<"shopQuotes">) => go({ name: "proposal", id });
  const openInvoice = (id: Id<"invoices">) => go({ name: "invoice", id });
  const openSlip = (id: Id<"packingSlips">) => go({ name: "slip", id });
  const openResource = (id: Id<"resources">) => go({ name: "resource", id });
  const openCustomer = (id: Id<"customers">) => go({ name: "customer", id });
  const openRoot = (root: Root) =>
    root.kind === "job" ? openJob(root.id) : openCustomer(root.id);
  // Only offered to someone the server would let through.
  const readJob = can("jobs.read.all") ? openJob : undefined;
  const readCustomer = can("businesses.read") ? openCustomer : undefined;

  return (
    <AdminShell
      workspace={NAME}
      sections={sections}
      current={(view && SECTION_OF[view.name]) ?? undefined}
      homes={HOME_OF}
      person={{ name: me.name, role: ROLE_LABELS[me.role] }}
      onNavigate={(to) => go(asSeen(to, can))}
      onSignOut={() => signOutSafely(onSignOut)}
      moved={moved}
      visit={visit}
      screenKey={
        view === null
          ? "none"
          : // A person's week opens inside the Time screen, which stays, and so
            // does one of the default lists beside the others.
            "id" in view &&
              view.name !== "time" &&
              view.name !== "onboarding-lists"
            ? `${view.name}:${view.id}`
            : view.name
      }
      news={
        <p
          className={
            instead || (done.text && !done.quiet)
              ? "adm-archived"
              : "admin-sr-only"
          }
          role="status"
        >
          {instead
            ? "Your account can't open that page, so this one is shown instead. If you need it, ask an owner or HR."
            : done.text}
        </p>
      }
    >
      {onFirst && (
        <RequiredTasksCard token={token} onOpen={() => go({ name: "tasks" })} />
      )}
      {onFirst &&
        view?.name !== "onboarding" &&
        can("onboarding.manage") &&
        // Who has Settings finds the parts of onboarding there. This page is in
        // their menu.
        !can("settings.shop") && <OnboardingDoor token={token} onOpen={go} />}
      {view?.name === "tasks" && (
        <RequiredTasks
          token={token}
          closesTasks={closesTasks}
          atOptional={view.id === "optional-videos"}
          onOpen={(id) => go({ name: "task", id })}
        />
      )}
      {view?.name === "task" && (
        <RequiredTask
          token={token}
          id={view.id}
          closesTasks={closesTasks}
          back={{
            label: "Your required tasks",
            to: { name: "tasks" },
            onOpen: () => go({ name: "tasks" }),
          }}
          onOpen={go}
        />
      )}
      {view === null && (
        <>
          <PageHeader title="Admin" />
          <EmptyState title="No sections are open to this account yet">
            An owner or HR can change what this account sees under People.
          </EmptyState>
        </>
      )}
      {view?.name === "overview" && (
        <Overview token={token} readsJobs={can("jobs.read.all")} onOpen={go} />
      )}
      {view?.name === "jobs" && (
        <JobList
          token={token}
          permissions={me.permissions}
          onOpen={openJob}
          {...filtered("jobs")}
        />
      )}
      {view?.name === "job" && (
        <JobDetail
          token={token}
          id={view.id}
          canArchive={can("jobs.write")}
          back={back("jobs")}
          onOpenRequest={openRequest}
          onOpenQuote={openQuote}
          onOpenProposal={openProposal}
          onOpenInvoice={openInvoice}
          onOpenSlip={openSlip}
          onOpenCustomer={openCustomer}
          onArchive={() => go({ name: "archiveJob", id: view.id })}
          onOpenRoot={openRoot}
        />
      )}
      {(view?.name === "archiveJob" || view?.name === "archiveCustomer") && (
        <ArchiveAll
          token={token}
          root={
            view.name === "archiveJob"
              ? { kind: "job", id: view.id }
              : { kind: "customer", id: view.id }
          }
          onOpen={go}
          back={back(view.name === "archiveJob" ? "jobs" : "customers")}
          onDone={({ label, archived, alone }) => {
            const on = view.name === "archiveJob" ? "job" : "customer";
            const rest = archived
              ? ", with everything on it"
              : ", with all that was archived with it";
            setDone({
              text: `${label} is ${archived ? "archived" : "restored"}${alone ? "" : rest}.`,
              on,
              // Its page has a notice of its own while it is archived.
              quiet: archived,
            });
            // In place of this screen, which Back would open to undo it.
            settle({ name: on, id: view.id } as View);
          }}
        />
      )}
      {view?.name === "people" && (
        <People
          token={token}
          me={me}
          openId={view.id}
          onOpen={(id) => go({ name: "people", id })}
          back={back("people")}
          onGone={() => settle({ name: "people" })}
          onOpenTask={(id, person) => go({ name: "person-task", id, person })}
          onOpenOnboarding={
            can("onboarding.manage")
              ? () => go({ name: "onboarding", id: "not-given" })
              : undefined
          }
          {...filtered("people")}
        />
      )}
      {view?.name === "person-task" && (
        <PersonTask
          token={token}
          me={me}
          id={view.id}
          personId={view.person}
          onOpenPerson={() => go({ name: "people", id: view.person })}
        />
      )}
      {view?.name === "onboarding" && (
        <Onboarding
          token={token}
          opensPeople={can("users.read")}
          opensNotGiven={view.id !== undefined}
          onOpen={go}
          given={done.given}
          ticked={ticked}
          onTicked={setTicked}
        />
      )}
      {view?.name === "onboarding-give" && (
        <GiveTasks
          token={token}
          me={me}
          back={toOnboarding}
          onOpenPapers={openPapers}
          start={ticked}
          onGiven={(given) => {
            flushSync(() => {
              setTicked([]);
              setDone({
                text: [given.title, given.more].filter(Boolean).join(" "),
                on: "onboarding",
                // Onboarding shows it under its heading.
                quiet: true,
                given: { ...given, visit },
              });
              // In place of this page, which Back would open to give it again.
              settle({ name: "onboarding" });
            });
            // This page can be the first one they opened, and then the next one
            // doesn't take the focus by itself.
            focusScreenHeading();
          }}
        />
      )}
      {view?.name === "onboarding-lists" && (
        <DefaultLists
          token={token}
          openId={view.id}
          back={toOnboarding}
          runsSigning={me.runsSigning}
          visit={visit}
          onOpen={go}
          onSettle={settle}
        />
      )}
      {view?.name === "task-list" && (
        <TaskList
          token={token}
          back={toOnboarding}
          onOpen={go}
          seesResources={sections.some(({ id }) => id === "resources")}
        />
      )}
      {view?.name === "papers" && (
        <PaperList
          token={token}
          opensCopies={can(OTHERS_COPIES)}
          back={toOnboarding}
          onOpen={(id) => go({ name: "paper", id })}
          onAdd={me.runsSigning ? () => go({ name: "paper-add" }) : undefined}
        />
      )}
      {view?.name === "paper-add" && (
        <PaperAdd
          key={view.id ?? "new"}
          token={token}
          back={{
            label: "Documents",
            to: { name: "papers" },
            onOpen: openPapers,
          }}
          changes={view.id}
          onCancel={() =>
            go(view.id ? { name: "paper", id: view.id } : { name: "papers" })
          }
          onSaved={(id) => {
            if (view.id) {
              setDone({
                text: "You changed it. Look at both files again.",
                on: "paper",
                quiet: false,
              });
            }
            go({ name: "paper", id });
          }}
        />
      )}
      {view?.name === "paper" && (
        <PaperPage
          hasGivePermission={can("onboarding.give.anyone")}
          token={token}
          id={view.id}
          back={{
            label: "Documents",
            to: { name: "papers" },
            onOpen: openPapers,
          }}
          onOpenPeople={
            can("users.read") ? () => go({ name: "people" }) : undefined
          }
          fresh={published?.id === view.id && published.visit === visit}
          onChange={
            me.runsSigning
              ? () => go({ name: "paper-add", id: view.id })
              : undefined
          }
          onGone={(text) => {
            setDone({ text, on: "papers", quiet: false });
            // In place of its page, which Back would open to show nothing.
            settle({ name: "papers" });
          }}
          onPublished={(id) => {
            setDone({ text: "", on: "", quiet: false });
            setPublished({ id, visit });
            // In place of the loaded one, which is gone from its list.
            settle({ name: "paper", id });
          }}
        />
      )}
      {view?.name === "time" && (
        <TimeClock
          token={token}
          me={me}
          openId={view.id}
          week={view.week}
          onOpen={(open) => go({ name: "time", ...open })}
          onGone={() => settle({ name: "time", week: view.week })}
        />
      )}
      {view?.name === "requests" && (
        <RequestList
          token={token}
          onOpen={openRequest}
          {...filtered("requests")}
        />
      )}
      {view?.name === "request" && (
        <RequestInbox
          token={token}
          onOpenRoot={openRoot}
          id={view.id}
          canSaveCustomer={can("businesses.write")}
          canMakeQuote={can("financials.write")}
          canArchive={can("quotes.inbox")}
          back={back("requests")}
          onOpenCustomer={openCustomer}
          onOpenQuote={openQuote}
        />
      )}
      {view?.name === "quotes" && (
        <QuoteList
          kind="quote"
          token={token}
          {...filtered("quotes")}
          onOpen={openQuote}
          onOpenJobs={readJob ? () => go({ name: "jobs" }) : undefined}
        />
      )}
      {view?.name === "proposals" && (
        <QuoteList
          key="proposals"
          kind="proposal"
          token={token}
          {...filtered("proposals")}
          onOpen={openProposal}
          onOpenJobs={readJob ? () => go({ name: "jobs" }) : undefined}
        />
      )}
      {(view?.name === "quote" || view?.name === "proposal") && (
        <QuoteEditor
          kind={view.name}
          token={token}
          onOpenRoot={openRoot}
          id={view.id}
          back={back}
          onOpenInvoice={openInvoice}
          onOpenRequest={openRequest}
          onOpenJob={readJob}
          onOpenCustomer={readCustomer}
        />
      )}
      {view?.name === "invoices" && (
        <InvoiceList
          token={token}
          onOpen={openInvoice}
          canCreate={can("financials.write") && can("businesses.read")}
          {...filtered("invoices")}
        />
      )}
      {view?.name === "invoice" && (
        <InvoiceEditor
          token={token}
          onOpenRoot={openRoot}
          id={view.id}
          canMakeSlip={can("jobs.write") && can("jobs.read.all")}
          back={back("invoices")}
          onOpenQuote={openQuote}
          onOpenProposal={openProposal}
          onOpenSlip={openSlip}
          onOpenJob={readJob}
          onOpenCustomer={readCustomer}
        />
      )}
      {view?.name === "customers" && (
        <CustomerList
          token={token}
          {...filtered("customers")}
          canAdd={can("businesses.write")}
          onOpen={openCustomer}
        />
      )}
      {view?.name === "customer" && (
        <CustomerDetail
          token={token}
          id={view.id}
          canEdit={can("businesses.write")}
          back={back("customers")}
          onOpenJob={openJob}
          onOpenQuote={openQuote}
          onOpenProposal={openProposal}
          onOpenInvoice={openInvoice}
          onOpenSlip={openSlip}
          onOpenInvoices={go}
          onArchive={() => go({ name: "archiveCustomer", id: view.id })}
          onOpenRoot={openRoot}
        />
      )}
      {view?.name === "slips" && (
        <PackingSlipList
          token={token}
          onOpen={openSlip}
          readsCustomers={can("businesses.read")}
          {...filtered("slips")}
        />
      )}
      {view?.name === "slip" && (
        <PackingSlipEditor
          token={token}
          onOpenRoot={openRoot}
          id={view.id}
          canEdit={can("jobs.write")}
          back={back(
            sections.some((s) => s.id === "slips") ? "slips" : "customers",
          )}
          onOpenInvoice={can("financials.read") ? openInvoice : undefined}
          canMakeInvoice={can("financials.write")}
        />
      )}
      {view?.name === "settings" && (
        <ShopSettings
          token={token}
          onOpenSetUp={can("onboarding.manage") ? go : undefined}
        />
      )}
      {view?.name === "profile" && <Profile token={token} onOpen={go} />}

      {view?.name === "resources" && (
        <ResourceList
          token={token}
          {...filtered("resources")}
          onOpen={openResource}
          onAdd={() => go({ name: "newResource" })}
        />
      )}
      {view?.name === "resource" && (
        <ResourcePage
          token={token}
          id={view.id}
          back={back("resources")}
          onEdit={(id) => go({ name: "editResource", id })}
          onDeleted={(name) => {
            setDone({
              text: `“${name}” was deleted.`,
              on: "resources",
              quiet: false,
            });
            go({ name: "resources" });
          }}
        />
      )}
      {view?.name === "newResource" && (
        <NewResource
          token={token}
          back={back("resources")}
          onSaved={openResource}
        />
      )}
      {view?.name === "editResource" && (
        <EditResource
          token={token}
          id={view.id}
          back={back("resources")}
          onOpen={openResource}
        />
      )}
    </AdminShell>
  );
}

"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Input } from "@/components/ds";
import { NAME } from "@/lib/business";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { Permission } from "../../../convex/lib/permissions";
import { dropQuestions, Questions } from "./ask";
import { CustomerDetail, CustomerList } from "./customers";
import { InvoiceEditor, InvoiceList } from "./invoices";
import { JobDetail, JobList } from "./jobs";
import {
  openingSection,
  type Section,
  type SectionId,
  visibleSections,
} from "./nav";
import { PackingSlipEditor, PackingSlipList } from "./packing-slips";
import People from "./people";
import { RequestInbox, RequestList } from "./quote-requests";
import { AdminShell, EmptyState, monogram } from "./shell";
import { QuoteEditor, QuoteList } from "./shop-quotes";
import TimeClock from "./time-clock";
import { signOutSafely, startSession } from "./unsaved-changes";
import { useAdminSession } from "./use-admin-session";
import { sameScreen, useScreens } from "./use-screens";
import "./tokens.css";
import "./admin.css";

type View =
  | { name: "jobs" }
  | { name: "job"; id: Id<"jobs"> }
  | { name: "invoices" }
  | { name: "requests" }
  | { name: "request"; id: Id<"quoteRequests"> }
  | { name: "quotes" }
  | { name: "quote"; id: Id<"shopQuotes"> }
  | { name: "customers" }
  | { name: "customer"; id: Id<"customers"> }
  | { name: "invoice"; id: Id<"invoices"> }
  | { name: "slips" }
  | { name: "slip"; id: Id<"packingSlips"> }
  | { name: "people"; id?: Id<"adminUsers"> }
  | { name: "time"; id?: Id<"adminUsers">; week?: number };

export default function AdminConsole() {
  const { token, ready, signIn, signOut } = useAdminSession();
  const logout = useMutation(api.auth.logout);
  // Whether the console was on screen before the sign-in form.
  const [left, setLeft] = useState(false);

  if (!ready) return <div className="adm adm-blank" />;
  return (
    <>
      {token ? (
        <Console
          token={token}
          onEnded={() => {
            // A question is about the screen that is going away.
            dropQuestions();
            setLeft(true);
            signOut();
          }}
          onSignOut={() => {
            // This tab lets go first, so a slow or failed call never keeps the
            // console on screen. Convex sends the call again once the server is
            // back. If the tab closes before that, no copy of the token is left
            // on the device, and the session expires.
            setLeft(true);
            signOut();
            logout({ token }).catch(() => {});
          }}
        />
      ) : (
        <LoginScreen
          afterConsole={left}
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

function LoginScreen({
  afterConsole,
  onSignedIn,
}: {
  /** The button that had the focus went with the console, so the heading takes
   * it and says where the person is now. */
  afterConsole: boolean;
  onSignedIn: (token: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (afterConsole) heading.current?.focus();
  }, [afterConsole]);
  const login = useMutation(api.auth.login);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // After Sign out the tab would still name the last record that was open.
  useEffect(() => {
    document.title = `Admin | ${NAME}`;
  }, []);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await login({ email: email.trim(), password });
      if (result.ok && result.token) {
        onSignedIn(result.token);
      } else {
        // The server's message is deliberately vague about which field was
        // wrong; the rate-limit case is the one place it says more.
        setError(result.error ?? "That email and password did not match.");
      }
    } catch {
      setError("Could not reach the server. Check your connection.");
    } finally {
      setBusy(false);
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
          Sign in to quotes, invoices and slips.
        </p>

        <div className="admin-gate__fields">
          <Input
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            autoComplete="username"
          />
          <Input
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
          <Button type="submit" block ariaBusy={busy}>
            {busy ? "Checking…" : "Sign in"}
          </Button>
        </div>

        {error ? (
          <p className="admin-gate__error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}

/* -------------------------------------------------------------- console --- */

/** Which nav section a screen belongs to, so detail screens keep their
 * section lit. */
const SECTION_OF: Record<View["name"], SectionId> = {
  jobs: "jobs",
  job: "jobs",
  invoices: "invoices",
  invoice: "invoices",
  requests: "requests",
  request: "requests",
  quotes: "quotes",
  quote: "quotes",
  customers: "customers",
  customer: "customers",
  slips: "slips",
  slip: "slips",
  people: "people",
  time: "time",
};

/** Where each section's nav item lands. A section with no screen yet is never
 * visible (see nav.ts), so it needs no entry. */
const HOME_OF: Partial<Record<SectionId, View>> = {
  jobs: { name: "jobs" },
  invoices: { name: "invoices" },
  requests: { name: "requests" },
  quotes: { name: "quotes" },
  customers: { name: "customers" },
  slips: { name: "slips" },
  people: { name: "people" },
  time: { name: "time" },
};

/** Whether this account can still open a screen. One restored by a refresh may
 * be from an older release or from before a role change. */
function mayOpen(
  view: View,
  sections: Section[],
  can: (permission: Permission) => boolean,
): boolean {
  if (!Object.hasOwn(SECTION_OF, view.name)) return false;
  const section = SECTION_OF[view.name];
  // Reading slips takes less than the nav item asks for: HR opens them from a
  // customer.
  if (section === "slips") return can("jobs.read.all");
  return sections.some((s) => s.id === section);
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
  const { view: picked, moved, go } = useScreens<View>(me.id);

  const sections = useMemo(() => {
    const held = new Set(me.permissions);
    return visibleSections((p) => held.has(p));
  }, [me]);

  const can = (permission: Permission) => me.permissions.includes(permission);
  const opening = openingSection(me.role, sections);
  const view =
    picked && mayOpen(picked, sections, can)
      ? picked
      : ((opening && HOME_OF[opening]) ?? null);

  const openJob = (id: Id<"jobs">) => go({ name: "job", id });
  const openRequest = (id: Id<"quoteRequests">) => go({ name: "request", id });
  const openQuote = (id: Id<"shopQuotes">) => go({ name: "quote", id });
  const openInvoice = (id: Id<"invoices">) => go({ name: "invoice", id });
  const openSlip = (id: Id<"packingSlips">) => go({ name: "slip", id });
  const openCustomer = (id: Id<"customers">) => go({ name: "customer", id });
  // Only offered to someone the server would let through.
  const readJob = can("jobs.read.all") ? openJob : undefined;
  const readCustomer = can("businesses.read") ? openCustomer : undefined;

  return (
    <AdminShell
      workspace={NAME}
      sections={sections}
      current={view ? SECTION_OF[view.name] : undefined}
      onNavigate={(id) => {
        const home = HOME_OF[id];
        // The opening screen is not in `picked`, so `go` cannot tell that it
        // is already showing.
        if (home && !sameScreen(view, home)) go(home);
      }}
      onSignOut={() => signOutSafely(onSignOut)}
      moved={moved}
      screenKey={
        view === null
          ? "none"
          : // A person's week opens inside the Time screen, which stays.
            "id" in view && view.name !== "time"
            ? `${view.name}:${view.id}`
            : view.name
      }
    >
      {view === null && (
        <EmptyState title="No sections are open to this account yet">
          An owner or HR can change what this account sees under People.
        </EmptyState>
      )}
      {view?.name === "jobs" && (
        <JobList token={token} permissions={me.permissions} onOpen={openJob} />
      )}
      {view?.name === "job" && (
        <JobDetail
          token={token}
          id={view.id}
          onBack={() => go({ name: "jobs" })}
          onOpenRequest={openRequest}
          onOpenQuote={openQuote}
          onOpenInvoice={openInvoice}
          onOpenSlip={openSlip}
          onOpenCustomer={openCustomer}
        />
      )}
      {view?.name === "people" && (
        <People
          token={token}
          me={me}
          openId={view.id}
          onOpen={(id) => go({ name: "people", id })}
        />
      )}
      {view?.name === "time" && (
        <TimeClock
          token={token}
          me={me}
          openId={view.id}
          week={view.week}
          onOpen={(open) => go({ name: "time", ...open })}
        />
      )}
      {view?.name === "requests" && (
        <RequestList token={token} onOpen={openRequest} />
      )}
      {view?.name === "request" && (
        <RequestInbox
          token={token}
          id={view.id}
          canSaveCustomer={can("businesses.write")}
          canMakeQuote={can("financials.write")}
          onBack={() => go({ name: "requests" })}
          onOpenCustomer={openCustomer}
          onOpenQuote={openQuote}
        />
      )}
      {view?.name === "quotes" && (
        <QuoteList
          token={token}
          onOpen={openQuote}
          onOpenJobs={readJob ? () => go({ name: "jobs" }) : undefined}
        />
      )}
      {view?.name === "quote" && (
        <QuoteEditor
          token={token}
          id={view.id}
          onBack={() => go({ name: "quotes" })}
          onOpenInvoice={openInvoice}
          onOpenRequest={openRequest}
          onOpenJob={readJob}
          onOpenCustomer={readCustomer}
        />
      )}
      {view?.name === "invoices" && (
        <InvoiceList token={token} onOpen={openInvoice} />
      )}
      {view?.name === "invoice" && (
        <InvoiceEditor
          token={token}
          id={view.id}
          onBack={() => go({ name: "invoices" })}
          onOpenQuote={openQuote}
          onOpenSlip={openSlip}
          onOpenJob={readJob}
          onOpenCustomer={readCustomer}
        />
      )}
      {view?.name === "customers" && (
        <CustomerList
          token={token}
          canAdd={can("businesses.write")}
          onOpen={openCustomer}
        />
      )}
      {view?.name === "customer" && (
        <CustomerDetail
          token={token}
          id={view.id}
          canEdit={can("businesses.write")}
          onBack={() => go({ name: "customers" })}
          onOpenJob={openJob}
          onOpenQuote={openQuote}
          onOpenInvoice={openInvoice}
          onOpenSlip={openSlip}
        />
      )}
      {view?.name === "slips" && (
        <PackingSlipList token={token} onOpen={openSlip} />
      )}
      {view?.name === "slip" && (
        <PackingSlipEditor
          token={token}
          id={view.id}
          onBack={() => go({ name: "slips" })}
          onOpenInvoice={can("financials.read") ? openInvoice : undefined}
          canMakeInvoice={can("financials.write")}
        />
      )}
    </AdminShell>
  );
}

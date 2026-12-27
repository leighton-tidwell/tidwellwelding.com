"use client";

import { useConvexConnectionState } from "convex/react";
import {
  Component,
  createContext,
  type ErrorInfo,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button, Icon } from "@/components/ds";
import { AccountMenu, type Person } from "./account-menu";
import { isAsking } from "./ask";
import { useDoubleClickGuard } from "./double-click";
import { splitMoney } from "./figures";
import { keepFocusInView } from "./focus";
import { ScreenLink, type View } from "./links";
import { LockedSide } from "./locked-side";
import { monogram } from "./monogram";
import { groupSections, type Section, type SectionId } from "./nav";
import { nameTab } from "./tab-name";
import { useTimeSends } from "./unsaved-changes";
import { useSlow } from "./use-slow";

export { monogram };

/** True once the person has moved between screens, or the console opened or
 * closed around this one. The first screen leaves the focus where the browser
 * put it; every later one takes it. */
const MovedContext = createContext(false);

/**
 * The console's frame. One nav element serves both layouts. From 900px up
 * it is a sidebar, with the sections under group headings. Below that, the
 * same sidebar slides in as a drawer from a menu button in the top bar, so
 * the phone holds as many sections as the desktop does. Rendering it once
 * keeps every section a single control for assistive tech and for the e2e
 * suite. Profile, Settings and Sign out are in the account menu, at any width.
 * While `locked`, `LockedSide` takes the place of all of it.
 */
export function AdminShell({
  workspace,
  sections,
  homes,
  current,
  person,
  onNavigate,
  onSignOut,
  moved,
  visit,
  screenKey,
  locked = false,
  ownTimeWords = current === "time",
  news,
  children,
}: {
  workspace: string;
  sections: readonly Section[];
  /** Where each section's item lands. */
  homes: Partial<Record<SectionId, View>>;
  /** The lit section, or the profile, which lights none; undefined on a screen
   * in no section, or when no section is open to the viewer. */
  current: SectionId | "profile" | undefined;
  /** Who is signed in. */
  person: Person;
  onNavigate: (to: View) => void;
  onSignOut: () => void;
  /** Whether a new title takes the focus: this screen was reached from another
   * one, or the console opened or closed around it. */
  moved: boolean;
  /** Counts the screens gone to, from useScreens. */
  visit: number;
  /** Changes whenever the screen does, so a failed screen recovers on
   * navigation rather than staying stuck on its error. */
  screenKey: string;
  /** While it is, the sidebar holds only the way to the tasks and Sign out. */
  locked?: boolean;
  /** This screen says itself when a punch or its location is slow. */
  ownTimeWords?: boolean;
  /** Over every screen, and kept while they change: a screen reader reads out
   * words that come into it, but not a region that arrives with its words. */
  news?: ReactNode;
  children: ReactNode;
}) {
  // One at a time: the drawer with the sections, or the account menu.
  const [panel, setPanel] = useState<"sections" | "account" | null>(null);
  const menuOpen = panel === "sections";
  const menuButton = useRef<HTMLButtonElement>(null);
  const accountButton = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);

  // The account menu has Settings. It is still a section: some people have no
  // other, and their console opens on it.
  const listed = sections.filter(({ id }) => id !== "settings");

  useDoubleClickGuard();

  // Back can change the screen under the account menu. Closed in that same
  // draw, or the new screen's title is still inert when it takes the focus.
  const [visited, setVisited] = useState(visit);
  if (visited !== visit) {
    setVisited(visit);
    if (panel === "account") setPanel(null);
  }
  // Its buttons go, and the page behind it must not stay inert.
  if (locked && panel) setPanel(null);

  const closePanel = useCallback(() => {
    setPanel(null);
    // The bar is sticky, and a plain focus() takes the page back to the top.
    (panel === "account" ? accountButton : menuButton).current?.focus({
      preventScroll: true,
    });
  }, [panel]);

  /** Closes the menu first, so that a question about unsaved changes gives the
   * focus back to its button and not to a row that is gone. */
  const fromAccount = (choose: () => void) => {
    closePanel();
    choose();
  };

  // While the drawer or the account menu is open, Escape closes it. The page
  // behind is inert (below), so Tab skips it; on a computer it can still reach
  // a section, which closes the menu. The menu takes the focus by itself; in
  // the drawer it starts on the current section.
  useEffect(() => {
    if (!panel) return;
    if (panel === "sections") {
      const target =
        nav.current?.querySelector<HTMLElement>('[aria-current="page"]') ??
        nav.current?.querySelector<HTMLElement>("a") ??
        menuButton.current;
      target?.focus();
    }
    const onKey = (event: KeyboardEvent) => {
      // A question over it closes first, and gives the focus back to it.
      if (event.key !== "Escape" || isAsking()) return;
      closePanel();
    };
    const wide = window.matchMedia("(min-width: 900px)");
    // The scrim is behind the sidebar, so it misses a click on an empty part.
    // A section's link closes the menu by itself.
    const onClick = ({ target }: MouseEvent) => {
      if (panel !== "account" || !wide.matches) return;
      if (!(target instanceof Element) || !target.closest(".adm-side")) return;
      if (!target.closest(".adm-account-area, a")) closePanel();
    };
    // Either way, or the account menu would jump to its place in the other
    // layout.
    const onResize = () =>
      setPanel((open) => (open === "account" ? null : open));
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    wide.addEventListener("change", onResize);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
      wide.removeEventListener("change", onResize);
    };
  }, [panel, closePanel]);

  return (
    <div className={menuOpen ? "adm adm-app adm-app--menu" : "adm adm-app"}>
      <Side
        locked={
          locked && (
            <LockedSide
              workspace={workspace}
              onNavigate={onNavigate}
              onSignOut={onSignOut}
            />
          )
        }
      >
        <button
          ref={menuButton}
          type="button"
          className="adm-menu-btn"
          aria-label="Menu"
          aria-expanded={menuOpen}
          aria-controls="adm-nav"
          onClick={() => (menuOpen ? closePanel() : setPanel("sections"))}
        >
          <Icon name={menuOpen ? "x" : "menu"} size={22} strokeWidth={1.75} />
        </button>
        <div className="adm-ws">
          <span className="adm-ws__mark" aria-hidden="true">
            {monogram(workspace)}
          </span>
          <span className="adm-ws__text">
            <span className="adm-ws__name">{workspace}</span>
            <span className="adm-ws__sub">Shop admin</span>
          </span>
        </div>
        <nav
          className="adm-nav"
          id="adm-nav"
          aria-label="Sections"
          ref={nav}
          // A section reached with Tab, from either end. The account menu can
          // cover it.
          onFocus={() => setPanel((open) => (open === "account" ? null : open))}
        >
          {groupSections(listed).map((group) => (
            <div className="adm-nav__group" key={group.id}>
              {group.label && (
                <p className="adm-nav__heading" aria-hidden="true">
                  {group.label}
                </p>
              )}
              <ul className="adm-nav__list">
                {group.sections.map((section) => {
                  const on = section.id === current;
                  const home = homes[section.id];
                  if (!home) return null;
                  return (
                    <li key={section.id}>
                      <ScreenLink
                        to={home}
                        className="adm-nav__item"
                        aria-current={on ? "page" : undefined}
                        onOpen={() => {
                          // After a question about unsaved changes the focus
                          // comes back to this link, or to the menu's button
                          // if the click did not focus the link, as in Safari.
                          if (panel === "account") {
                            if (nav.current?.contains(document.activeElement))
                              setPanel(null);
                            else closePanel();
                          }
                          onNavigate(home);
                          if (menuOpen) closePanel();
                        }}
                      >
                        <Icon
                          name={section.icon}
                          size={20}
                          strokeWidth={1.75}
                        />
                        <span className="adm-nav__label">{section.label}</span>
                      </ScreenLink>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <AccountMenu
          person={person}
          settings={
            sections.some(({ id }) => id === "settings")
              ? homes.settings
              : undefined
          }
          current={
            current === "profile" || current === "settings"
              ? current
              : undefined
          }
          open={panel === "account"}
          button={accountButton}
          onToggle={() =>
            panel === "account" ? closePanel() : setPanel("account")
          }
          onOpen={(to) => fromAccount(() => onNavigate(to))}
          onSignOut={() => fromAccount(onSignOut)}
        />
      </Side>
      {panel ? (
        <button
          type="button"
          className={menuOpen ? "adm-scrim" : "adm-scrim adm-scrim--account"}
          aria-label="Close menu"
          tabIndex={-1}
          onClick={closePanel}
        />
      ) : null}
      <main
        id="adm-main"
        className="adm-main"
        inert={panel !== null}
        // A browser leaves a tall box as it is when part of it can be seen, so
        // on a phone the lines typed first could be behind the bar with the
        // total.
        onFocus={(event) => {
          if (
            event.target instanceof HTMLTextAreaElement &&
            window.matchMedia("(max-width: 899.98px)").matches
          )
            keepFocusInView();
        }}
      >
        <SlowSave onTime={ownTimeWords} />
        <ScreenTitle
          key={`title ${screenKey}`}
          name={sections.find(({ id }) => id === current)?.label}
        />
        {news}
        <MovedContext value={moved}>
          <ScreenBoundary key={screenKey}>{children}</ScreenBoundary>
        </MovedContext>
      </main>
    </div>
  );
}

/** The page beside it stays as it is when `locked` takes the place of the rest. */
function Side({
  locked,
  children,
}: {
  locked: ReactNode;
  children: ReactNode;
}) {
  return (
    <header className={locked ? "adm-side adm-side--locked" : "adm-side"}>
      {locked || children}
    </header>
  );
}

/** Names the tab after the section until the screen has a heading of its own.
 * A record still loading would otherwise go by the name of the last screen. */
function ScreenTitle({ name }: { name: string | undefined }) {
  const [first] = useState(name);
  useLayoutEffect(() => {
    nameTab(first);
  }, [first]);
  return null;
}

/** Says that a change is still on its way: with no connection it waits here,
 * and only here, until there is one. The Time screen has words of its own for a
 * punch and its location, so those don't count there. */
function SlowSave({ onTime }: { onTime: boolean }) {
  const waiting = useConvexConnectionState().inflightMutations;
  const timeSends = useTimeSends();
  const slow = useSlow(waiting > (onTime ? timeSends : 0));
  // Said once that notice goes, until the next change is sent.
  const [told, setTold] = useState(false);
  if (slow && !told) setTold(true);
  if (told && !slow && waiting > 0) setTold(false);
  // It opens over the top of the page, maybe over the box being typed in.
  useEffect(() => {
    if (slow) keepFocusInView();
  }, [slow]);
  return (
    <div className="adm-slow" role="status">
      {slow ? (
        <p>Not saved yet. Keep this page open.</p>
      ) : told ? (
        // Not "saved": the server may have refused it, and the form says so.
        <span className="admin-sr-only">Nothing is waiting to send now.</span>
      ) : null}
    </div>
  );
}

/** The figures a list opens with: what is outstanding, what is waiting. They
 * sit in one ruled band like a drawing's title block. `tone: "accent"` marks
 * the figure that needs action (overdue money, new requests) with the accent;
 * `ok` gets a green mark. */
export function StatStrip({
  stats,
}: {
  stats: { label: string; value: ReactNode; tone?: "accent" | "ok" }[];
}) {
  return (
    <dl className="adm-tb adm-tb--figures">
      {stats.map((stat) => (
        <div
          key={stat.label}
          className={
            stat.tone
              ? `adm-tb__cell adm-tb__cell--${stat.tone}`
              : "adm-tb__cell"
          }
        >
          <dt className="adm-tb__label">{stat.label}</dt>
          <dd className="adm-tb__value">{stat.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A record's particulars, laid out like the title block in the corner of a
 * shop drawing: a ruled grid of mono labels over values. `wide` cells span
 * two columns. */
export function TitleBlock({
  label,
  className = "",
  cells,
}: {
  label: string;
  className?: string;
  cells: { label: string; value: ReactNode; wide?: boolean; mono?: boolean }[];
}) {
  return (
    <dl className={`adm-tb ${className}`.trim()} aria-label={label}>
      {cells.map((cell) => (
        <div
          key={cell.label}
          className={[
            "adm-tb__cell",
            cell.wide ? "adm-tb__cell--wide" : "",
            cell.mono ? "adm-tb__cell--mono" : "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <dt className="adm-tb__label">
            {/* The # stays with its word when a narrow cell wraps. */}
            {cell.label.replace(" #", "\u00a0#")}
          </dt>
          <dd className="adm-tb__value">{cell.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A money figure, set like a ledger: a light currency mark, the amount in
 * tabular figures, and smaller cents. It reads aloud as the plain amount. */
export function Money({ cents }: { cents: number }) {
  const { lead, whole, fraction } = splitMoney(cents);
  return (
    <span className="adm-money">
      <span className="adm-money__lead">{lead}</span>
      {whole}
      <span className="adm-money__cents">{fraction}</span>
    </span>
  );
}

/** The mark a settled record gets: a ruled, stamped word. Only terminal
 * states (paid, void) are stamped; everything in progress is a StatusMark. */
export function Stamp({ status }: { status: "paid" | "void" }) {
  return <span className={`adm-stamp adm-stamp--${status}`}>{status}</span>;
}

/** Title row for every screen. A back link sits above it on detail screens,
 * and context (who the invoice is for, what kind of job) sits below it as a
 * plain meta line rather than as a label stacked on top. Swapping screens in
 * place is silent to a screen reader and drops the focus, so the heading takes
 * the focus and names the browser tab. */
export function PageHeader({
  title,
  meta,
  back,
  aside,
}: {
  title: ReactNode;
  meta?: ReactNode;
  back?: Back;
  aside?: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // As it was when this screen opened. A change within it, such as another week
  // on the first screen, must not pull the focus up here.
  const [moved] = useState(useContext(MovedContext));

  useEffect(() => {
    if (moved) heading.current?.focus();
  }, [moved]);

  // Every render: the title is markup, so its text is only known once drawn.
  // Before Next's announcer, which reads the tab's name out after a Back.
  useLayoutEffect(() => {
    nameTab(heading.current?.textContent);
  });

  return (
    <div className="adm-head">
      {back ? (
        <ScreenLink className="adm-back" to={back.to} onOpen={back.onOpen}>
          <Icon name="arrow-left" size={16} strokeWidth={1.75} />
          {back.label}
        </ScreenLink>
      ) : null}
      <div className="adm-head__row">
        <div className="adm-head__text">
          <h1 className="admin-title" ref={heading} tabIndex={-1}>
            {title}
          </h1>
          {meta ? <p className="adm-head__meta">{meta}</p> : null}
        </div>
        {aside ? <div className="adm-head__aside">{aside}</div> : null}
      </div>
    </div>
  );
}

/** Placeholder rows while a query is in flight. Announced once to screen
 * readers; the bars themselves are decorative. */
export function LoadingState({ rows = 3 }: { rows?: number }) {
  return (
    <div className="adm-loading" role="status">
      <span className="admin-sr-only">Loading…</span>
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length decorative bars that never reorder.
        <span key={i} className="adm-loading__bar" aria-hidden="true" />
      ))}
    </div>
  );
}

/** Nothing to show yet. Says what will appear here and, when there is one,
 * how to make the first. */
export function EmptyState({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="adm-empty">
      <p className="adm-empty__title">{title}</p>
      {children ? <div className="adm-empty__body">{children}</div> : null}
    </div>
  );
}

/** A screen that could not load. `onRetry` re-renders it from scratch. */
export function ErrorState({
  title,
  children,
  onRetry,
}: {
  title: string;
  children?: ReactNode;
  onRetry?: () => void;
}) {
  return (
    <div className="adm-error" role="alert">
      <Icon name="circle-alert" size={20} strokeWidth={1.75} />
      <div className="adm-error__text">
        <p className="adm-empty__title">{title}</p>
        {children ? <div className="adm-empty__body">{children}</div> : null}
        {onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A query that throws (a dropped connection, an expired session) used to take
 * the whole console down to a blank page. This keeps the nav on screen and
 * offers a retry instead. Around `what` is only a part of a screen, it keeps
 * the rest of the screen too. A `quiet` part just goes away. `says` replaces
 * the words, and `below` is what stays under them.
 */
export class ScreenBoundary extends Component<
  {
    what?: string;
    quiet?: boolean;
    says?: string;
    below?: ReactNode;
    children: ReactNode;
  },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[admin] screen failed", error, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      const { what = "This screen", quiet, says, below } = this.props;
      if (quiet) return null;
      const retry = () => this.setState({ failed: false });
      if (says) {
        return (
          <>
            <ErrorState title={says} onRetry={retry} />
            {below}
          </>
        );
      }
      return (
        <>
          <ErrorState title={`${what} didn't load`} onRetry={retry}>
            Check the connection, then try again. If you came from a link, part
            of it may be missing. Signing out and back in clears an expired
            session.
          </ErrorState>
          {below}
        </>
      );
    }
    return this.props.children;
  }
}

/** "1 invoice", "3 invoices": the count in a page header's meta line. */
export function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** An email address that wraps after the "@" and the dots on a narrow screen,
 * never in the middle of a word. */
export function Email({ address }: { address: string }) {
  const parts = address.split(/(?<=[@.])/);
  return (
    <span className="adm-email">
      {parts.map((part, i) => (
        // The address is one fixed string, so a part never changes place.
        // biome-ignore lint/suspicious/noArrayIndexKey: parts can repeat and have no other identity
        <Fragment key={i}>
          {i > 0 ? <wbr /> : null}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

/** The link over a heading, to the list a record is in. */
export type Back = { label: string; to: View; onOpen: () => void };

/** For an address whose record does not exist or is not for them, with the way to its list. */
export function RecordGone({
  noun,
  back,
}: {
  /** "packing slip" */
  noun: string;
  back: Back;
}) {
  return (
    <>
      <PageHeader title={`This ${noun} can't be shown`} back={back} />
      <EmptyState title="What may have happened">
        The link may be cut short, the {noun} may have been removed, or your
        account may not be allowed to see it.
      </EmptyState>
    </>
  );
}

/** Joins what is there with a middle dot, which stays with the word before it
 * when the line breaks. */
export function Dotted({ parts }: { parts: ReactNode[] }) {
  return parts.filter(Boolean).map((part, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of particulars, in a fixed order
    <Fragment key={i}>
      {i > 0 ? "\u00a0· " : null}
      {part}
    </Fragment>
  ));
}

/** A record's status as a mark: a dot and a word. Invoice statuses are a fixed
 * set; quote statuses are free-form strings, which fall back to the neutral
 * mark. */
export function StatusMark({ status }: { status: string }) {
  return <span className={`adm-status adm-status--${status}`}>{status}</span>;
}

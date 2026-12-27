"use client";

import { Icon } from "@/components/ds";
import { focusScreenHeading } from "./focus";
import { ScreenLink, type View } from "./links";

const TASKS: View = { name: "tasks" };

/** What the sidebar, or the bar on a phone, holds while the console is locked:
 * the one place there is to go, and Sign out. */
export function LockedSide({
  workspace,
  onNavigate,
  onSignOut,
}: {
  workspace: string;
  onNavigate: (to: View) => void;
  onSignOut: () => void;
}) {
  return (
    <>
      {/* biome-ignore lint/a11y/useValidAnchor: it goes to a place on this page, which people expect of a skip link. */}
      <a
        className="adm-skip"
        href="#adm-main"
        onClick={(event) => {
          // Not a move to another address: Back would ask about it.
          event.preventDefault();
          focusScreenHeading();
          // A list that didn't load has no heading, only Try again.
          const page = document.getElementById("adm-main");
          if (!page || page.contains(document.activeElement)) return;
          page.querySelector("button")?.focus();
          if (page.contains(document.activeElement)) return;
          // Still loading. Only for now: with it, a click on any text would
          // give the page the focus.
          page.tabIndex = -1;
          page.focus();
          page.addEventListener(
            "blur",
            () => page.removeAttribute("tabindex"),
            { once: true },
          );
        }}
      >
        Skip to your tasks
      </a>
      <div className="adm-ws">
        <span className="adm-ws__text">
          <span className="adm-ws__name">{workspace}</span>
          <span className="adm-ws__sub">Shop admin</span>
        </span>
      </div>
      <nav className="adm-nav" aria-label="While you finish your tasks">
        <ul className="adm-nav__list">
          <li>
            <ScreenLink
              to={TASKS}
              className="adm-nav__item"
              aria-current="page"
              onOpen={() => onNavigate(TASKS)}
            >
              <Icon name="list-checks" size={20} strokeWidth={1.75} />
              <span className="adm-nav__label">Required tasks</span>
            </ScreenLink>
          </li>
        </ul>
      </nav>
      <button
        type="button"
        className="adm-nav__item adm-side__out"
        onClick={onSignOut}
      >
        <Icon name="log-out" size={20} strokeWidth={1.75} />
        <span className="adm-nav__label">Sign out</span>
      </button>
    </>
  );
}

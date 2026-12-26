import { type RefObject, useEffect, useRef } from "react";
import { Icon } from "@/components/ds";
import { focusScreenHeading } from "./focus";
import { ScreenLink, type View } from "./links";
import { initials } from "./monogram";

export type Person = {
  /** Null until they have one on file. */
  name: string | null;
  /** In words, as shown. */
  role: string;
};

type Card = {
  person: Person;
  /** Where Settings opens; left out for an account that can't open them. */
  settings: View | undefined;
  /** Which of its pages is on screen. */
  current: "profile" | "settings" | undefined;
  onOpen: (to: View) => void;
  onSignOut: () => void;
};

/** The signed-in person's button, and the menu it opens: who this is, their
 * profile, the settings and the way out. On a computer it is at the foot of the sidebar with
 * their name, role and a gear; on a phone only the initials show, at the end of
 * the top bar. The shell says whether it is open, because its drawer and this
 * menu close each other. */
export function AccountMenu({
  open,
  button,
  onToggle,
  ...card
}: Card & {
  open: boolean;
  /** Gets the focus back when the menu closes. */
  button: RefObject<HTMLButtonElement | null>;
  onToggle: () => void;
}) {
  const { name, role } = card.person;
  const face = initials(name ?? "");
  return (
    <div className="adm-account-area">
      <button
        ref={button}
        type="button"
        className={card.current ? "adm-account is-here" : "adm-account"}
        aria-expanded={open}
        aria-controls={open ? "adm-account" : undefined}
        onClick={onToggle}
      >
        {/* Words and not an aria-label, so that all that shows is in its name. */}
        <span className="admin-sr-only">Account</span>{" "}
        <span className="adm-face">
          {face || <Icon name="user" size={18} strokeWidth={1.75} />}
        </span>{" "}
        <span className="adm-account__text">
          <span className="adm-account__name">{name ?? "No name yet"}</span>{" "}
          <span className="adm-account__role">{role}</span>
        </span>
        <span className="adm-account__gear" aria-hidden="true">
          <Icon name="settings" size={20} strokeWidth={1.75} />
        </span>
      </button>
      {/* Not there while closed, so its Sign out is never a second one. */}
      {open ? <AccountCard {...card} /> : null}
    </div>
  );
}

const PROFILE: View = { name: "profile" };

function AccountCard({ person, settings, current, onOpen, onSignOut }: Card) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const rows = card.current;
    // The page they are on, or else the first row.
    (
      rows?.querySelector<HTMLElement>('[aria-current="page"]') ??
      rows?.querySelector<HTMLElement>(".adm-nav__item")
    )?.focus();
    // It can also go because the page changed under it, taking the focus along.
    return () => {
      if (document.activeElement === document.body) focusScreenHeading();
    };
  }, []);

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls, and these are links and a button.
    <div
      ref={card}
      className="adm-menu"
      id="adm-account"
      role="group"
      aria-labelledby="adm-account-who"
    >
      <p className="adm-menu__who" id="adm-account-who">
        <span className="adm-menu__name">{person.name ?? "No name yet"}</span>{" "}
        <span className="adm-menu__role">{person.role}</span>
      </p>
      <ul className="adm-menu__list">
        <li>
          <ScreenLink
            to={PROFILE}
            className="adm-nav__item"
            aria-current={current === "profile" ? "page" : undefined}
            onOpen={() => onOpen(PROFILE)}
          >
            <Icon name="user" size={20} strokeWidth={1.75} />
            <span className="adm-nav__label">Profile</span>
          </ScreenLink>
        </li>
        {settings ? (
          <li>
            <ScreenLink
              to={settings}
              className="adm-nav__item"
              aria-current={current === "settings" ? "page" : undefined}
              onOpen={() => onOpen(settings)}
            >
              <Icon name="settings" size={20} strokeWidth={1.75} />
              <span className="adm-nav__label">Settings</span>
            </ScreenLink>
          </li>
        ) : null}
      </ul>
      <div className="adm-menu__out">
        <button type="button" className="adm-nav__item" onClick={onSignOut}>
          <Icon name="log-out" size={20} strokeWidth={1.75} />
          <span className="adm-nav__label">Sign out</span>
        </button>
      </div>
    </div>
  );
}

import Link from "next/link";
import type { CSSProperties, MouseEventHandler, ReactNode } from "react";

export type ButtonProps = {
  variant?: "primary" | "secondary" | "ghost" | "quiet";
  size?: "sm" | "md" | "lg";
  block?: boolean;
  disabled?: boolean;
  /** Renders <Link> for internal paths, <a> for tel:/mailto:/external and for
   * anything with a `target`, which leaves the page as it is. */
  href?: string;
  type?: "button" | "submit" | "reset";
  iconLeft?: ReactNode;
  iconRight?: ReactNode;
  onClick?: MouseEventHandler<HTMLButtonElement | HTMLAnchorElement>;
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  /** Marks the button busy, and so not usable, while its action runs (e.g.
   * generating a file). It keeps the focus, so `onClick` has to check.
   * Left undefined the attribute is omitted entirely. */
  ariaBusy?: boolean;
  /** Can't be used now, but keeps the focus it may have. `onClick` still runs,
   * so it has to check for itself. */
  ariaDisabled?: boolean;
  /** For a button that shows or hides something: whether it is there now, and
   * its `id`. */
  ariaExpanded?: boolean;
  ariaControls?: string;
  /** For a choice that stays picked. */
  ariaPressed?: boolean;
  /** The `id` of text that says more, such as why it cannot be used yet. */
  ariaDescribedBy?: string;
  /** Pressing it by mistake loses nothing: it only opens something, or it has
   * an Undo. The admin's double-click guard lets it through (see
   * src/app/admin/double-click.ts). */
  harmless?: boolean;
  target?: string;
  rel?: string;
  children?: ReactNode;
};

export default function Button({
  variant = "primary",
  size = "md",
  block = false,
  disabled = false,
  href,
  type = "button",
  iconLeft,
  iconRight,
  onClick,
  className,
  style,
  ariaLabel,
  ariaBusy,
  ariaDisabled,
  ariaExpanded,
  ariaControls,
  ariaPressed,
  ariaDescribedBy,
  harmless = false,
  target,
  rel,
  children,
}: ButtonProps) {
  const classes = [
    "tsws-btn",
    `tsws-btn--${variant}`,
    `tsws-btn--${size}`,
    block ? "tsws-btn--block" : null,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const inner = (
    <>
      {iconLeft}
      <span className="tsws-btn__label">{children}</span>
      {iconRight}
    </>
  );

  if (href && !disabled) {
    const isInternal = href.startsWith("/") || href.startsWith("#");
    if (isInternal && !target) {
      return (
        <Link
          href={href}
          className={classes}
          style={style}
          onClick={onClick}
          aria-label={ariaLabel}
        >
          {inner}
        </Link>
      );
    }
    return (
      <a
        href={href}
        className={classes}
        style={style}
        onClick={onClick}
        aria-label={ariaLabel}
        target={target}
        rel={rel ?? (target === "_blank" ? "noopener" : undefined)}
      >
        {inner}
      </a>
    );
  }

  return (
    <button
      type={type}
      className={classes}
      style={style}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
      aria-pressed={ariaPressed}
      aria-busy={ariaBusy === undefined ? undefined : ariaBusy}
      aria-disabled={ariaDisabled || ariaBusy || undefined}
      data-harmless={harmless ? "" : undefined}
    >
      {inner}
    </button>
  );
}

export { Button };

import Link from "next/link";
import type { CSSProperties, MouseEventHandler, ReactNode } from "react";

export type ButtonProps = {
  variant?: "primary" | "secondary" | "ghost" | "quiet";
  size?: "sm" | "md" | "lg";
  block?: boolean;
  disabled?: boolean;
  /** Renders <Link> for internal paths, <a> for tel:/mailto:/external. */
  href?: string;
  type?: "button" | "submit" | "reset";
  iconLeft?: ReactNode;
  iconRight?: ReactNode;
  onClick?: MouseEventHandler<HTMLButtonElement | HTMLAnchorElement>;
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  /** Marks the button busy while its action runs (e.g. generating a file).
   * Left undefined the attribute is omitted entirely. */
  ariaBusy?: boolean;
  /** Can't be used now, but keeps the focus it may have. `onClick` still runs,
   * so it has to check for itself. */
  ariaDisabled?: boolean;
  /** Only opens something and changes nothing, so the admin's double-click
   * guard lets it through (see src/app/admin/double-click.ts). */
  opensOnly?: boolean;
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
  opensOnly = false,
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
    if (isInternal) {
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
      aria-busy={ariaBusy === undefined ? undefined : ariaBusy}
      aria-disabled={ariaDisabled || undefined}
      data-opens-only={opensOnly ? "" : undefined}
    >
      {inner}
    </button>
  );
}

export { Button };

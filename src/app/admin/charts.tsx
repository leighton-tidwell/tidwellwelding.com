import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Icon } from "@/components/ds/icon";
import { formatMoney } from "@/lib/invoice-format";
import type { moneyOn } from "../../../convex/lib/overview";
import { percentsOf } from "./figures";
import { ScreenLink, type View } from "./links";
import { countOf, Money } from "./shell";

/**
 * The console's small charts, in plain HTML. Every bar has its name and its
 * figure beside it as text, so the bars themselves are hidden from a screen
 * reader and nothing is told by colour alone.
 */

/** A card with a chart in it. A `foot` says what the figures leave out. A
 * `wide` one takes a whole row where the cards sit side by side. */
export function ChartCard({
  title,
  level = 2,
  wide,
  children,
  foot,
}: {
  title: string;
  level?: 2 | 3;
  wide?: boolean;
  children: ReactNode;
  foot?: ReactNode;
}) {
  const id = useId();
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section
      className={
        wide ? "admin-card adm-chart adm-chart--wide" : "admin-card adm-chart"
      }
      aria-labelledby={id}
    >
      <Heading className="admin-card__title" id={id}>
        {title}
      </Heading>
      {children}
      {foot && <p className="adm-chart__foot">{foot}</p>}
    </section>
  );
}

/** The one figure to take away, and the words that say what it is. */
export function Headline({
  figure,
  children,
}: {
  figure: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="adm-chart__lead">
      <p className="adm-chart__figure">{figure}</p>
      <p className="admin-note">{children}</p>
    </div>
  );
}

export function NoChart({ children }: { children: ReactNode }) {
  return <p className="adm-chart__none">{children}</p>;
}

type Tone = "ok" | "late" | "mute";

function Bar({ share, tone }: { share: number; tone?: Tone }) {
  return (
    <span
      className={tone ? `adm-bar adm-bar--${tone}` : "adm-bar"}
      style={{ "--v": share } as CSSProperties}
      aria-hidden="true"
    />
  );
}

/** One row or column of a chart. */
export type Mark = {
  key: string;
  label: ReactNode;
  value: ReactNode;
  /** What the bar measures. No bar at zero. */
  size: number;
  /** What it opens. Left out when there is nothing in it, or nothing they may
   * see. */
  to?: View;
  /** The exact figure, for whoever points at it. */
  tip?: string;
};
/** A `note` goes under the label, and a short one beside it where there is
 * room. */
export type Row = Mark & {
  note?: ReactNode;
  shortNote?: boolean;
  tone?: Tone;
};

function MarkBox({
  mark: { to, tip },
  className,
  onOpen,
  children,
}: {
  mark: Mark;
  className: string;
  onOpen?: (to: View) => void;
  children: ReactNode;
}) {
  if (!to || !onOpen) return <div className={className}>{children}</div>;
  return (
    <ScreenLink
      className={className}
      to={to}
      onOpen={() => onOpen(to)}
      data-tip={tip}
    >
      {children}
      <Icon
        className="adm-chart__chev"
        name="chevron-right"
        size={16}
        color="var(--adm-ink-3)"
      />
    </ScreenLink>
  );
}

/** Bars lying down, one to a row. `max` puts several of these on one scale. */
export function BarRows({
  rows,
  max = Math.max(...rows.map((row) => row.size)),
  onOpen,
}: {
  rows: Row[];
  max?: number;
  onOpen?: (to: View) => void;
}) {
  return (
    <ul className="adm-rows">
      {rows.map((row) => (
        <li key={row.key}>
          <MarkBox mark={row} className="adm-rows__item" onOpen={onOpen}>
            <span className="adm-rows__label">
              <span className="adm-rows__name">{row.label}</span>{" "}
              {row.note && (
                <span
                  className={
                    row.shortNote
                      ? "adm-rows__note adm-rows__note--beside"
                      : "adm-rows__note"
                  }
                >
                  {row.note}
                </span>
              )}
            </span>{" "}
            <span className="adm-rows__value">{row.value}</span>
            {row.size > 0 && (
              <span className="adm-rows__plot">
                <Bar share={row.size / max} tone={row.tone} />
              </span>
            )}
          </MarkBox>
        </li>
      ))}
    </ul>
  );
}

/** Bars standing up, for time from left to right. They lie down where the card
 * is too narrow to stand them side by side. */
export function BarColumns({
  columns,
  className = "",
  onOpen,
}: {
  columns: (Mark & { current?: boolean })[];
  className?: string;
  onOpen?: (to: View) => void;
}) {
  const max = Math.max(...columns.map((column) => column.size));
  return (
    <ol className={`adm-cols ${className}`}>
      {columns.map((column) => (
        <li key={column.key}>
          <MarkBox
            mark={column}
            className={
              column.current
                ? "adm-cols__item adm-cols__item--current"
                : "adm-cols__item"
            }
            onOpen={onOpen}
          >
            <span className="adm-cols__name">{column.label}</span>{" "}
            <span className="adm-cols__plot">
              {column.size > 0 && <Bar share={column.size / max} />}
              <span className="adm-cols__value">{column.value}</span>
            </span>
          </MarkBox>
        </li>
      ))}
    </ol>
  );
}

/** Shows the `data-tip` of whatever is pointed at or has the keyboard focus.
 * It only repeats, to the cent, what is on the page or one click away, so a
 * finger gets none and a screen reader is not told twice. Goes in the component
 * that reads the figures, so that it draws again when they change. Where a page
 * has two of those, each keeps to the charts `within` its own. */
export function ChartTips({ within }: { within?: RefObject<Element | null> }) {
  const [over, setOver] = useState<{
    text: string;
    mark: Element;
    /** Put away with Escape: stays away until something else is pointed at. */
    away?: boolean;
  } | null>(null);
  const tip = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const stop = new AbortController();
    const on = { signal: stop.signal };
    const hide = () => setOver(null);
    const show = (target: EventTarget | null) => {
      // Pointing at the figure itself keeps it, to read it zoomed in.
      if (target instanceof Node && tip.current?.contains(target)) return;
      const link =
        target instanceof Element &&
        (!within || within.current?.contains(target))
          ? target.closest<HTMLElement>("[data-tip]")
          : null;
      setOver((was) =>
        link?.dataset.tip
          ? was?.mark === link
            ? was
            : { text: link.dataset.tip, mark: link }
          : null,
      );
    };
    document.addEventListener(
      "pointerover",
      (event) => event.pointerType !== "touch" && show(event.target),
      on,
    );
    document.addEventListener(
      "focusin",
      ({ target }) =>
        target instanceof Element && target.matches(":focus-visible")
          ? show(target)
          : hide(),
      on,
    );
    document.addEventListener("focusout", hide, on);
    // Tab scrolls to a bar under the fold: its figure moves along with it.
    document.addEventListener(
      "scroll",
      () =>
        setOver((was) =>
          was && was.mark === document.activeElement ? { ...was } : null,
        ),
      { ...on, capture: true },
    );
    document.addEventListener(
      "keydown",
      (event) =>
        event.key === "Escape" &&
        setOver((was) => was && { ...was, away: true }),
      on,
    );
    return () => stop.abort();
  }, [within]);

  // After every draw, as new figures can change, move or remove the bar.
  useLayoutEffect(() => {
    if (!over || !tip.current) return;
    const text = over.mark.isConnected
      ? over.mark.getAttribute("data-tip")
      : null;
    if (text !== over.text) {
      setOver(text ? { ...over, text } : null);
      return;
    }
    const { style, offsetWidth, offsetHeight } = tip.current;
    const mark = (
      over.mark.querySelector(".adm-cols__value, .adm-bar") ?? over.mark
    ).getBoundingClientRect();
    const edge = 8;
    const middle = mark.left + mark.width / 2 - offsetWidth / 2;
    const right = document.documentElement.clientWidth - offsetWidth - edge;
    const above = mark.top - offsetHeight - edge;
    style.left = `${Math.max(edge, Math.min(right, middle))}px`;
    style.top = `${above < edge ? mark.bottom + edge : above}px`;
  });

  return over && !over.away ? (
    <p
      className="adm-tip"
      ref={tip}
      aria-hidden="true"
      // It can lie over the words of its own link: a click there is the link's.
      onClick={({ nativeEvent }) =>
        over.mark.dispatchEvent(new MouseEvent("click", nativeEvent))
      }
    >
      {over.text}
    </p>
  ) : null;
}

export type SplitTone = "paid" | "open" | "left";

/** The bar alone. What it shows has to be in words beside it. */
export function SplitBar({
  parts,
}: {
  parts: readonly { tone: SplitTone; cents: number }[];
}) {
  return (
    <div className="adm-seg" aria-hidden="true">
      {parts
        .filter(({ cents }) => cents > 0)
        .map(({ tone, cents }) => (
          <span
            key={tone}
            className={`adm-seg--${tone}`}
            style={{ flexGrow: cents }}
          />
        ))}
    </div>
  );
}

export const SplitDot = ({ tone }: { tone: SplitTone }) => (
  <span className={`adm-seg__dot adm-seg--${tone}`} aria-hidden="true" />
);

/** One bar cut into what is paid, billed and still to bill, and its key in
 * words. The whole is the three together. */
function MoneySplit({
  paidCents,
  openCents,
  leftCents,
}: {
  paidCents: number;
  openCents: number;
  leftCents: number;
}) {
  const all = [
    { tone: "paid", label: "Paid", cents: paidCents },
    { tone: "open", label: "Billed, not paid", cents: openCents },
    { tone: "left", label: "Left to bill", cents: leftCents },
  ] as const;
  const parts = all.filter(({ cents }) => cents > 0);
  if (parts.length === 0) return null;
  const shares = percentsOf(parts.map(({ cents }) => cents));
  return (
    <>
      <SplitBar parts={parts} />
      <ul className="adm-seg__key">
        {parts.map(({ tone, label }, i) => (
          <li key={tone}>
            <SplitDot tone={tone} />
            {label} <span className="adm-seg__share">{shares[i]}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** How far the money is on agreed work: what is paid, billed and still to
 * bill. `agreed` and `over` name the first figure and the one past it. */
export function MoneyBar({
  money,
  agreed,
  over,
}: {
  money: ReturnType<typeof moneyOn>;
  agreed: string;
  over: string;
}) {
  const { agreedCents, billedCents, paidCents, drafts } = money;
  const figures = [
    { label: agreed, cents: agreedCents || null },
    { label: "Billed", cents: billedCents },
    { label: "Paid", cents: paidCents },
    ...(money.overCents > 0
      ? [{ label: over, cents: money.overCents }]
      : agreedCents > 0
        ? [{ label: "Left to bill", cents: money.leftCents }]
        : []),
  ];
  return (
    <section className="admin-card adm-strip" aria-labelledby="money">
      <h2 className="admin-card__title" id="money">
        Money
      </h2>
      <dl className="adm-strip__figures">
        {figures.map(({ label, cents }) => (
          <div key={label}>
            <dt className="adm-tb__label">{label}</dt>
            <dd>{cents === null ? "None" : <Money cents={cents} />}</dd>
          </div>
        ))}
      </dl>
      <MoneySplit {...money} />
      {drafts.count > 0 && (
        <p className="admin-note">
          {countOf(drafts.count, "draft invoice")} for{" "}
          {formatMoney(drafts.cents)} not counted until sent.
        </p>
      )}
    </section>
  );
}

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Severity } from "../api.js";

/**
 * Whether a scroll region has more to show, and whether it is already at the end.
 *
 * A card that is mostly one list is capped and scrolled, so the "there is more" cue has to be drawn
 * only while that is true: the fade over the bottom edge is the only sign the card scrolls on a
 * platform with overlay scrollbars. Measured rather than assumed — a card whose list happens to fit
 * shows no fade at all, and the cue goes away once the last row is reached.
 */
function useScrollEdges(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  const [edges, setEdges] = useState({ overflow: false, atEnd: true });

  // No dependency list: this runs after every render, so a list that arrives late is measured. The
  // scroll listener keeps it honest while the region moves.
  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (el === null) return;

    const measure = () => {
      const overflow = el.scrollHeight - el.clientHeight > 2;
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
      setEdges((prev) => (prev.overflow === overflow && prev.atEnd === atEnd ? prev : { overflow, atEnd }));
    };

    measure();
    el.addEventListener("scroll", measure, { passive: true });

    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);

    return () => {
      el.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  });

  return edges;
}

export function Card({
  title,
  subtitle,
  action,
  children,
  className = "",
  padded = true,
  scroll = false,
  id,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
  /** Bound the height and let the body scroll. For a card that is mostly one list: the panel stops
   * growing at `--card-max-h` instead of stretching the page and the row it sits in. */
  scroll?: boolean;
  id?: string;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const edges = useScrollEdges(bodyRef, scroll);

  return (
    <section
      id={id}
      className={`card${scroll ? " card--scroll" : ""} ${className}`.trim()}
      data-glow=""
      data-overflow={scroll ? (edges.overflow && !edges.atEnd ? "true" : "false") : undefined}
    >
      <span className="glow" aria-hidden="true" />
      {title || action ? (
        <header className="card-head">
          <div>
            {title ? <h2 className="card-title">{title}</h2> : null}
            {subtitle ? <p className="card-sub">{subtitle}</p> : null}
          </div>
          {action ? <div className="card-action">{action}</div> : null}
        </header>
      ) : null}
      <div ref={bodyRef} className={padded ? "card-body" : "card-bleed"}>
        {children}
      </div>
    </section>
  );
}

export function Stat({
  label,
  value,
  hint,
  tone = "neutral",
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "neutral" | "good" | "warn" | "bad";
}) {
  return (
    <div className={`stat tone-text-${tone}`} data-glow="">
      <span className="glow" aria-hidden="true" />
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      {hint ? <span className="stat-hint">{hint}</span> : null}
    </div>
  );
}

export function Pill({
  children,
  tone = "neutral",
  title,
}: {
  children: ReactNode;
  tone?: "neutral" | "good" | "warn" | "bad" | "accent";
  title?: string;
}) {
  return (
    <span className={`pill pill--${tone}`} title={title}>
      {children}
    </span>
  );
}

export const SEVERITY_TONE: Readonly<Record<Severity, "bad" | "warn" | "neutral" | "accent">> = {
  critical: "bad",
  high: "warn",
  medium: "accent",
  low: "neutral",
  info: "neutral",
};

export function SeverityDot({ severity }: { severity: Severity }) {
  return <span className={`dot dot--${severity}`} aria-label={severity} />;
}

/**
 * Pin a repository to the top of the rail.
 *
 * It is one control in two places — the rail row, where a pin is noticed and removed, and the
 * directory table, where a repository that is not in the rail at all can still be pinned. Both say
 * the same thing to a screen reader and carry the same pressed state, so "pinned" is one idea in the
 * product rather than two.
 *
 * The directory entry point is a desktop one: below 720px the table drops its action column, and the
 * rail's pins — always shown where there is no hover — are what a phone has to work with.
 */
export function PinButton({
  fullName,
  pinned,
  onToggle,
  className = "",
}: {
  fullName: string;
  pinned: boolean;
  onToggle: (fullName: string) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`pin${pinned ? " is-pinned" : ""}${className === "" ? "" : ` ${className}`}`}
      aria-pressed={pinned}
      aria-label={`${pinned ? "Unpin" : "Pin"} ${fullName}`}
      title={pinned ? "Unpin from the top" : "Pin to the top"}
      onClick={() => onToggle(fullName)}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M5.6 2.5h4.8M6.4 2.5v4.2L4.2 9.4h7.6L9.6 6.7V2.5M8 9.4v4.1" />
      </svg>
    </button>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <div className="loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span className="muted">{label}</span>
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="skeleton" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={`skeleton-bar${index === 0 ? " skeleton-hero" : ""}`} />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint: string;
  action?: ReactNode;
}) {
  return (
    <div className="state">
      <p className="state-title">{title}</p>
      <p className="muted">{hint}</p>
      {action ? <div className="state-action">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="state" role="alert">
      <p className="state-title">Something went wrong</p>
      <p className="muted">{message}</p>
      <button type="button" className="button" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

export function MicroLabel({ children }: { children: ReactNode }) {
  return <span className="micro">{children}</span>;
}

/** The angles of the sun's rays, evenly spaced. */
const RAYS = [0, 45, 90, 135, 180, 225, 270, 315];

/**
 * The theme switch: one mark that is a sun and a moon, and the click is the phase between them.
 *
 * It replaced a button labelled "Light"/"Dark", which made the reader parse a word to find out what
 * a two-state control does and never said which state they were in. A sun means light, a moon means
 * dark, and neither needs translating.
 *
 * The transformation is one shape, not a cross-fade between two icons: a disc that a mask circle
 * bites into, and eight rays that shrink and turn away. Nothing is swapped at a midpoint, so there is
 * no frame where both marks are half-drawn. `prefers-reduced-motion` collapses the transition to a
 * colour change, because the state still has to be readable without the animation.
 */
export function ThemeSwitch({ theme, onToggle }: { theme: "light" | "dark"; onToggle: () => void }) {
  const dark = theme === "dark";
  // The bar and the rail foot can be on screen at the same time, so the mask cannot carry a fixed id:
  // two masks with one id make the second button borrow the first one's geometry.
  const maskId = `theme-switch-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <button
      type="button"
      className="theme-switch"
      onClick={onToggle}
      aria-pressed={dark}
      aria-label={dark ? "Switch to the light theme" : "Switch to the dark theme"}
      title={dark ? "Light theme" : "Dark theme"}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <mask
          id={maskId}
          maskUnits="userSpaceOnUse"
          maskContentUnits="userSpaceOnUse"
          x="0"
          y="0"
          width="24"
          height="24"
        >
          <rect className="theme-switch-mask-plate" x="0" y="0" width="24" height="24" />
          <circle className="theme-switch-cut" cx="12" cy="12" r="5.6" />
        </mask>
        <circle className="theme-switch-disc" cx="12" cy="12" r="5" mask={`url(#${maskId})`} />
        <g className="theme-switch-rays">
          {RAYS.map((angle) => (
            <line
              key={angle}
              x1="12"
              y1="3.1"
              x2="12"
              y2="4.6"
              transform={`rotate(${angle} 12 12)`}
            />
          ))}
        </g>
      </svg>
    </button>
  );
}

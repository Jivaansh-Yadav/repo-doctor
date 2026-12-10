import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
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

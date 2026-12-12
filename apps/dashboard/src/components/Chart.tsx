import type { MouseEvent, ReactNode } from "react";
import { CHART_SLOTS, chartSlot, type ChartSlot } from "../chart.js";
import { rememberSection, scrollToSection } from "../section.js";

/**
 * The marks themselves. The vocabulary lives in `chart.ts`; this file only draws it.
 *
 * Each mark is an `abbr`, not a styled span: the title spells the term out on hover, screen readers
 * announce the expansion, and the page gets that for free instead of carrying a legend nobody reads.
 */
export function ChartMark({ slot }: { slot: ChartSlot }) {
  const entry = chartSlot(slot);
  return (
    <abbr className="chart-code" data-slot={entry.slot} title={`${entry.code} — ${entry.term}. ${entry.blurb}`}>
      {entry.code}
    </abbr>
  );
}

/** A card title with its slot in front: the mark, then the word. */
export function ChartTitle({ slot, children }: { slot: ChartSlot; children: ReactNode }) {
  return (
    <span className="chart-title">
      <ChartMark slot={slot} />
      {children}
    </span>
  );
}

/**
 * The index doubles as the page's section nav: four slots, in the order they are read, each one a
 * jump link. The old nav said Overview / Findings / History / Commits / Workflows and told a reader
 * nothing about how those sections relate; these four say what the page is arguing.
 *
 * `base` is the path the report is being read at (`/r/owner/name`). The section is appended as a
 * fragment, which is what a browser already knows how to scroll to; the handler below only replaces
 * the browser's own jump with one that measures the sticky chrome, and records the section without
 * adding a history entry.
 */
export function ChartIndex({ base }: { base: string }) {
  function jump(event: MouseEvent<HTMLAnchorElement>, id: string, href: string) {
    // A modified click belongs to the browser: middle-click and cmd-click open the link elsewhere,
    // and that URL lands on the section by itself, because the fragment is real.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (!scrollToSection(id)) return;
    event.preventDefault();
    rememberSection(href);
  }

  return (
    <nav className="chart-index" aria-label="Report sections">
      {CHART_SLOTS.map((entry) => {
        const href = `${base}${entry.href}`;
        return (
          <a
            key={entry.slot}
            className="chart-index-item"
            href={href}
            title={entry.blurb}
            onClick={(event) => jump(event, entry.href.slice(1), href)}
          >
            <ChartMark slot={entry.slot} />
            <span className="chart-index-term">{entry.term}</span>
          </a>
        );
      })}
    </nav>
  );
}

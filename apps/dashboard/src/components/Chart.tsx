import type { ReactNode } from "react";
import { CHART_SLOTS, chartSlot, type ChartSlot } from "../chart.js";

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
 */
export function ChartIndex() {
  return (
    <nav className="chart-index" aria-label="Report sections">
      {CHART_SLOTS.map((entry) => (
        <a key={entry.slot} className="chart-index-item" href={entry.href} title={entry.blurb}>
          <ChartMark slot={entry.slot} />
          <span className="chart-index-term">{entry.term}</span>
        </a>
      ))}
    </nav>
  );
}

/**
 * The four slots of a clinical reading: Dx, Hx, Sx, Tx.
 *
 * A report page that spells "Diagnosis", "History", "Symptoms" and "Treatment" out in full, four
 * times over, ends up with labels competing against the data they label. A clinician writes Dx and
 * moves on, and so does the person who opens the clinical view — they already know the shorthand,
 * and the four words are one hover away for anyone who does not.
 *
 * The map lives here, free of JSX, so the dashboard's index and card titles and the PDF's section
 * kickers all read from one list: one order, one word per slot, one anchor per slot.
 */
export type ChartSlot = "dx" | "hx" | "sx" | "tx";

export type ChartSlotSpec = {
  slot: ChartSlot;
  /** The two characters that stand for the slot. Case matters: Hx, never HX. */
  code: string;
  term: string;
  /**
   * The section this slot points at, written as a fragment on its own. The report route prepends its
   * own path when it builds the link (`#/r/owner/name#findings`), because a bare `#findings` would be
   * read by the hash router as a route.
   */
  href: string;
  /** One line, on hover, so the shorthand never needs a glossary. */
  blurb: string;
};

export const CHART_SLOTS: readonly ChartSlotSpec[] = [
  {
    slot: "dx",
    code: "Dx",
    term: "Diagnosis",
    href: "#diagnosis",
    blurb: "What the last full scan concluded, and what it means.",
  },
  {
    slot: "hx",
    code: "Hx",
    term: "History",
    href: "#history",
    blurb: "Every full scan on one line, and the passes since.",
  },
  {
    slot: "sx",
    code: "Sx",
    term: "Symptoms",
    href: "#findings",
    blurb: "What is open right now, by severity, rule and line.",
  },
  {
    slot: "tx",
    code: "Tx",
    term: "Treatment",
    href: "#treatment",
    blurb: "The changes to make, in the order that costs least to wait.",
  },
];

export function chartSlot(slot: ChartSlot): ChartSlotSpec {
  const found = CHART_SLOTS.find((entry) => entry.slot === slot);
  if (found === undefined) throw new Error(`unknown chart slot: ${slot}`);
  return found;
}

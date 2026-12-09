/**
 * Jump links inside a hash-routed page.
 *
 * The dashboard routes on the hash, so the obvious `<a href="#findings">` is not a jump link at all:
 * it replaces the whole route with `#findings`, the router reads that as an unknown page, and the
 * reader who clicked Sx lands on the portfolio. The section therefore travels behind the route —
 * `#/r/owner/name#findings` — and the scroll is done by hand, because the browser treats only the
 * text before the first `#` as the fragment it knows how to scroll to.
 */

/**
 * Move the page to a section, if it is on the page.
 *
 * Returns `false` rather than throwing when the section is missing: a report with no findings still
 * renders its index, and the caller then leaves the click to the router.
 */
export function scrollToSection(id: string): boolean {
  const target = document.getElementById(id);
  if (target === null) return false;
  const reduce =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  /* Measured rather than delegated. `scroll-padding-top` on the scroller is the one place that knows
     how tall the sticky chrome is, and `scrollIntoView` reads it too — but its own viewport
     arithmetic drifts when the layout viewport and the visual viewport disagree, which is exactly
     the phone case this jump exists for. One subtraction, one scroll, no surprise. */
  const inset = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
  const top = target.getBoundingClientRect().top + window.scrollY - inset;
  window.scrollTo({ top: Math.max(0, top), behavior: reduce ? "auto" : "smooth" });
  return true;
}

/** Record a section in the address bar without a route change, so copying the URL keeps the jump. */
export function rememberSection(href: string): void {
  window.history.replaceState(null, "", href);
}

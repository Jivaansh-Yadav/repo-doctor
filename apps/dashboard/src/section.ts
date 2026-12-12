/**
 * Jump links inside a routed page.
 *
 * Now that a route is a path, `<a href="#findings">` is a fragment again and the browser scrolls to
 * it by itself. What the browser does not know is how tall the sticky chrome is: `scroll-padding-top`
 * on the scroller is where that measurement lives, and `scrollIntoView` reads it too — but its own
 * viewport arithmetic drifts when the layout viewport and the visual viewport disagree, which is
 * exactly the phone case this jump exists for. One subtraction, one scroll, no surprise.
 */

/**
 * Move the page to a section, if it is on the page.
 *
 * Returns `false` rather than throwing when the section is missing: a report with no findings still
 * renders its index, and the caller then leaves the click to the browser.
 */
export function scrollToSection(id: string): boolean {
  const target = document.getElementById(id);
  if (target === null) return false;
  const reduce =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const inset = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
  const top = target.getBoundingClientRect().top + window.scrollY - inset;
  window.scrollTo({ top: Math.max(0, top), behavior: reduce ? "auto" : "smooth" });
  return true;
}

/** Record a section in the address bar without adding a history entry, so copying the URL keeps it. */
export function rememberSection(href: string): void {
  window.history.replaceState(null, "", href);
}

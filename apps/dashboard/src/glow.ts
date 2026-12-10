/**
 * A light that follows the pointer across the surfaces marked `data-glow`.
 *
 * The highlight itself is CSS: `[data-glow]` paints a radial gradient centred on two custom
 * properties. This module only keeps those properties under the pointer, which is the part CSS
 * cannot do — `background-position` cannot be driven by cursor coordinates.
 *
 * One listener for the whole page, not one per surface. A report has thirty-odd glow surfaces (four
 * KPI cells, every card, every panel row); a handler on each of them would run on every mouse move
 * whether or not that surface is under the cursor. Here a move resolves at most one surface with
 * `closest`, and a write happens at most once per animation frame — a mouse reports several hundred
 * moves a second, the compositor paints sixty.
 *
 * Coordinates are written as pixels from the surface's own top-left corner, so the gradient stays
 * anchored to the card when the page scrolls or the layout shifts under the cursor.
 */

const SURFACE_SELECTOR = "[data-glow]";

export function installPointerGlow(): () => void {
  if (typeof window === "undefined") return () => {};

  let surface: HTMLElement | null = null;
  let x = 0;
  let y = 0;
  let frame = 0;

  const paint = () => {
    frame = 0;
    if (surface === null) return;
    const box = surface.getBoundingClientRect();
    surface.style.setProperty("--glow-x", `${(x - box.left).toFixed(1)}px`);
    surface.style.setProperty("--glow-y", `${(y - box.top).toFixed(1)}px`);
  };

  const onMove = (event: PointerEvent) => {
    // Touch has no hover: the CSS only shows the light for a fine pointer, and this keeps the
    // coordinates from being written on a phone at all — a tap should not park a highlight on a card.
    if (event.pointerType !== "mouse") return;
    // The CSS asks the document whether a mouse has ever been seen rather than guessing from a media
    // query, which some environments (headless screenshots, a VM without a pointing device) answer
    // "no hover" for even when the pointer exists.
    if (document.documentElement.dataset.pointer !== "fine") {
      document.documentElement.dataset.pointer = "fine";
    }

    x = event.clientX;
    y = event.clientY;
    // Moving between two children of the same surface — a card title, then its body — resolves to
    // that one surface both times, so the light does not stutter as the cursor crosses a boundary.
    surface = event.target instanceof Element ? event.target.closest<HTMLElement>(SURFACE_SELECTOR) : null;
    if (surface !== null && frame === 0) frame = window.requestAnimationFrame(paint);
  };

  document.addEventListener("pointermove", onMove, { passive: true });

  // A scroll moves the surface under a pointer that has not moved, so the light is re-measured
  // against the same cursor position — the alternative is a highlight that lags one gesture behind
  // the page. Nothing is measured when no surface is hovered, which is most of the time.
  const onScroll = () => {
    if (surface !== null && frame === 0) frame = window.requestAnimationFrame(paint);
  };
  document.addEventListener("scroll", onScroll, { passive: true, capture: true });
  window.addEventListener("resize", onScroll, { passive: true });

  return () => {
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("scroll", onScroll, { capture: true });
    window.removeEventListener("resize", onScroll);
    if (frame !== 0) window.cancelAnimationFrame(frame);
    frame = 0;
    surface = null;
    delete document.documentElement.dataset.pointer;
  };
}

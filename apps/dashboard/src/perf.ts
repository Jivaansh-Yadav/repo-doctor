/**
 * Performance tier.
 *
 * Two things decide it: what the device says about itself, and what it actually does. `deviceMemory`
 * (GB, capped at 8) and `hardwareConcurrency` catch the obvious cases — a 4 GB laptop should not be
 * painting a blurred shadow under every card. Frame sampling catches the ones the hints miss: a
 * machine with 8 logical cores whose GPU is software-rastering (a VM, a remote desktop, a laptop in
 * battery saver) reports nothing unusual and still cannot hold 30fps.
 *
 * The tier only ever removes decoration — shadows, the entrance rise, the sheen, the scroll easing.
 * Layout, colour and information are identical in both tiers, because a slow machine should get the
 * same product, faster, not a lesser one.
 */

export type PerfTier = "low" | "high";

/** Median frame interval, in ms, below which we assume the device is comfortable at 60fps. */
const FRAME_BUDGET_MS = 24;
const SAMPLE_FRAMES = 24;

function apply(tier: PerfTier): void {
  document.documentElement.dataset.perf = tier;
}

function deviceHintsLow(): boolean {
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
  };
  if (nav.connection?.saveData === true) return true;
  if (typeof nav.deviceMemory === "number" && nav.deviceMemory > 0 && nav.deviceMemory <= 4) return true;
  if (typeof nav.hardwareConcurrency === "number" && nav.hardwareConcurrency > 0 && nav.hardwareConcurrency <= 2) {
    return true;
  }
  return false;
}

function medianFrameMs(callback: (ms: number) => void): void {
  const samples: number[] = [];
  let last = 0;
  const tick = (now: number) => {
    if (last !== 0) samples.push(now - last);
    last = now;
    if (samples.length < SAMPLE_FRAMES) {
      window.requestAnimationFrame(tick);
      return;
    }
    const sorted = [...samples].sort((a, b) => a - b);
    callback(sorted[Math.floor(sorted.length / 2)] ?? 0);
  };
  window.requestAnimationFrame(tick);
}

/**
 * Resolve the tier once, shortly after the first real paint. A `?perf=low|high` query wins over both
 * heuristics so a slow machine can be forced into the cheap path (and a fast one out of it) when
 * someone is comparing, or when the browser lies.
 */
export function initPerfTier(): void {
  if (document.documentElement.dataset.perf !== undefined) return;

  const asked = new URLSearchParams(window.location.search).get("perf");
  if (asked === "low" || asked === "high") {
    apply(asked);
    return;
  }

  if (deviceHintsLow()) {
    apply("low");
    return;
  }

  apply("high");

  // Wait for the first route to settle before judging the frame rate: the entrance animations and
  // the initial data fetch are not what the user is complaining about.
  window.setTimeout(() => {
    if (document.hidden) return;
    medianFrameMs((ms) => {
      if (ms > FRAME_BUDGET_MS) apply("low");
    });
  }, 1500);
}

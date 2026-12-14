/** @vitest-environment jsdom */
/**
 * The History chart answers questions only when it is read: a hover has to say which pass a point
 * is, when it ran, what it scored and what the score is made of. The old markup put a `<title>` on
 * a two-pixel dot, which is a reading nobody could reach.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ScoreTrend, WeeklyBars } from "../src/components/charts.js";
import type { TrendPoint } from "../src/components/charts.js";
import type { WeekBucket } from "../src/model.js";

afterEach(cleanup);

function point(over: Partial<TrendPoint> = {}): TrendPoint {
  return {
    at: "2026-12-01T10:00:00.000Z",
    score: 80,
    findings: 2,
    counts: { critical: 0, high: 1, medium: 1, low: 0, info: 0 },
    conclusion: "neutral",
    sha: "abcdef1234567890",
    ref: "main",
    pass: "scheduled",
    pullNumber: null,
    ...over,
  };
}

function week(over: Partial<WeekBucket> = {}): WeekBucket {
  return {
    start: "2026-11-30T00:00:00.000Z",
    reviews: 3,
    score: 74,
    findings: { critical: 0, high: 1, medium: 2, low: 0, info: 0 },
    introduced: 3,
    ...over,
  };
}

function tip(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".chart-tip");
}

describe("score trend hover", () => {
  it("answers with the pass, the date, the score and what the score is made of", () => {
    render(
      <ScoreTrend
        points={[
          point({ at: "2026-12-01T10:00:00.000Z", score: 62 }),
          point({ at: "2026-12-05T10:00:00.000Z", score: 88, counts: { critical: 0, high: 0, medium: 0, low: 0, info: 1 } }),
        ]}
      />,
    );

    fireEvent.pointerEnter(document.querySelectorAll(".chart-hit")[1] as Element);

    const reading = tip();
    expect(reading).toBeTruthy();
    expect(reading?.querySelector(".chart-tip-kind")?.textContent).toBe("Full scan");
    expect(reading?.querySelector(".chart-tip-when")?.textContent).toBeTruthy();
    expect(reading?.querySelector(".chart-tip-score")?.textContent).toBe("88/100");
    expect(reading?.querySelectorAll(".chart-tip-line")[0]?.textContent).toBe("1 info");
    expect(reading?.querySelectorAll(".chart-tip-line")[1]?.textContent).toBe("Commit · abcdef1 on main");
  });

  it("names a pull request's diff pass as its own kind of pass", () => {
    render(<ScoreTrend points={[point({ pass: "pr", pullNumber: 41, ref: "fix/auth" })]} />);

    fireEvent.pointerEnter(document.querySelector(".chart-hit") as Element);

    expect(tip()?.querySelector(".chart-tip-kind")?.textContent).toBe("Pull request");
    expect(tip()?.querySelectorAll(".chart-tip-line")[1]?.textContent).toBe("PR #41 · abcdef1 on fix/auth");
  });

  it("crosshairs the point it is reading, and none while nothing is read", () => {
    render(<ScoreTrend points={[point({ score: 70 }), point({ at: "2026-12-04T10:00:00.000Z", score: 92 })]} />);
    expect(document.querySelector(".chart-cross")).toBeNull();

    fireEvent.pointerEnter(document.querySelectorAll(".chart-hit")[1] as Element);

    expect(document.querySelector(".chart-cross")).toBeTruthy();
    expect(document.querySelector(".dot-active")).toBeTruthy();
  });

  it("hides the reading when the pointer leaves the chart", () => {
    render(<ScoreTrend points={[point()]} />);
    fireEvent.pointerEnter(document.querySelector(".chart-hit") as Element);
    expect(tip()).toBeTruthy();

    fireEvent.pointerLeave(document.querySelector(".chart-frame") as Element);

    expect(tip()).toBeNull();
    expect(document.querySelector(".chart-cross")).toBeNull();
  });

  it("steps through the passes with the arrow keys, because a pointer is not the only way to ask", () => {
    render(
      <ScoreTrend
        points={[
          point({ at: "2026-12-01T10:00:00.000Z", score: 70 }),
          point({ at: "2026-12-02T10:00:00.000Z", score: 80 }),
          point({ at: "2026-12-03T10:00:00.000Z", score: 90 }),
        ]}
      />,
    );
    const frame = document.querySelector(".chart-frame") as HTMLElement;

    fireEvent.keyDown(frame, { key: "ArrowRight" });
    expect(tip()?.querySelector(".chart-tip-score")?.textContent).toBe("70/100");

    fireEvent.keyDown(frame, { key: "ArrowRight" });
    expect(tip()?.querySelector(".chart-tip-score")?.textContent).toBe("80/100");

    fireEvent.keyDown(frame, { key: "ArrowLeft" });
    expect(tip()?.querySelector(".chart-tip-score")?.textContent).toBe("70/100");

    fireEvent.keyDown(frame, { key: "Escape" });
    expect(tip()).toBeNull();
  });

  it("leaves no browser tooltip behind on a dot", () => {
    render(<ScoreTrend points={[point(), point({ pass: "pr", pullNumber: 7 })]} />);
    expect(document.querySelectorAll(".chart title")).toHaveLength(0);
  });

  it("reads the pass nearest the pointer anywhere in the plot, not only over a dot", () => {
    render(
      <ScoreTrend
        points={[
          point({ at: "2026-12-01T10:00:00.000Z", score: 70 }),
          point({ at: "2026-12-02T10:00:00.000Z", score: 80 }),
          point({ at: "2026-12-03T10:00:00.000Z", score: 94 }),
        ]}
      />,
    );
    const svg = document.querySelector(".chart") as SVGSVGElement;
    // jsdom lays nothing out, so the plot has to be told the width the browser would have given it.
    const box = {
      left: 0,
      top: 0,
      right: 1040,
      bottom: 230,
      width: 1040,
      height: 230,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
    svg.getBoundingClientRect = () => box as DOMRect;

    // A `MouseEvent` named `pointermove`: jsdom has no `PointerEvent`, and the handler only reads
    // the coordinates, which a mouse event carries. `fireEvent` wraps dispatch in `act` so React
    // flushes the hover state before assertions read the DOM.
    const moveTo = (clientX: number) =>
      fireEvent(svg, new MouseEvent("pointermove", { clientX, bubbles: true, cancelable: true }));

    // Far right of the plot, well past the last dot: the reader still gets that pass.
    moveTo(1020);
    expect(tip()?.querySelector(".chart-tip-score")?.textContent).toBe("94/100");

    // Far left, before the first dot.
    moveTo(40);
    expect(tip()?.querySelector(".chart-tip-score")?.textContent).toBe("70/100");
  });

  it("picks the nearest point by timestamp when reviews are unevenly spaced", () => {
    render(
      <ScoreTrend
        points={[
          point({ at: "2026-12-01T00:00:00.000Z", score: 60 }),
          point({ at: "2026-12-01T01:00:00.000Z", score: 75 }),
          point({ at: "2026-12-10T00:00:00.000Z", score: 96 }),
        ]}
      />,
    );
    const svg = document.querySelector(".chart") as SVGSVGElement;
    svg.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1040, bottom: 230, width: 1040, height: 230, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

    // 75% across the timeline is much closer to Dec 10 than to the clustered Dec 1 points.
    fireEvent(svg, new MouseEvent("pointermove", { clientX: 780, bubbles: true, cancelable: true }));
    expect(tip()?.querySelector(".chart-tip-score")?.textContent).toBe("96/100");
  });

  it("says what a pass changed against the one before it", () => {
    render(
      <ScoreTrend
        points={[
          point({ at: "2026-12-01T10:00:00.000Z", score: 62, findings: 5 }),
          point({ at: "2026-12-05T10:00:00.000Z", score: 88, findings: 2 }),
        ]}
      />,
    );

    fireEvent.pointerEnter(document.querySelectorAll(".chart-hit")[1] as Element);

    const delta = document.querySelector(".chart-tip-delta");
    expect(delta?.textContent).toBe("+26 points since the previous full scan · -3 findings");
    expect(delta?.classList.contains("is-up")).toBe(true);

    // The first pass in the window has nothing to be compared with, and inventing a zero would be
    // reporting a change that never happened.
    fireEvent.pointerEnter(document.querySelectorAll(".chart-hit")[0] as Element);
    expect(document.querySelector(".chart-tip-delta")).toBeNull();
  });
});

describe("weekly bars hover", () => {
  it("tells a whole week's story from anywhere in its column", () => {
    render(<WeeklyBars weeks={[week(), week({ start: "2026-12-07T00:00:00.000Z", introduced: 5, reviews: 1, score: null })]} />);

    fireEvent.pointerEnter(document.querySelectorAll(".chart-hit")[1] as Element);

    const reading = tip();
    expect(reading?.querySelector(".chart-tip-kind")?.textContent).toBe("Week");
    expect(reading?.querySelector(".chart-tip-score")?.textContent).toBe("5 findings");
    expect(reading?.querySelectorAll(".chart-tip-line")[0]?.textContent).toBe("1 high · 2 medium");
    // No full scan that week means no mean to report, and a "0" would be a lie about it.
    expect(reading?.querySelectorAll(".chart-tip-line")[1]?.textContent).toBe("1 review");
  });

  it("reads a week with its mean score when one was scored", () => {
    render(<WeeklyBars weeks={[week()]} />);
    fireEvent.pointerEnter(document.querySelector(".chart-hit") as Element);

    expect(tip()?.querySelectorAll(".chart-tip-line")[1]?.textContent).toBe("3 reviews · mean 74/100");
    expect(document.querySelectorAll(".chart title")).toHaveLength(0);
  });
});

/**
 * The chart primitives: SVG and CSS, no chart library.
 *
 * Every mark here is a few dozen elements, and the heaviest page draws under a thousand of them, so a
 * 40 kB dependency would buy nothing and cost a layout pass. The one size-dependent piece - the score
 * trend - is given explicit dimensions by its caller rather than measured at runtime.
 *
 * Two rules the colours follow, because a dashboard about severity gets this wrong easily: the ramp
 * comes from the score (`gradeColor`), never from a per-chart palette of its own, and a tone travels
 * as a class or a custom property so the stylesheet can keep the same hue legible in both themes.
 * Nothing here reaches for a colour directly.
 */

import { useState } from "react";
import type React from "react";
import type { Conclusion, Pass, SeverityCounts } from "../api.js";
import type { DayCell, PanelStatus, PortfolioBand, WeekBucket } from "../model.js";
import { SEVERITIES } from "../model.js";
import { clamp, fullDate, gradeColor, gradeOf, monthDay, shortSha, signed } from "../format.js";

/** A compact letter-grade chip tinted by the phosphor→red ramp. The score sets the colour so the
   grade reads the same whether it sits in a table cell, a ring, or a panel header. */
export function GradeBadge({ score, size = "sm" }: { score: number; size?: "sm" | "md" }) {
  const color = gradeColor(score);
  return (
    <span
      className={`grade-badge grade-badge--${size}`}
      // The ramp colour travels as a custom property so the stylesheet decides how much of it a
      // theme can use: neon on near-black, the same hue mixed toward the ink on white.
      style={{ "--grade": color } as React.CSSProperties}
      aria-label={`Grade ${gradeOf(score)}`}
    >
      {gradeOf(score)}
    </span>
  );
}

const TONE_CLASS: Readonly<Record<PanelStatus | "good" | "warn" | "bad" | "neutral", string>> = {
  normal: "good",
  watch: "warn",
  attention: "warn",
  critical: "bad",
  good: "good",
  warn: "warn",
  bad: "bad",
  neutral: "neutral",
};

export function ScoreRing({ score, grade }: { score: number; grade: string }) {
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const filled = (circumference * clamp(score)) / 100;
  const tone = score >= 90 ? "good" : score >= 75 ? "warn" : "bad";
  const color = gradeColor(score);

  return (
    <div className={`ring tone-${tone}`}>
      <svg viewBox="0 0 128 128" role="img" aria-label={`Health score ${score} out of 100`}>
        <circle className="ring-track" cx="64" cy="64" r={radius} />
        <circle
          className="ring-fill"
          cx="64"
          cy="64"
          r={radius}
          transform="rotate(-90 64 64)"
          // The arc is drawn by CSS from these three numbers: the circumference, the filled part,
          // and the grade colour. Keeping them on the element means the draw-on animation does not
          // need a timer in the component, and a score change animates from the old arc.
          style={
            {
              "--ring-len": circumference,
              "--ring-fill": filled,
              "--ring-colour": color,
            } as React.CSSProperties
          }
        />
      </svg>
      <div className="ring-label">
        <strong style={{ color }}>{score}</strong>
        <span>
          /100 · {grade}
        </span>
      </div>
    </div>
  );
}

export function Sparkline({
  values,
  tone = "neutral",
  width = 96,
  height = 26,
}: {
  values: number[];
  tone?: PanelStatus | "good" | "warn" | "bad" | "neutral";
  width?: number;
  height?: number;
}) {
  const max = Math.max(1, ...values);
  const flat = values.every((value) => value === 0);
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const points = values.map((value, index) => {
    const x = index * step;
    // A panel with nothing open is not at zero: draw its baseline down the middle so the card
    // reads as "quiet", not as a chart that failed to load.
    const y = flat ? height / 2 : height - 4 - (value / max) * (height - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const last = points[points.length - 1];
  const [lastX, lastY] = last ? last.split(",") : ["0", "0"];

  return (
    <svg
      className={`spark tone-stroke-${TONE_CLASS[tone]}`}
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      role="img"
      aria-label={`Trend: ${values.join(", ")}`}
      preserveAspectRatio="none"
    >
      <polyline className="spark-line" points={points.join(" ")} />
      {flat ? null : <circle className="spark-dot" cx={lastX} cy={lastY} r="2.4" />}
    </svg>
  );
}

export interface TrendPoint {
  at: string;
  score: number;
  findings: number;
  /** The severity split behind the score, so a hover says what the number is made of. */
  counts: SeverityCounts;
  conclusion: Conclusion;
  /** The commit the pass scored, and the ref it ran on. */
  sha: string;
  ref: string;
  pass: Pass;
  pullNumber: number | null;
}

const PASS_LABEL: Readonly<Record<Pass, string>> = {
  scheduled: "Full scan",
  manual: "Full scan",
  local: "Local scan",
  pr: "Pull request",
  commit: "Commit pass",
};

/** "2 high · 1 medium", or the sentence for a pass that found nothing. */
function split(counts: SeverityCounts): string {
  const parts = SEVERITIES.filter((severity) => counts[severity] > 0).map(
    (severity) => `${counts[severity]} ${severity}`,
  );
  return parts.length === 0 ? "Nothing found" : parts.join(" · ");
}

/** A pass that scores the whole branch, as opposed to one that scores a diff. */
function isScan(point: TrendPoint): boolean {
  return point.pass === "scheduled" || point.pass === "manual" || point.pass === "local";
}

/** The pass this one should be compared against: the previous full scan for a scan, the previous
   pass of any kind for a diff pass, and nothing at all for the first review in the window. */
function baselineFor(points: readonly TrendPoint[], index: number): TrendPoint | null {
  const point = points[index];
  if (!point) return null;
  if (isScan(point)) {
    for (let back = index - 1; back >= 0; back -= 1) {
      const candidate = points[back];
      if (candidate && isScan(candidate)) return candidate;
    }
    return null;
  }
  return points[index - 1] ?? null;
}

/** One step along a chart's marks, wrapping at both ends; the first key press starts at the near end. */
function stepIndex(current: number | null, delta: number, size: number): number | null {
  if (size === 0) return null;
  if (current === null) return delta > 0 ? 0 : size - 1;
  return (current + delta + size) % size;
}

/**
 * The tooltip a chart opens on hover. It is positioned in percentages of the viewBox rather than in
 * pixels: the chart is a full-width SVG with a fixed aspect ratio, so a percentage of the box is the
 * same place as a coordinate in the drawing, at every size the card takes.
 */
function ChartTip({
  x,
  y,
  width,
  height,
  children,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  children: React.ReactNode;
}) {
  // Near an edge the card hangs the other way, and near the top it drops below the point instead of
  // above it, so the reading never leaves the chart's own space.
  const edge = x < width * 0.16 ? "start" : x > width * 0.84 ? "end" : "middle";
  const below = y < height * 0.34;
  return (
    <div
      className={`chart-tip chart-tip--${edge}${below ? " chart-tip--below" : ""}`}
      style={{ left: `${(x / width) * 100}%`, top: `${(y / height) * 100}%` }}
      role="presentation"
    >
      {children}
    </div>
  );
}

export function ScoreTrend({ points }: { points: TrendPoint[] }) {
  const [active, setActive] = useState<number | null>(null);
  const width = 1040;
  const height = 230;
  const pad = { left: 34, right: 14, top: 16, bottom: 24 };
  if (points.length === 0) return <p className="muted">No reviews yet.</p>;

  const times = points.map((point) => new Date(point.at).getTime());
  const minTime = Math.min(...times);
  const maxTime = Math.max(...times);
  const span = Math.max(1, maxTime - minTime);
  const scores = points.map((point) => point.score);
  const floor = Math.min(40, Math.floor(Math.min(...scores) / 10) * 10);

  const x = (at: string) => pad.left + ((new Date(at).getTime() - minTime) / span) * (width - pad.left - pad.right);
  const y = (score: number) => pad.top + (1 - (score - floor) / (100 - floor)) * (height - pad.top - pad.bottom);
  const step = (width - pad.left - pad.right) / Math.max(1, points.length - 1);

  const scans = points.filter((point) => point.pass === "scheduled" || point.pass === "manual" || point.pass === "local");
  const line = scans.map((point) => `${x(point.at).toFixed(1)},${y(point.score).toFixed(1)}`).join(" ");
  const area = `${pad.left},${height - pad.bottom} ${line} ${(width - pad.right).toFixed(1)},${height - pad.bottom}`;

  const gridlines = [floor, Math.round((floor + 100) / 2), 100].filter((value, index, all) => all.indexOf(value) === index);
  // First, middle and last, without repeating a point when the series is short
  // or every review landed in the same second.
  const ticks = [points[0], points[Math.floor(points.length / 2)], points[points.length - 1]]
    .filter((point): point is TrendPoint => Boolean(point))
    .filter((point, index, all) => all.findIndex((candidate) => candidate.at === point.at) === index);

  const hovered = active === null ? null : (points[active] ?? null);
  const cursorX = hovered ? x(hovered.at) : 0;
  const cursorY = hovered ? y(hovered.score) : 0;
  const baseline = active === null ? null : baselineFor(points, active);
  const scoreDelta = hovered && baseline ? hovered.score - baseline.score : null;
  const findingDelta = hovered && baseline ? hovered.findings - baseline.findings : null;

  /** The pass nearest the pointer, measured in the drawing's own coordinates so the same code works
      at every width the card takes. The whole plot answers a pointer move, not just the columns the
      points own: a reader who is a few pixels off should still get a reading. */
  const indexAtPointer = (event: React.PointerEvent<SVGSVGElement>): number | null => {
    if (points.length === 0) return null;
    const box = event.currentTarget.getBoundingClientRect();
    const plotWidth = (box.width * (width - pad.left - pad.right)) / width;
    if (!(plotWidth > 0)) return null;
    const plotLeft = box.left + (box.width * pad.left) / width;
    const ratio = clamp((event.clientX - plotLeft) / plotWidth, 0, 1);
    const svgX = pad.left + ratio * (width - pad.left - pad.right);
    let bestIndex = 0;
    let bestDist = Infinity;
    for (let i = 0; i < points.length; i += 1) {
      const dist = Math.abs(x(points[i]!.at) - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIndex = i;
      }
    }
    return bestIndex;
  };

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const index = indexAtPointer(event);
    if (index !== null && index !== active) setActive(index);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => stepIndex(current, 1, points.length));
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => stepIndex(current, -1, points.length));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(points.length - 1);
    } else if (event.key === "Escape") {
      setActive(null);
    }
  };

  return (
    <div
      className="chart-frame"
      role="group"
      tabIndex={0}
      aria-label={`Score trend across ${points.length} reviews, from ${scores[0]} to ${scores[scores.length - 1]}. Use the arrow keys to read each pass.`}
      onKeyDown={onKeyDown}
      onPointerLeave={() => setActive(null)}
      onBlur={() => setActive(null)}
    >
      <svg className="chart" viewBox={`0 0 ${width} ${height}`} aria-hidden="true" onPointerMove={onPointerMove}>
        {/* The backdrop is the plot's own hover surface: it sits under every mark, so a move over
            empty space — between two points, in the padding, over a gridline — still reads. */}
        <rect className="chart-surface" x="0" y="0" width={width} height={height} />
        {gridlines.map((value) => (
          <g key={value}>
            <line className="grid" x1={pad.left} x2={width - pad.right} y1={y(value)} y2={y(value)} />
            <text className="axis" x={pad.left - 8} y={y(value) + 3} textAnchor="end">
              {value}
            </text>
          </g>
        ))}

        <polygon className="area" points={area} />
        <polyline className="line" points={line} />

        {points
          .filter((point) => !scans.includes(point))
          .map((point, index) => (
            <circle key={`diff-${index}-${point.at}`} className="dot-soft" cx={x(point.at)} cy={y(point.score)} r="2" />
          ))}

        {scans.map((point, index) => (
          <circle key={`scan-${index}-${point.at}`} className="dot-scan" cx={x(point.at)} cy={y(point.score)} r="3.4" />
        ))}

        {hovered ? (
          <g className="chart-cursor">
            <line className="chart-cross" x1={cursorX} x2={cursorX} y1={pad.top} y2={height - pad.bottom} />
            <circle className="dot-active" cx={cursorX} cy={cursorY} r="5.2" />
          </g>
        ) : null}

        {/* A column per point, on top of the backdrop: a pointer that lands near a dot takes that
            dot's column, and the two-pixel circle itself is never the only target. */}
        {points.map((point, index) => {
          const centre = x(point.at);
          const left = Math.max(pad.left, centre - step / 2);
          const right = Math.min(width - pad.right, centre + step / 2);
          return (
            <rect
              key={`hit-${index}-${point.at}`}
              className="chart-hit"
              x={left}
              y={pad.top}
              width={Math.max(4, right - left)}
              height={height - pad.top - pad.bottom}
              onPointerEnter={() => setActive(index)}
            />
          );
        })}

        {ticks.map((point) => (
          <text key={`tick-${point.at}`} className="axis tick" x={x(point.at)} y={height - 6} textAnchor="middle">
            {monthDay(point.at)}
          </text>
        ))}
      </svg>

      {hovered ? (
        <ChartTip x={cursorX} y={cursorY} width={width} height={height}>
          <span className="chart-tip-head">
            <span className="chart-tip-kind">{PASS_LABEL[hovered.pass]}</span>
            <span className="chart-tip-when">{fullDate(hovered.at)}</span>
          </span>
          <span className="chart-tip-score" style={{ color: gradeColor(hovered.score) }}>
            {hovered.score}
            <span>/100</span>
          </span>
          <span className="chart-tip-line">{split(hovered.counts)}</span>
          <span className="chart-tip-line chart-tip-line--mono">
            {hovered.pullNumber === null ? "Commit" : `PR #${hovered.pullNumber}`} · {shortSha(hovered.sha)} on{" "}
            {hovered.ref}
          </span>
          {scoreDelta === null ? null : (
            <span className={`chart-tip-delta${scoreDelta > 0 ? " is-up" : scoreDelta < 0 ? " is-down" : ""}`}>
              {scoreDelta === 0 ? "No change" : `${signed(scoreDelta)} points`} since the previous{" "}
              {isScan(hovered) ? "full scan" : "pass"}
              {findingDelta === null || findingDelta === 0
                ? ""
                : ` · ${signed(findingDelta)} finding${Math.abs(findingDelta) === 1 ? "" : "s"}`}
            </span>
          )}
        </ChartTip>
      ) : null}

      <span className="sr-only" aria-live="polite">
        {hovered
          ? `${PASS_LABEL[hovered.pass]}, ${fullDate(hovered.at)}, ${hovered.score} out of 100, ${split(hovered.counts)}`
          : ""}
      </span>
    </div>
  );
}

export function WeeklyBars({ weeks }: { weeks: WeekBucket[] }) {
  const [active, setActive] = useState<number | null>(null);
  const width = 760;
  const height = 96;
  const pad = { left: 34, right: 14, top: 8, bottom: 18 };
  const max = Math.max(1, ...weeks.map((week) => week.introduced));
  const slot = (width - pad.left - pad.right) / Math.max(1, weeks.length);
  const barWidth = Math.max(4, slot * 0.58);
  const inner = height - pad.top - pad.bottom;

  const hovered = active === null ? null : (weeks[active] ?? null);
  const hoveredHeight = hovered ? (hovered.introduced / max) * inner : 0;

  /** The week under the pointer, resolved in the drawing's coordinates so the strip answers a move
      anywhere in it, not only inside a column. */
  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (weeks.length === 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    const plotWidth = (box.width * (width - pad.left - pad.right)) / width;
    if (!(plotWidth > 0)) return;
    const plotLeft = box.left + (box.width * pad.left) / width;
    const ratio = clamp((event.clientX - plotLeft) / plotWidth, 0, 1);
    const index = Math.min(weeks.length - 1, Math.floor(ratio * weeks.length));
    if (index !== active) setActive(index);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => stepIndex(current, 1, weeks.length));
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => stepIndex(current, -1, weeks.length));
    } else if (event.key === "Escape") {
      setActive(null);
    }
  };

  return (
    <div
      className="chart-frame"
      role="group"
      tabIndex={0}
      aria-label={`Findings introduced per week across ${weeks.length} weeks. Use the arrow keys to read each week.`}
      onKeyDown={onKeyDown}
      onPointerLeave={() => setActive(null)}
      onBlur={() => setActive(null)}
    >
      <svg className="chart" viewBox={`0 0 ${width} ${height}`} aria-hidden="true" onPointerMove={onPointerMove}>
        <rect className="chart-surface" x="0" y="0" width={width} height={height} />
        {weeks.map((week, index) => {
          const barHeight = (week.introduced / max) * inner;
          const x = pad.left + index * slot + (slot - barWidth) / 2;
          let cursor = height - pad.bottom;
          return (
            <g key={week.start}>
              {SEVERITIES.map((severity) => {
                const count = week.findings[severity];
                if (count === 0) return null;
                const segment = (count / Math.max(1, week.introduced)) * barHeight;
                cursor -= segment;
                return (
                  <rect
                    key={severity}
                    className={`bar bar--${severity}`}
                    x={x}
                    y={cursor}
                    width={barWidth}
                    height={Math.max(1, segment)}
                    rx="1.5"
                  />
                );
              })}
              {week.introduced === 0 ? (
                <rect className="bar bar--empty" x={x} y={height - pad.bottom - 2} width={barWidth} height="2" rx="1" />
              ) : null}
            </g>
          );
        })}
        <line className="grid" x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} />
        {weeks.length > 0 ? (
          <>
            <text className="axis" x={pad.left} y={height - 4}>
              {monthDay(weeks[0]?.start ?? "")}
            </text>
            <text className="axis" x={width - pad.right} y={height - 4} textAnchor="end">
              {monthDay(weeks[weeks.length - 1]?.start ?? "")}
            </text>
          </>
        ) : null}

        {/* One column per week rather than one target per segment: a two-pixel band is not a target,
            and a week's story is the whole stack, not the band the pointer happened to land on. */}
        {weeks.map((week, index) => (
          <rect
            key={`hit-${week.start}`}
            className="chart-hit"
            x={pad.left + index * slot}
            y={pad.top}
            width={slot}
            height={inner}
            onPointerEnter={() => setActive(index)}
          />
        ))}
      </svg>

      {hovered && active !== null ? (
        <ChartTip
          x={pad.left + active * slot + slot / 2}
          y={height - pad.bottom - Math.max(6, hoveredHeight)}
          width={width}
          height={height}
        >
          <span className="chart-tip-head">
            <span className="chart-tip-kind">Week</span>
            <span className="chart-tip-when">
              {monthDay(hovered.start)} – {monthDay(new Date(new Date(hovered.start).getTime() + 6 * 86_400_000).toISOString())}
            </span>
          </span>
          <span className="chart-tip-score">
            {hovered.introduced}
            <span> findings</span>
          </span>
          <span className="chart-tip-line">{split(hovered.findings)}</span>
          <span className="chart-tip-line chart-tip-line--mono">
            {hovered.reviews} review{hovered.reviews === 1 ? "" : "s"}
            {hovered.score === null ? "" : ` · mean ${hovered.score}/100`}
          </span>
        </ChartTip>
      ) : null}

      <span className="sr-only" aria-live="polite">
        {hovered ? `Week of ${monthDay(hovered.start)}, ${hovered.introduced} findings, ${split(hovered.findings)}` : ""}
      </span>
    </div>
  );
}

export function SeverityBar({ counts, compact = false }: { counts: SeverityCounts; compact?: boolean }) {
  const total = SEVERITIES.reduce((sum, severity) => sum + counts[severity], 0);
  return (
    <div className={`sev ${compact ? "sev--compact" : ""}`}>
      <div className="sev-track" role="img" aria-label={`${total} findings by severity`}>
        {SEVERITIES.map((severity) =>
          counts[severity] === 0 ? null : (
            <span
              key={severity}
              className={`sev-seg sev-seg--${severity}`}
              style={{ width: `${(counts[severity] / Math.max(1, total)) * 100}%` }}
              title={`${counts[severity]} ${severity}`}
            />
          ),
        )}
        {total === 0 ? <span className="sev-seg sev-seg--none" style={{ width: "100%" }} /> : null}
      </div>
      <ul className="sev-legend">
        {SEVERITIES.map((severity) => (
          <li key={severity} className={counts[severity] === 0 ? "is-zero" : ""}>
            <span className={`dot dot--${severity}`} />
            <span className="sev-count">{counts[severity]}</span>
            <span className="sev-name">{severity}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One bar per severity, always all five.
 *
 * The Exposure card used to draw a single stacked track and hide the levels with nothing in them, so
 * a report with three highs was one bar and a line of text: the card shrank to a third of the column
 * and said nothing about the four levels it was not showing. Every level keeps its row and its empty
 * track — a bar with nothing in it is the reading "none of these", which is information, and a card
 * that holds the same height from one report to the next stops the column jumping between scans.
 */
export function SeverityRows({ counts }: { counts: SeverityCounts }) {
  const peak = Math.max(1, ...SEVERITIES.map((severity) => counts[severity]));
  return (
    <ul className="sev-rows">
      {SEVERITIES.map((severity) => {
        const count = counts[severity];
        return (
          <li key={severity} className={`sev-row${count === 0 ? " is-zero" : ""}`}>
            <span className={`dot dot--${severity}`} aria-hidden="true" />
            <span className="sev-row-name">{severity}</span>
            <span className="sev-row-track">
              {count === 0 ? null : (
                <span
                  className={`sev-row-fill sev-row-fill--${severity}`}
                  style={{ width: `${Math.max(3, (count / peak) * 100)}%` }}
                />
              )}
            </span>
            <span className="sev-row-count">
              {count}
              <span className="sr-only"> {severity} findings</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function DistributionBars({ bands }: { bands: PortfolioBand[] }) {
  const max = Math.max(1, ...bands.map((band) => band.count));
  return (
    <div className="dist" role="img" aria-label="Repositories by health band">
      {bands.map((band) => (
        <div key={band.label} className={`dist-col dist-col--${band.label.toLowerCase().replace(/\s/g, "-")}`}>
          <span className="dist-count">{band.count}</span>
          <div className="dist-track">
            <div className="dist-fill" style={{ height: `${Math.max(3, (band.count / max) * 100)}%` }} />
          </div>
          <span className="dist-label">{band.label}</span>
        </div>
      ))}
    </div>
  );
}

export function HeatGrid({ days }: { days: DayCell[] }) {
  const columns: DayCell[][] = [];
  for (let index = 0; index < days.length; index += 7) columns.push(days.slice(index, index + 7));
  const max = Math.max(1, ...days.map((day) => day.findings));

  return (
    <div className="heat" role="img" aria-label="Findings introduced per day over the last twelve weeks">
      {columns.map((column) => (
        <div key={column[0]?.day ?? "week"} className="heat-col">
          {column.map((day) => {
            const level = day.findings === 0 ? 0 : Math.min(4, Math.ceil((day.findings / max) * 4));
            return (
              <span
                key={day.day}
                className={`heat-cell heat-cell--${level}`}
                title={`${day.day} · ${day.findings} findings · ${day.reviews} reviews`}
              />
            );
          })}
        </div>
      ))}
      <div className="heat-months">
        {columns
          .filter((_, index) => index % 4 === 0)
          .map((column) => (
            <span key={column[0]?.day ?? "month"}>{monthDay(column[0]?.day ?? "")}</span>
          ))}
      </div>
    </div>
  );
}

export function ScoreBar({ score }: { score: number }) {
  const tone = score >= 90 ? "good" : score >= 75 ? "warn" : "bad";
  return (
    <span className={`scorebar tone-${tone}`} title={`${score}/100`}>
      <span className="scorebar-fill" style={{ width: `${clamp(score)}%` }} />
    </span>
  );
}

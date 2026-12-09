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

import type React from "react";
import type { SeverityCounts } from "../api.js";
import type { DayCell, PanelStatus, PortfolioBand, WeekBucket } from "../model.js";
import { SEVERITIES } from "../model.js";
import { clamp, gradeColor, gradeOf, monthDay } from "../format.js";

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
  pass: string;
  pullNumber: number | null;
}

export function ScoreTrend({ points }: { points: TrendPoint[] }) {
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

  const scans = points.filter((point) => point.pass === "scheduled" || point.pass === "manual" || point.pass === "local");
  const line = scans.map((point) => `${x(point.at).toFixed(1)},${y(point.score).toFixed(1)}`).join(" ");
  const area = `${pad.left},${height - pad.bottom} ${line} ${(width - pad.right).toFixed(1)},${height - pad.bottom}`;

  const gridlines = [floor, Math.round((floor + 100) / 2), 100].filter((value, index, all) => all.indexOf(value) === index);
  // First, middle and last, without repeating a point when the series is short
  // or every review landed in the same second.
  const ticks = [points[0], points[Math.floor(points.length / 2)], points[points.length - 1]]
    .filter((point): point is TrendPoint => Boolean(point))
    .filter((point, index, all) => all.findIndex((candidate) => candidate.at === point.at) === index);

  return (
    <svg
      className="chart"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Score trend across ${points.length} reviews, from ${scores[0]} to ${scores[scores.length - 1]}`}
    >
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
          <circle key={`diff-${index}-${point.at}`} className="dot-soft" cx={x(point.at)} cy={y(point.score)} r="2">
            <title>
              {`${point.pullNumber === null ? "Commit pass" : `PR #${point.pullNumber}`} · ${point.score}/100 · ${monthDay(point.at)}`}
            </title>
          </circle>
        ))}

      {scans.map((point, index) => (
        <circle key={`scan-${index}-${point.at}`} className="dot-scan" cx={x(point.at)} cy={y(point.score)} r="3.4">
          <title>{`Full scan · ${point.score}/100 · ${monthDay(point.at)}`}</title>
        </circle>
      ))}

      {ticks.map((point) => (
        <text key={`tick-${point.at}`} className="axis tick" x={x(point.at)} y={height - 6} textAnchor="middle">
          {monthDay(point.at)}
        </text>
      ))}
    </svg>
  );
}

export function WeeklyBars({ weeks }: { weeks: WeekBucket[] }) {
  const width = 760;
  const height = 96;
  const pad = { left: 34, right: 14, top: 8, bottom: 18 };
  const max = Math.max(1, ...weeks.map((week) => week.introduced));
  const slot = (width - pad.left - pad.right) / Math.max(1, weeks.length);
  const barWidth = Math.max(4, slot * 0.58);
  const inner = height - pad.top - pad.bottom;

  return (
    <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Findings introduced per week">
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
                >
                  <title>{`${monthDay(week.start)} · ${count} ${severity}`}</title>
                </rect>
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
    </svg>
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

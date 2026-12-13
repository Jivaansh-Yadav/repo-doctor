import type { CompositeDimensionKey, RepositoryAnalytics } from "../analytics.js";
import { relativeTime, shortSha } from "../format.js";
import { GradeBadge } from "./charts.js";
import { MicroLabel } from "./ui.js";
import type { AnalyticsTab } from "./AnalyticsExplorer.js";

function toneOfScore(score: number): "good" | "warn" | "bad" {
  if (score >= 90) return "good";
  if (score >= 75) return "warn";
  return "bad";
}

function formatSlope(slope: number): string {
  if (slope === 0) return "0.00";
  return `${slope > 0 ? "+" : ""}${slope.toFixed(2)}`;
}

const DIMENSION_META: Record<
  CompositeDimensionKey,
  { tab: AnalyticsTab; colorVar: string; unit: (n: number) => string; detail: string }
> = {
  main: {
    tab: "branches",
    colorVar: "var(--accent)",
    unit: (n) => `${n} ${n === 1 ? "run" : "runs"}`,
    detail: "Default branch full scans & pushes",
  },
  commits: {
    tab: "commits",
    colorVar: "var(--teal-500)",
    unit: (n) => `${n} ${n === 1 ? "commit" : "commits"}`,
    detail: "Recency-weighted (λ = 0.85)",
  },
  prs: {
    tab: "prs",
    colorVar: "var(--violet-500)",
    unit: (n) => `${n} ${n === 1 ? "PR run" : "PR runs"}`,
    detail: "Pull request review passes",
  },
  branches: {
    tab: "branches",
    colorVar: "var(--ok)",
    unit: (n) => `${n} ${n === 1 ? "branch" : "branches"}`,
    detail: "Cross-branch weighted health",
  },
};

export function MainAnalytics({
  analytics,
  activeTab,
  onSelectTab,
}: {
  analytics: RepositoryAnalytics;
  activeTab: AnalyticsTab;
  onSelectTab: (tab: AnalyticsTab, branchFilter?: string) => void;
}) {
  const { composite, mainBranch } = analytics;
  const compositeTone = toneOfScore(composite.score);
  const mainTone = toneOfScore(mainBranch.score);
  const slopeTone = composite.trendSlope > 0.05 ? "good" : composite.trendSlope < -0.05 ? "bad" : "neutral";
  const activeTerms = composite.terms.filter((term) => term.active);

  return (
    <section className="card main-analytics" id="main-analytics" aria-labelledby="main-analytics-title">
      <div className="main-analytics-head">
        <div>
          <MicroLabel>Main analytics · {mainBranch.branchName}</MicroLabel>
          <h2 id="main-analytics-title" className="main-analytics-title">
            Composite score summation &amp; main branch health
          </h2>
        </div>
        <div className="main-analytics-nav" aria-label="Jump to analytics view">
          <button
            type="button"
            className={`main-analytics-jump${activeTab === "commits" ? " is-active" : ""}`}
            onClick={() => onSelectTab("commits")}
          >
            Commits ({analytics.commits.count})
          </button>
          <button
            type="button"
            className={`main-analytics-jump${activeTab === "prs" ? " is-active" : ""}`}
            onClick={() => onSelectTab("prs")}
          >
            PRs ({analytics.pullRequests.uniquePrs})
          </button>
          <button
            type="button"
            className={`main-analytics-jump${activeTab === "branches" ? " is-active" : ""}`}
            onClick={() => onSelectTab("branches")}
          >
            Branches ({analytics.branches.count})
          </button>
        </div>
      </div>

      <div className="main-analytics-hero">
        <div className="main-analytics-composite">
          <div className="composite-score-row">
            <div className="composite-score-value">
              <span className={`composite-num tone-text-${compositeTone}`}>{composite.score}</span>
              <span className="composite-denom">/100</span>
            </div>
            <div className="composite-score-meta">
              <div className="composite-grade-line">
                <GradeBadge score={composite.score} size="md" />
                <span className="composite-label">Composite total</span>
              </div>
              <p className="muted small">
                {composite.totalReviews} {composite.totalReviews === 1 ? "review" : "reviews"} across{" "}
                {activeTerms.length} active {activeTerms.length === 1 ? "dimension" : "dimensions"}
              </p>
            </div>
          </div>

          <div className="formula-panel" aria-label="Composite summation formula">
            <div className="formula-head">
              <span className="formula-symbol">S = Σ ŵᵢ · sᵢ</span>
              <span className="muted small">Weights renormalize across active dimensions</span>
            </div>
            <code className="formula-equation">{composite.formula}</code>

            <div className="contrib-bar" role="img" aria-label={`Composite score bar totaling ${composite.score} of 100`}>
              {activeTerms.map((term) => (
                <span
                  key={term.key}
                  className="contrib-segment"
                  style={{
                    width: `${Math.max(0, Math.min(100, term.contribution))}%`,
                    background: DIMENSION_META[term.key].colorVar,
                  }}
                  title={`${term.label}: ${(term.weight * 100).toFixed(0)}% × ${term.score} = +${term.contribution.toFixed(1)} pts`}
                />
              ))}
            </div>
            <div className="contrib-legend">
              {activeTerms.map((term) => (
                <span key={term.key} className="contrib-legend-item">
                  <span
                    className="contrib-dot"
                    style={{ background: DIMENSION_META[term.key].colorVar }}
                    aria-hidden="true"
                  />
                  <span>{term.label}</span>
                  <strong className="mono">+{term.contribution.toFixed(1)}</strong>
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="main-branch-panel">
          <div className="main-branch-top">
            <div>
              <span className="main-branch-kicker">
                Main branch · <code className="mono">{mainBranch.branchName}</code>
              </span>
              <div className="main-branch-score-line">
                <strong className={`main-branch-num tone-text-${mainTone}`}>{mainBranch.score}</strong>
                <span className="muted small">/ 100</span>
                <span className="muted small">· {mainBranch.passRate}% pass rate (≥90)</span>
              </div>
            </div>
            <button
              type="button"
              className="link small"
              onClick={() => onSelectTab("branches", mainBranch.branchName)}
            >
              Inspect branch →
            </button>
          </div>

          <dl className="math-stats-grid">
            <div className="math-stat">
              <dt>Cumulative sum (Σ sᵢ)</dt>
              <dd className="mono">
                {composite.totalScorePoints.toLocaleString()}
                <span className="muted"> / {composite.maxScorePoints.toLocaleString()}</span>
              </dd>
              <span className="math-stat-sub">
                {composite.cumulativeEfficiency}% cumulative efficiency
              </span>
            </div>
            <div className="math-stat">
              <dt>Central tendency</dt>
              <dd className="mono">
                μ {composite.mean} · x̃ {composite.median}
              </dd>
              <span className="math-stat-sub">
                Main range {mainBranch.min}–{mainBranch.max} ({mainBranch.fullScans} full · {mainBranch.commits} commits)
              </span>
            </div>
            <div className="math-stat">
              <dt>Volatility &amp; stability</dt>
              <dd className="mono">
                σ {composite.stdDev} · {composite.stabilityIndex}/100
              </dd>
              <span className="math-stat-sub">
                Stability = 100 − 2σ across all runs
              </span>
            </div>
            <div className="math-stat">
              <dt>OLS trend slope (β₁)</dt>
              <dd className={`mono tone-text-${slopeTone}`}>
                {formatSlope(composite.trendSlope)} pts/run
              </dd>
              <span className="math-stat-sub">
                {mainBranch.latestSha ? `HEAD ${shortSha(mainBranch.latestSha)}` : "No head SHA"}
                {mainBranch.latestAt ? ` · ${relativeTime(mainBranch.latestAt)}` : ""}
              </span>
            </div>
          </dl>
        </div>
      </div>

      <div className="dimension-grid" role="list" aria-label="Composite score breakdown by dimension">
        {composite.terms.map((term) => {
          const meta = DIMENSION_META[term.key];
          const tone = term.active ? toneOfScore(term.score) : "neutral";
          return (
            <button
              key={term.key}
              type="button"
              role="listitem"
              className={`dimension-card${term.active ? "" : " is-inactive"}`}
              onClick={() =>
                onSelectTab(meta.tab, term.key === "main" ? mainBranch.branchName : undefined)
              }
            >
              <div className="dimension-card-head">
                <span className="dimension-name">
                  <span
                    className="contrib-dot"
                    style={{ background: meta.colorVar }}
                    aria-hidden="true"
                  />
                  {term.label}
                </span>
                <span className="dimension-weight mono">
                  {term.active ? `ŵ ${(term.weight * 100).toFixed(0)}%` : "0%"}
                </span>
              </div>

              <div className="dimension-score-row">
                <strong className={`dimension-score tone-text-${tone}`}>
                  {term.active ? term.score : "—"}
                </strong>
                <span className="dimension-contrib mono">
                  {term.active ? `+${term.contribution.toFixed(1)} pts` : "no data"}
                </span>
              </div>

              <div className="dimension-meter" aria-hidden="true">
                <span
                  className="dimension-meter-fill"
                  style={{
                    width: `${term.active ? term.score : 0}%`,
                    background: meta.colorVar,
                  }}
                />
              </div>

              <div className="dimension-foot">
                <span>{meta.unit(term.samples)}</span>
                <span className="dimension-detail">{meta.detail}</span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

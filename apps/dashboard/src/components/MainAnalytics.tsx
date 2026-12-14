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

function directionLabel(slope: number): { text: string; tone: "good" | "bad" | "neutral" } {
  if (slope > 0.05) return { text: `Improving (+${slope.toFixed(2)} pts/run)`, tone: "good" };
  if (slope < -0.05) return { text: `Slipping (${slope.toFixed(2)} pts/run)`, tone: "bad" };
  return { text: "Steady", tone: "neutral" };
}

function consistencyLabel(stabilityIndex: number): string {
  if (stabilityIndex >= 90) return "Very steady";
  if (stabilityIndex >= 75) return "Mostly steady";
  if (stabilityIndex >= 55) return "Mixed";
  return "Swinging";
}

const DIMENSION_META: Record<
  CompositeDimensionKey,
  { tab: AnalyticsTab; colorVar: string; unit: (n: number) => string; detail: string }
> = {
  main: {
    tab: "branches",
    colorVar: "var(--accent)",
    unit: (n) => `${n} ${n === 1 ? "run" : "runs"}`,
    detail: "Default branch scans and pushes",
  },
  commits: {
    tab: "commits",
    colorVar: "var(--teal-500)",
    unit: (n) => `${n} ${n === 1 ? "commit" : "commits"}`,
    detail: "Recent commits carry more weight",
  },
  prs: {
    tab: "prs",
    colorVar: "var(--violet-500)",
    unit: (n) => `${n} ${n === 1 ? "PR run" : "PR runs"}`,
    detail: "Pull request review checks",
  },
  branches: {
    tab: "branches",
    colorVar: "var(--ok)",
    unit: (n) => `${n} ${n === 1 ? "branch" : "branches"}`,
    detail: "Health across all tracked branches",
  },
};

export function MainAnalytics({
  analytics,
  mode,
  activeTab,
  onSelectTab,
  onOpenClinical,
}: {
  analytics: RepositoryAnalytics;
  mode: "plain" | "clinical";
  activeTab: AnalyticsTab;
  onSelectTab: (tab: AnalyticsTab, branchFilter?: string) => void;
  onOpenClinical?: () => void;
}) {
  const { composite, mainBranch } = analytics;
  const compositeTone = toneOfScore(composite.score);
  const mainTone = toneOfScore(mainBranch.score);
  const direction = directionLabel(composite.trendSlope);
  const activeTerms = composite.terms.filter((term) => term.active);

  const readableSum =
    activeTerms.length === 0
      ? "No reviews recorded yet"
      : `${activeTerms.map((term) => `${term.label} ${term.contribution.toFixed(1)}`).join(" + ")} = ${composite.score} pts`;

  /* Short, concise Main Analytics for Plain insights: overall combined score, main branch score,
     visual share bar, and quick one-click tiles into Commits / PRs / Branches. */
  if (mode === "plain") {
    return (
      <section
        className="card main-analytics main-analytics--plain"
        id="main-analytics"
        aria-labelledby="main-analytics-title"
      >
        <div className="main-analytics-head">
          <div>
            <MicroLabel>Main analytics · {mainBranch.branchName}</MicroLabel>
            <h2 id="main-analytics-title" className="main-analytics-title">
              Overall &amp; main branch summary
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

        <div className="plain-analytics-row">
          <div className="plain-analytics-primary">
            <div className="composite-score-row">
              <div className="composite-score-value">
                <span className={`composite-num tone-text-${compositeTone}`}>{composite.score}</span>
                <span className="composite-denom">/100</span>
              </div>
              <div className="composite-score-meta">
                <div className="composite-grade-line">
                  <GradeBadge score={composite.score} size="md" />
                  <span className="composite-label">Combined health score</span>
                </div>
                <p className="muted small">
                  {mainBranch.branchName} branch at{" "}
                  <strong className={`tone-text-${mainTone}`}>{mainBranch.score}/100</strong> · {composite.totalReviews}{" "}
                  {composite.totalReviews === 1 ? "review" : "reviews"} · {direction.text.toLowerCase()}
                </p>
              </div>
            </div>

            <div className="contrib-bar" role="img" aria-label={`Combined score totaling ${composite.score} of 100`}>
              {activeTerms.map((term) => (
                <span
                  key={term.key}
                  className="contrib-segment"
                  style={{
                    width: `${Math.max(0, Math.min(100, term.contribution))}%`,
                    background: DIMENSION_META[term.key].colorVar,
                  }}
                  title={`${term.label}: ${term.score}/100 (+${term.contribution.toFixed(1)} pts)`}
                />
              ))}
            </div>
          </div>

          <div className="plain-analytics-tiles" role="list" aria-label="Score by area">
            {composite.terms.map((term) => {
              const meta = DIMENSION_META[term.key];
              const tone = term.active ? toneOfScore(term.score) : "neutral";
              return (
                <button
                  key={term.key}
                  type="button"
                  role="listitem"
                  className={`plain-analytics-tile${term.active ? "" : " is-inactive"}`}
                  onClick={() =>
                    onSelectTab(meta.tab, term.key === "main" ? mainBranch.branchName : undefined)
                  }
                >
                  <span className="dimension-name">
                    <span className="contrib-dot" style={{ background: meta.colorVar }} aria-hidden="true" />
                    {term.label}
                  </span>
                  <strong className={`plain-tile-score tone-text-${tone}`}>
                    {term.active ? term.score : "—"}
                  </strong>
                  <span className="muted small">{meta.unit(term.samples)}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="plain-analytics-foot">
          <span className="muted small">
            {mainBranch.passRate}% of {mainBranch.branchName} runs scored 90 or higher
            {mainBranch.openFindings === 0
              ? " · no open findings on main."
              : ` · ${mainBranch.openFindings} open on main.`}
          </span>
          {onOpenClinical ? (
            <button type="button" className="link small" onClick={onOpenClinical}>
              See complete breakdown in Clinical →
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  /* Complete Main Analytics for Clinical insights — full multi-area breakdown, total points,
     consistency, range, and direction written in clear engineering language with zero math jargon. */
  return (
    <section className="card main-analytics" id="main-analytics" aria-labelledby="main-analytics-title">
      <div className="main-analytics-head">
        <div>
          <MicroLabel>Main analytics · {mainBranch.branchName}</MicroLabel>
          <h2 id="main-analytics-title" className="main-analytics-title">
            Complete main branch &amp; combined score breakdown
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
                <span className="composite-label">Combined total</span>
              </div>
              <p className="muted small">
                {composite.totalReviews} {composite.totalReviews === 1 ? "review" : "reviews"} across{" "}
                {activeTerms.length} active {activeTerms.length === 1 ? "area" : "areas"}
              </p>
            </div>
          </div>

          <div className="formula-panel" aria-label="Combined score breakdown">
            <div className="formula-head">
              <span className="formula-symbol">Combined score makeup</span>
              <span className="muted small">Active areas balance to 100%</span>
            </div>
            <span className="formula-equation">{readableSum}</span>

            <div className="contrib-bar" role="img" aria-label={`Combined score bar totaling ${composite.score} of 100`}>
              {activeTerms.map((term) => (
                <span
                  key={term.key}
                  className="contrib-segment"
                  style={{
                    width: `${Math.max(0, Math.min(100, term.contribution))}%`,
                    background: DIMENSION_META[term.key].colorVar,
                  }}
                  title={`${term.label}: ${Math.round(term.weight * 100)}% share · +${term.contribution.toFixed(1)} pts`}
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
                <span className="muted small">· {mainBranch.passRate}% scored 90+</span>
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
              <dt>Total points earned</dt>
              <dd className="mono">
                {composite.totalScorePoints.toLocaleString()}
                <span className="muted"> / {composite.maxScorePoints.toLocaleString()}</span>
              </dd>
              <span className="math-stat-sub">
                {composite.cumulativeEfficiency}% of possible points across all reviews
              </span>
            </div>
            <div className="math-stat">
              <dt>Average &amp; typical score</dt>
              <dd className="mono">
                Avg {composite.mean} · Typical {composite.median}
              </dd>
              <span className="math-stat-sub">
                Main range {mainBranch.min}–{mainBranch.max} ({mainBranch.fullScans} full · {mainBranch.commits} commits)
              </span>
            </div>
            <div className="math-stat">
              <dt>Score consistency</dt>
              <dd className="mono">
                {composite.stabilityIndex}/100 · {consistencyLabel(composite.stabilityIndex)}
              </dd>
              <span className="math-stat-sub">
                Typical swing ±{composite.stdDev} pts · {composite.totalFindings} total findings logged
              </span>
            </div>
            <div className="math-stat">
              <dt>Recent direction</dt>
              <dd className={`mono tone-text-${direction.tone}`}>{direction.text}</dd>
              <span className="math-stat-sub">
                {mainBranch.latestSha ? `Latest ${shortSha(mainBranch.latestSha)}` : "No commit yet"}
                {mainBranch.latestAt ? ` · ${relativeTime(mainBranch.latestAt)}` : ""}
              </span>
            </div>
          </dl>
        </div>
      </div>

      <div className="dimension-grid" role="list" aria-label="Combined score breakdown by area">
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
                  {term.active ? `${Math.round(term.weight * 100)}% share` : "0%"}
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

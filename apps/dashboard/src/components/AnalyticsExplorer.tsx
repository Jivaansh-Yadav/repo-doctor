import { useMemo, useState } from "react";
import type {
  BranchAnalyticsRow,
  CommitAnalyticsRow,
  PrAnalyticsRow,
  RepositoryAnalytics,
} from "../analytics.js";
import { fullDate, relativeTime, shortSha } from "../format.js";
import { ScoreBar } from "./charts.js";
import { CopyButton } from "./Copy.js";
import { MicroLabel } from "./ui.js";

export type AnalyticsTab = "commits" | "prs" | "branches";

type CommitFilter = "all" | "clean" | "findings";
type CommitSort = "newest" | "oldest" | "score-asc" | "score-desc" | "findings-desc" | "exposure-desc";

type PrFilter = "all" | "passed" | "needs-fixes";
type PrSort = "newest" | "pr-desc" | "score-asc" | "score-desc" | "findings-desc";

type BranchSort = "risk" | "score-asc" | "score-desc" | "active" | "recent" | "name";

const SAFE_RUN_URL = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/actions\/runs\/\d+$/;

function safeRunUrl(url?: string): string | null {
  return typeof url === "string" && SAFE_RUN_URL.test(url) ? url : null;
}

function directionText(slope: number): string {
  if (slope > 0.05) return `Improving (+${slope.toFixed(2)} pts/run)`;
  if (slope < -0.05) return `Slipping (${slope.toFixed(2)} pts/run)`;
  return "Steady";
}

function conclusionText(conclusion: string): { label: string; tone: "good" | "warn" | "bad" | "neutral" } {
  if (conclusion === "success") return { label: "passed", tone: "good" };
  if (conclusion === "failure") return { label: "failed", tone: "bad" };
  if (conclusion === "action_required") return { label: "action required", tone: "warn" };
  return { label: "neutral", tone: "neutral" };
}

export interface AnalyticsDeepLink {
  label: string;
  sha?: string;
  branch?: string;
  pullNumber?: number;
}

export function AnalyticsExplorer({
  fullName,
  analytics,
  activeTab,
  onTabChange,
  branchFilter,
  onBranchFilterChange,
  onInspectFindings,
}: {
  fullName: string;
  analytics: RepositoryAnalytics;
  activeTab: AnalyticsTab;
  onTabChange: (tab: AnalyticsTab) => void;
  branchFilter: string;
  onBranchFilterChange: (branch: string) => void;
  onInspectFindings?: (target: AnalyticsDeepLink) => void;
}) {
  // Commit tab state
  const [commitFilter, setCommitFilter] = useState<CommitFilter>("all");
  const [commitSort, setCommitSort] = useState<CommitSort>("newest");
  const [commitQuery, setCommitQuery] = useState("");
  const [showAllCommits, setShowAllCommits] = useState(false);

  // PR tab state
  const [prFilter, setPrFilter] = useState<PrFilter>("all");
  const [prSort, setPrSort] = useState<PrSort>("newest");
  const [prQuery, setPrQuery] = useState("");

  // Branchwise tab state
  const [branchSort, setBranchSort] = useState<BranchSort>("risk");
  const [branchQuery, setBranchQuery] = useState("");
  const [selectedBranchName, setSelectedBranchName] = useState<string | null>(null);

  const visibleCommits = useMemo(() => {
    const needle = commitQuery.trim().toLowerCase();
    const activeBranch = branchFilter.trim().toLowerCase();
    const filtered = analytics.commits.items.filter((row: CommitAnalyticsRow) => {
      if (commitFilter === "clean" && row.findings > 0) return false;
      if (commitFilter === "findings" && row.findings === 0) return false;
      if (activeBranch !== "" && row.branch.toLowerCase() !== activeBranch) return false;
      if (needle === "") return true;
      return (
        row.sha.toLowerCase().includes(needle) ||
        row.branch.toLowerCase().includes(needle) ||
        row.conclusion.toLowerCase().includes(needle)
      );
    });

    return [...filtered].sort((a, b) => {
      switch (commitSort) {
        case "oldest":
          return a.at.localeCompare(b.at);
        case "score-asc":
          return a.score - b.score || b.exposure - a.exposure || b.at.localeCompare(a.at);
        case "score-desc":
          return b.score - a.score || a.exposure - b.exposure || b.at.localeCompare(a.at);
        case "findings-desc":
          return b.findings - a.findings || b.exposure - a.exposure || b.at.localeCompare(a.at);
        case "exposure-desc":
          return b.exposure - a.exposure || a.score - b.score || b.at.localeCompare(a.at);
        case "newest":
        default:
          return b.at.localeCompare(a.at);
      }
    });
  }, [analytics.commits.items, commitFilter, commitSort, commitQuery, branchFilter]);

  const visiblePrs = useMemo(() => {
    const needle = prQuery.trim().toLowerCase();
    const filtered = analytics.pullRequests.items.filter((row: PrAnalyticsRow) => {
      if (prFilter === "passed" && row.score < 90) return false;
      if (prFilter === "needs-fixes" && row.score >= 90) return false;
      if (needle === "") return true;
      return (
        `#${row.pullNumber}`.includes(needle) ||
        String(row.pullNumber).includes(needle) ||
        row.sha.toLowerCase().includes(needle) ||
        row.branch.toLowerCase().includes(needle)
      );
    });

    return [...filtered].sort((a, b) => {
      switch (prSort) {
        case "pr-desc":
          return b.pullNumber - a.pullNumber || b.at.localeCompare(a.at);
        case "score-asc":
          return a.score - b.score || b.exposure - a.exposure;
        case "score-desc":
          return b.score - a.score || a.exposure - b.exposure;
        case "findings-desc":
          return b.findings - a.findings || b.exposure - a.exposure;
        case "newest":
        default:
          return b.at.localeCompare(a.at);
      }
    });
  }, [analytics.pullRequests.items, prFilter, prSort, prQuery]);

  const visibleBranches = useMemo(() => {
    const needle = branchQuery.trim().toLowerCase();
    const filtered = analytics.branches.items.filter((row: BranchAnalyticsRow) => {
      if (needle === "") return true;
      return row.branch.toLowerCase().includes(needle) || row.latestSha.toLowerCase().includes(needle);
    });

    return [...filtered].sort((a, b) => {
      switch (branchSort) {
        case "score-asc":
          return a.latestScore - b.latestScore || b.exposure - a.exposure;
        case "score-desc":
          return b.latestScore - a.latestScore || a.exposure - b.exposure;
        case "active":
          return b.reviews - a.reviews || b.lastAt.localeCompare(a.lastAt);
        case "recent":
          return b.lastAt.localeCompare(a.lastAt);
        case "name":
          return a.branch.localeCompare(b.branch);
        case "risk":
        default:
          return (
            Number(b.isDefault) - Number(a.isDefault) ||
            b.exposure - a.exposure ||
            a.latestScore - b.latestScore ||
            b.lastAt.localeCompare(a.lastAt)
          );
      }
    });
  }, [analytics.branches.items, branchSort, branchQuery]);

  const activeSelectedBranch = useMemo(() => {
    const target = selectedBranchName ?? (branchFilter !== "" ? branchFilter : null);
    if (!target) return visibleBranches[0] ?? null;
    return (
      visibleBranches.find((row) => row.branch.toLowerCase() === target.toLowerCase()) ??
      visibleBranches[0] ??
      null
    );
  }, [visibleBranches, selectedBranchName, branchFilter]);

  const displayedCommits = showAllCommits ? visibleCommits : visibleCommits.slice(0, 12);

  return (
    <section className="card analytics-explorer" id="analytics-explorer" aria-label="Detailed repository analytics">
      <div className="explorer-header">
        <div>
          <MicroLabel>Drill-down analytics</MicroLabel>
          <p className="muted small">
            Inspect sorted commit checks, pull request scores, and branch-by-branch health.
          </p>
        </div>

        <div className="explorer-tabs" role="tablist" aria-label="Analytics dimension">
          <button
            type="button"
            role="tab"
            id="tab-commits"
            aria-selected={activeTab === "commits"}
            aria-controls="panel-commits"
            className={`explorer-tab${activeTab === "commits" ? " is-active" : ""}`}
            onClick={() => onTabChange("commits")}
          >
            <span>Commit analytics</span>
            <span className="explorer-tab-count mono">{analytics.commits.count}</span>
          </button>
          <button
            type="button"
            role="tab"
            id="tab-prs"
            aria-selected={activeTab === "prs"}
            aria-controls="panel-prs"
            className={`explorer-tab${activeTab === "prs" ? " is-active" : ""}`}
            onClick={() => onTabChange("prs")}
          >
            <span>PR analytics</span>
            <span className="explorer-tab-count mono">{analytics.pullRequests.uniquePrs}</span>
          </button>
          <button
            type="button"
            role="tab"
            id="tab-branches"
            aria-selected={activeTab === "branches"}
            aria-controls="panel-branches"
            className={`explorer-tab${activeTab === "branches" ? " is-active" : ""}`}
            onClick={() => onTabChange("branches")}
          >
            <span>Branchwise analytics</span>
            <span className="explorer-tab-count mono">{analytics.branches.count}</span>
          </button>
        </div>
      </div>

      {/* COMMIT ANALYTICS PANEL */}
      {activeTab === "commits" ? (
        <div role="tabpanel" id="panel-commits" aria-labelledby="tab-commits" className="explorer-panel">
          <dl className="explorer-metrics">
            <div className="explorer-metric">
              <dt>Recent commit score</dt>
              <dd className="mono">{analytics.commits.score} / 100</dd>
              <span>Avg {analytics.commits.mean} · Typical {analytics.commits.median} · ±{analytics.commits.stdDev}</span>
            </div>
            <div className="explorer-metric">
              <dt>Clean commit rate</dt>
              <dd className="mono">{analytics.commits.cleanRate}%</dd>
              <span>{analytics.commits.cleanCount}/{analytics.commits.count} zero-finding commits</span>
            </div>
            <div className="explorer-metric">
              <dt>Total points earned</dt>
              <dd className="mono">{analytics.commits.scoreSum.toLocaleString()}</dd>
              <span>{analytics.commits.totalFindings} findings · {analytics.commits.exposureSum} risk pts</span>
            </div>
            <div className="explorer-metric">
              <dt>Recent direction</dt>
              <dd className="mono">{directionText(analytics.commits.trendSlope)}</dd>
              <span>Score range {analytics.commits.min}–{analytics.commits.max}</span>
            </div>
          </dl>

          <div className="toolbar-controls">
            <div className="toolbar-group" role="group" aria-label="Filter commits">
              {(["all", "clean", "findings"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`seg-btn${commitFilter === option ? " is-active" : ""}`}
                  aria-pressed={commitFilter === option}
                  onClick={() => setCommitFilter(option)}
                >
                  {option === "all" ? "Every commit" : option === "clean" ? "Clean" : "With findings"}
                </button>
              ))}
              {branchFilter !== "" ? (
                <button
                  type="button"
                  className="seg-btn is-active"
                  onClick={() => onBranchFilterChange("")}
                  title="Clear branch filter"
                >
                  Branch: {branchFilter} ×
                </button>
              ) : null}
            </div>

            <div className="toolbar-end">
              <label className="toolbar-search">
                <span className="sr-only">Filter commits</span>
                <input
                  type="search"
                  value={commitQuery}
                  onChange={(event) => setCommitQuery(event.target.value)}
                  placeholder="SHA or branch…"
                />
              </label>
              <label className="toolbar-select">
                <span className="sr-only">Sort commits</span>
                <select
                  value={commitSort}
                  onChange={(event) => setCommitSort(event.target.value as CommitSort)}
                  aria-label="Sort commits"
                >
                  <option value="newest">Sort: Newest first</option>
                  <option value="oldest">Sort: Oldest first</option>
                  <option value="score-asc">Sort: Score (lowest first)</option>
                  <option value="score-desc">Sort: Score (highest first)</option>
                  <option value="findings-desc">Sort: Most findings</option>
                  <option value="exposure-desc">Sort: Highest exposure</option>
                </select>
              </label>
            </div>
          </div>

          {visibleCommits.length === 0 ? (
            <p className="muted explorer-empty">
              {analytics.commits.count === 0
                ? "No commit passes have been recorded yet. Push a commit to populate commit analytics."
                : "No commit passes match the current filter."}
            </p>
          ) : (
            <>
              <div className="table-scroll">
                <table className="table analytics-table">
                  <thead>
                    <tr>
                      <th scope="col">Commit</th>
                      <th scope="col">Branch</th>
                      <th scope="col">Score</th>
                      <th scope="col">Findings</th>
                      <th scope="col">Exposure</th>
                      <th scope="col">Outcome</th>
                      <th scope="col">Scanned</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedCommits.map((row) => {
                      const status = conclusionText(row.conclusion);
                      const logUrl = safeRunUrl(row.runUrl);
                      return (
                        <tr key={`${row.sha}-${row.at}`}>
                          <td className="nowrap">
                            <span className="with-copy">
                              <a
                                className="mono sha"
                                href={`https://github.com/${fullName}/commit/${row.sha}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {shortSha(row.sha)}
                              </a>
                              <CopyButton value={row.sha} iconOnly title="Full commit SHA" />
                            </span>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="branch-inline mono"
                              onClick={() => onBranchFilterChange(row.branch)}
                              title={`Filter commits by ${row.branch}`}
                            >
                              {row.branch}
                            </button>
                          </td>
                          <td className="commit-score">
                            <ScoreBar score={row.score} />
                            <span className="score-number">{row.score}</span>
                          </td>
                          <td>
                            {row.findings === 0 ? (
                              <span className="muted">clean</span>
                            ) : onInspectFindings ? (
                              <button
                                type="button"
                                className="link-inline tone-text-warn"
                                onClick={() =>
                                  onInspectFindings({
                                    label: `commit ${shortSha(row.sha)}`,
                                    sha: row.sha,
                                    branch: row.branch,
                                  })
                                }
                                title={`Filter Findings ledger to commit ${shortSha(row.sha)}`}
                              >
                                {row.findings} →
                              </button>
                            ) : (
                              <span className="tone-text-warn">{row.findings}</span>
                            )}
                          </td>
                          <td className="mono">{row.exposure}</td>
                          <td>
                            <span className={`tone-text-${status.tone}`}>{status.label}</span>
                          </td>
                          <td className="nowrap" title={fullDate(row.at)}>
                            <span>{relativeTime(row.at)}</span>
                            {logUrl ? (
                              <>
                                {" · "}
                                <a href={logUrl} target="_blank" rel="noreferrer" className="link small">
                                  log ↗
                                </a>
                              </>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {visibleCommits.length > 12 ? (
                <div className="explorer-more">
                  <span className="muted small">
                    Showing {displayedCommits.length} of {visibleCommits.length} commits
                  </span>
                  <button
                    type="button"
                    className="link small"
                    onClick={() => setShowAllCommits((current) => !current)}
                  >
                    {showAllCommits ? "Show fewer" : `Show all ${visibleCommits.length}`}
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {/* PR ANALYTICS PANEL */}
      {activeTab === "prs" ? (
        <div role="tabpanel" id="panel-prs" aria-labelledby="tab-prs" className="explorer-panel">
          <dl className="explorer-metrics">
            <div className="explorer-metric">
              <dt>Recent PR score</dt>
              <dd className="mono">{analytics.pullRequests.count > 0 ? `${analytics.pullRequests.score} / 100` : "—"}</dd>
              <span>
                {analytics.pullRequests.count > 0
                  ? `Avg ${analytics.pullRequests.mean} · Typical ${analytics.pullRequests.median} · ±${analytics.pullRequests.stdDev}`
                  : "Awaiting pull request checks"}
              </span>
            </div>
            <div className="explorer-metric">
              <dt>PR pass rate (90+)</dt>
              <dd className="mono">{analytics.pullRequests.passRate}%</dd>
              <span>
                {analytics.pullRequests.passedCount}/{analytics.pullRequests.uniquePrs} unique PRs
              </span>
            </div>
            <div className="explorer-metric">
              <dt>Total points earned</dt>
              <dd className="mono">{analytics.pullRequests.scoreSum.toLocaleString()}</dd>
              <span>
                {analytics.pullRequests.totalFindings} findings · {analytics.pullRequests.exposureSum} risk pts
              </span>
            </div>
            <div className="explorer-metric">
              <dt>Recent direction</dt>
              <dd className="mono">{directionText(analytics.pullRequests.trendSlope)}</dd>
              <span>{analytics.pullRequests.count} total PR reviews</span>
            </div>
          </dl>

          <div className="toolbar-controls">
            <div className="toolbar-group" role="group" aria-label="Filter pull requests">
              {(["all", "passed", "needs-fixes"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`seg-btn${prFilter === option ? " is-active" : ""}`}
                  aria-pressed={prFilter === option}
                  onClick={() => setPrFilter(option)}
                >
                  {option === "all" ? "Every PR" : option === "passed" ? "Passed (≥90)" : "Needs fixes (<90)"}
                </button>
              ))}
            </div>

            <div className="toolbar-end">
              <label className="toolbar-search">
                <span className="sr-only">Filter pull requests</span>
                <input
                  type="search"
                  value={prQuery}
                  onChange={(event) => setPrQuery(event.target.value)}
                  placeholder="PR # or SHA…"
                />
              </label>
              <label className="toolbar-select">
                <span className="sr-only">Sort pull requests</span>
                <select
                  value={prSort}
                  onChange={(event) => setPrSort(event.target.value as PrSort)}
                  aria-label="Sort pull requests"
                >
                  <option value="newest">Sort: Newest first</option>
                  <option value="pr-desc">Sort: PR # (highest first)</option>
                  <option value="score-asc">Sort: Score (lowest first)</option>
                  <option value="score-desc">Sort: Score (highest first)</option>
                  <option value="findings-desc">Sort: Most findings</option>
                </select>
              </label>
            </div>
          </div>

          {visiblePrs.length === 0 ? (
            <div className="explorer-empty">
              <p className="state-title">No pull request analytics yet</p>
              <p className="muted small">
                Pull request scores count toward 15% of the overall health score once PR checks run here.
                Until then, the remaining active areas share the full 100%.
              </p>
            </div>
          ) : (
            <div className="table-scroll">
              <table className="table analytics-table">
                <thead>
                  <tr>
                    <th scope="col">Pull request</th>
                    <th scope="col">Commit</th>
                    <th scope="col">Score</th>
                    <th scope="col">Findings</th>
                    <th scope="col">Exposure</th>
                    <th scope="col">Outcome</th>
                    <th scope="col">Reviewed</th>
                  </tr>
                </thead>
                <tbody>
                  {visiblePrs.map((row) => {
                    const status = conclusionText(row.conclusion);
                    const logUrl = safeRunUrl(row.runUrl);
                    return (
                      <tr key={`${row.pullNumber}-${row.sha}-${row.at}`}>
                        <td className="nowrap">
                          {row.pullNumber > 0 ? (
                            <a
                              className="mono link"
                              href={`https://github.com/${fullName}/pull/${row.pullNumber}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              #{row.pullNumber}
                            </a>
                          ) : (
                            <span className="mono muted">PR</span>
                          )}
                        </td>
                        <td className="nowrap">
                          <span className="with-copy">
                            <a
                              className="mono sha"
                              href={`https://github.com/${fullName}/commit/${row.sha}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {shortSha(row.sha)}
                            </a>
                            <CopyButton value={row.sha} iconOnly title="Full commit SHA" />
                          </span>
                        </td>
                        <td className="commit-score">
                          <ScoreBar score={row.score} />
                          <span className="score-number">{row.score}</span>
                        </td>
                        <td>
                          {row.findings === 0 ? (
                            <span className="muted">clean</span>
                          ) : onInspectFindings ? (
                            <button
                              type="button"
                              className="link-inline tone-text-warn"
                              onClick={() =>
                                onInspectFindings({
                                  label: row.pullNumber > 0 ? `PR #${row.pullNumber}` : `PR ${shortSha(row.sha)}`,
                                  sha: row.sha,
                                  pullNumber: row.pullNumber > 0 ? row.pullNumber : undefined,
                                })
                              }
                              title="Inspect findings for this pull request"
                            >
                              {row.findings} →
                            </button>
                          ) : (
                            <span className="tone-text-warn">{row.findings}</span>
                          )}
                        </td>
                        <td className="mono">{row.exposure}</td>
                        <td>
                          <span className={`tone-text-${status.tone}`}>{status.label}</span>
                        </td>
                        <td className="nowrap" title={fullDate(row.at)}>
                          <span>{relativeTime(row.at)}</span>
                          {logUrl ? (
                            <>
                              {" · "}
                              <a href={logUrl} target="_blank" rel="noreferrer" className="link small">
                                log ↗
                              </a>
                            </>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {/* BRANCHWISE ANALYTICS PANEL */}
      {activeTab === "branches" ? (
        <div role="tabpanel" id="panel-branches" aria-labelledby="tab-branches" className="explorer-panel">
          <dl className="explorer-metrics">
            <div className="explorer-metric">
              <dt>Branchwise score</dt>
              <dd className="mono">{analytics.branches.score} / 100</dd>
              <span>Default branch counts double · Avg {analytics.branches.mean}</span>
            </div>
            <div className="explorer-metric">
              <dt>Branches tracked</dt>
              <dd className="mono">{analytics.branches.count}</dd>
              <span>default: {analytics.mainBranch.branchName}</span>
            </div>
            <div className="explorer-metric">
              <dt>Cleanest branch</dt>
              <dd className="mono">{analytics.branches.cleanestBranch ?? "—"}</dd>
              <span>highest latest score &amp; lowest exposure</span>
            </div>
            <div className="explorer-metric">
              <dt>Highest risk branch</dt>
              <dd className="mono">{analytics.branches.riskiestBranch ?? "—"}</dd>
              <span>ranked by open exposure then score</span>
            </div>
          </dl>

          <div className="toolbar-controls">
            <div className="toolbar-group">
              <span className="muted small">Click any branch row to inspect its summary</span>
            </div>

            <div className="toolbar-end">
              <label className="toolbar-search">
                <span className="sr-only">Filter branches</span>
                <input
                  type="search"
                  value={branchQuery}
                  onChange={(event) => setBranchQuery(event.target.value)}
                  placeholder="Filter branch name…"
                />
              </label>
              <label className="toolbar-select">
                <span className="sr-only">Sort branches</span>
                <select
                  value={branchSort}
                  onChange={(event) => setBranchSort(event.target.value as BranchSort)}
                  aria-label="Sort branches"
                >
                  <option value="risk">Sort: Default &amp; highest risk</option>
                  <option value="score-asc">Sort: Score (lowest first)</option>
                  <option value="score-desc">Sort: Score (highest first)</option>
                  <option value="active">Sort: Most reviews</option>
                  <option value="recent">Sort: Most recently scanned</option>
                  <option value="name">Sort: Branch name A–Z</option>
                </select>
              </label>
            </div>
          </div>

          {visibleBranches.length === 0 ? (
            <p className="muted explorer-empty">No branches match that filter.</p>
          ) : (
            <>
              <div className="table-scroll">
                <table className="table analytics-table">
                  <thead>
                    <tr>
                      <th scope="col">Branch</th>
                      <th scope="col">Latest score</th>
                      <th scope="col">Recent · Avg · Spread</th>
                      <th scope="col">Pass mix</th>
                      <th scope="col">Open / Exposure</th>
                      <th scope="col">Last scan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleBranches.map((row) => {
                      const isSelected = activeSelectedBranch?.branch === row.branch;
                      return (
                        <tr
                          key={row.branch}
                          className={`branch-row${isSelected ? " is-selected" : ""}`}
                          onClick={() => setSelectedBranchName(row.branch)}
                        >
                          <td className="nowrap">
                            <span className="mono branch-name" title={row.branch}>
                              {row.branch}
                            </span>
                            {row.isDefault ? <span className="branch-default-tag">default</span> : null}
                          </td>
                          <td className="commit-score">
                            <ScoreBar score={row.latestScore} />
                            <span className="score-number">{row.latestScore}</span>
                          </td>
                          <td className="mono small nowrap">
                            {row.weightedScore} · avg {row.meanScore} · ±{row.stdDev}
                          </td>
                          <td className="small nowrap muted">
                            {row.fullScans} full · {row.commits} commit · {row.prs} PR
                          </td>
                          <td className="nowrap">
                            {row.openFindings === 0 ? (
                              <span className="muted">clean</span>
                            ) : (
                              <span className="tone-text-warn">{row.openFindings} open</span>
                            )}
                            <span className="muted small"> · {row.exposure} exp</span>
                          </td>
                          <td className="nowrap" title={fullDate(row.lastAt)}>
                            <span className="mono">{shortSha(row.latestSha)}</span> · {relativeTime(row.lastAt)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {activeSelectedBranch ? (
                <div className="branch-spotlight">
                  <div className="branch-spotlight-main">
                    <span className="mono branch-spotlight-title">{activeSelectedBranch.branch}</span>
                    <span className="muted small">
                      {activeSelectedBranch.scoreSum.toLocaleString()} total points across {activeSelectedBranch.reviews}{" "}
                      {activeSelectedBranch.reviews === 1 ? "review" : "reviews"} · range {activeSelectedBranch.minScore}–
                      {activeSelectedBranch.maxScore} · {activeSelectedBranch.passRate}% scored 90+ ·{" "}
                      {activeSelectedBranch.cleanCount} clean
                    </span>
                  </div>
                  <div className="branch-spotlight-actions">
                    {onInspectFindings && activeSelectedBranch.openFindings > 0 ? (
                      <button
                        type="button"
                        className="button button--ghost button--small"
                        onClick={() =>
                          onInspectFindings({
                            label: `branch ${activeSelectedBranch.branch}`,
                            branch: activeSelectedBranch.branch,
                            sha: activeSelectedBranch.latestSha,
                          })
                        }
                      >
                        Inspect {activeSelectedBranch.openFindings} findings →
                      </button>
                    ) : null}
                    {activeSelectedBranch.commits > 0 ? (
                      <button
                        type="button"
                        className="button button--ghost button--small"
                        onClick={() => {
                          onBranchFilterChange(activeSelectedBranch.branch);
                          onTabChange("commits");
                        }}
                      >
                        View {activeSelectedBranch.commits} commits →
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

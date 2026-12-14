import { useEffect, useMemo, useState } from "react";
import type { RepositoryListItem, RepositoryReport } from "../api.js";
import { assessmentOf, buildPortfolio, buildReport, exposureNote, portfolioActions, type Report } from "../model.js";
import { relativeTime, shortSha } from "../format.js";
import { Card, EmptyState, MicroLabel, Pill } from "../components/ui.js";
import { CopyMenu } from "../components/Copy.js";
import { portfolioMarkdown } from "../markdown.js";
import { downloadTextFile, portfolioCsv, portfolioJson } from "../export.js";
import { InlineMarkdown } from "../components/RichText.js";
import { DistributionBars, GradeBadge, ScoreBar, SeverityBar } from "../components/charts.js";
import { EngineStrip } from "../components/Engine.js";

type RegisterBand = "all" | "healthy" | "watch" | "at-risk";
type RegisterSort = "risk" | "score-asc" | "score-desc" | "findings-desc" | "recent" | "name";

export function PortfolioView({
  repos,
  loadReport,
  onOpen,
  onAdd,
  onConnect,
  onScan,
  onRefresh,
  autoRefresh = false,
  onToggleAutoRefresh,
  refreshing = false,
}: {
  repos: RepositoryListItem[];
  loadReport: (fullName: string) => Promise<RepositoryReport>;
  onOpen: (fullName: string) => void;
  onAdd: () => void;
  onConnect: () => void;
  /** Ask the server to dispatch a scan to GitHub Actions; undefined when signed out. */
  onScan?: (fullName: string) => Promise<{ state: string; message: string | null }>;
  onRefresh?: () => void;
  autoRefresh?: boolean;
  onToggleAutoRefresh?: () => void;
  refreshing?: boolean;
}) {
  const portfolio = useMemo(() => buildPortfolio(repos), [repos]);
  const [scanning, setScanning] = useState<string[]>([]);
  /** Why a scan of one repository produced nothing, so the row can say it instead of going quiet. */
  const [scanErrors, setScanErrors] = useState<Record<string, string | null>>({});
  const [reports, setReports] = useState<Map<string, Report>>(new Map());
  const [registerQuery, setRegisterQuery] = useState("");
  const [registerBand, setRegisterBand] = useState<RegisterBand>("all");
  const [registerSort, setRegisterSort] = useState<RegisterSort>("risk");

  const sortedWatchlist = useMemo(() => {
    const needle = registerQuery.trim().toLowerCase();
    const filtered = portfolio.watchlist.filter((item) => {
      if (needle !== "" && !item.fullName.toLowerCase().includes(needle)) return false;
      const latest = assessmentOf(item);
      if (registerBand === "healthy") return latest !== null && latest.score >= 90;
      if (registerBand === "watch") return latest !== null && latest.score >= 75 && latest.score < 90;
      if (registerBand === "at-risk") return latest !== null && latest.score < 75;
      return true;
    });

    if (registerSort === "risk") return filtered;

    return [...filtered].sort((a, b) => {
      const al = assessmentOf(a);
      const bl = assessmentOf(b);
      switch (registerSort) {
        case "score-asc":
          return (al?.score ?? 101) - (bl?.score ?? 101) || a.fullName.localeCompare(b.fullName);
        case "score-desc":
          return (bl?.score ?? -1) - (al?.score ?? -1) || a.fullName.localeCompare(b.fullName);
        case "findings-desc":
          return (bl?.findings ?? -1) - (al?.findings ?? -1) || (al?.score ?? 101) - (bl?.score ?? 101);
        case "recent":
          return (bl?.createdAt ?? "").localeCompare(al?.createdAt ?? "") || a.fullName.localeCompare(b.fullName);
        case "name":
        default:
          return a.fullName.localeCompare(b.fullName);
      }
    });
  }, [portfolio.watchlist, registerQuery, registerBand, registerSort]);

  const targets = useMemo(
    () =>
      portfolio.watchlist
        .filter((item) => assessmentOf(item) !== null)
        .slice(0, 4)
        .map((item) => item.fullName),
    [portfolio.watchlist],
  );
  const targetKey = targets.join(",");

  useEffect(() => {
    let cancelled = false;
    for (const fullName of targetKey === "" ? [] : targetKey.split(",")) {
      if (reports.has(fullName)) continue;
      void loadReport(fullName)
        .then((raw) => {
          if (cancelled) return;
          setReports((current) => {
            if (current.has(fullName)) return current;
            const next = new Map(current);
            next.set(fullName, buildReport(raw));
            return next;
          });
        })
        .catch(() => {
          // The register already shows the repository; a missing report is not a page-level error.
        });
    }
    return () => {
      cancelled = true;
    };
    // `reports` is deliberately out of the dependency list: it is the cache being filled.
  }, [targetKey, loadReport]);

  const actions = useMemo(() => portfolioActions([...reports.values()]), [reports]);

  if (repos.length === 0) {
    return (
      <EmptyState
        title="No repositories yet"
        hint="Connect GitHub and install the App, and every repository it can read lands here with its score."
        action={
          <span className="state-actions">
            <button type="button" className="button" onClick={onConnect}>
              Connect GitHub
            </button>
            <button type="button" className="button button--ghost" onClick={onAdd}>
              Add by name
            </button>
          </span>
        }
      />
    );
  }

  return (
    <div className="portfolio">
      <header className="page-head">
        <div>
          <MicroLabel>Estate overview</MicroLabel>
          <h1 className="page-title">Portfolio</h1>
          <p className="lede">{portfolio.headline}</p>
        </div>
        <div className="page-actions">
          <span className="muted small">
            {portfolio.staleAfter === null
              ? "No scans yet"
              : portfolio.staleAfter === 0
                ? "All scans from today"
                : `Oldest scan ${portfolio.staleAfter} days ago`}
          </span>
          {onRefresh ? (
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={onRefresh}
              disabled={refreshing}
              title="Reload repositories from Neon"
            >
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
          ) : null}
          {onToggleAutoRefresh ? (
            <button
              type="button"
              className={`button button--ghost button--small${autoRefresh ? " is-toggled" : ""}`}
              aria-pressed={autoRefresh}
              onClick={onToggleAutoRefresh}
              title="Automatically refresh every 60 seconds"
            >
              Auto {autoRefresh ? "on" : "off"}
            </button>
          ) : null}
          <CopyMenu
            label="Export"
            items={[
              {
                id: "markdown",
                label: "Copy portfolio as Markdown",
                hint: "MD",
                value: () => portfolioMarkdown(portfolio),
              },
              {
                id: "csv",
                label: "Download portfolio as CSV",
                hint: ".csv",
                action: () =>
                  downloadTextFile("repo-doctor-portfolio.csv", portfolioCsv(portfolio), "text/csv;charset=utf-8"),
              },
              {
                id: "json",
                label: "Download portfolio as JSON",
                hint: ".json",
                action: () =>
                  downloadTextFile(
                    "repo-doctor-portfolio.json",
                    portfolioJson(portfolio),
                    "application/json;charset=utf-8",
                  ),
              },
              {
                id: "link",
                label: "Copy link to this page",
                hint: "URL",
                value: () => `${window.location.origin}/portfolio`,
              },
            ]}
          />
          <button type="button" className="button" onClick={onAdd}>
            Add repository
          </button>
        </div>
      </header>

      <EngineStrip tail="A repository scores the same on every scan of the same commit." />

      <div className="kpis stagger">
        <div className="kpi corner" data-glow="" data-tone="brand">
          <span className="glow" aria-hidden="true" />
          <MicroLabel>Repositories</MicroLabel>
          <strong>{portfolio.total}</strong>
          <span className="kpi-foot">
            {portfolio.scanned} scanned
            {portfolio.unscanned > 0 ? ` · ${portfolio.unscanned} waiting` : ""}
          </span>
        </div>
        <div
          className="kpi corner"
          data-glow=""
          data-tone={portfolio.averageScore >= 90 ? "good" : portfolio.averageScore >= 75 ? "warn" : "bad"}
        >
          <span className="glow" aria-hidden="true" />
          <MicroLabel>Average score</MicroLabel>
          <div className="kpi-grade-row">
            <strong className={`tone-text-${portfolio.averageScore >= 90 ? "good" : portfolio.averageScore >= 75 ? "warn" : "bad"}`}>
              {portfolio.averageScore}
            </strong>
            <GradeBadge score={portfolio.averageScore} size="md" />
          </div>
          <span className="kpi-foot">median {portfolio.medianScore}</span>
        </div>
        <div className="kpi corner" data-glow="" data-tone={portfolio.counts.critical > 0 ? "bad" : "good"}>
          <span className="glow" aria-hidden="true" />
          <MicroLabel>Open critical</MicroLabel>
          <strong className={portfolio.counts.critical > 0 ? "tone-text-bad" : undefined}>{portfolio.counts.critical}</strong>
          <span className="kpi-foot">across {portfolio.atRisk} {portfolio.atRisk === 1 ? "repository" : "repositories"}</span>
        </div>
        <div className="kpi corner" data-glow="" data-tone={portfolio.counts.high > 0 ? "warn" : "good"}>
          <span className="glow" aria-hidden="true" />
          <MicroLabel>Open high</MicroLabel>
          <strong className={portfolio.counts.high > 0 ? "tone-text-warn" : undefined}>{portfolio.counts.high}</strong>
          <span className="kpi-foot">{portfolio.counts.medium} medium behind them</span>
        </div>
      </div>

      <div className="portfolio-grid">
        <div className="col-register stack">
          <Card
            title="Risk register"
            subtitle="Filter and sort every repository by risk, score, open findings, or scan recency."
            action={
              <span className="muted small">
                {sortedWatchlist.length} of {portfolio.total} shown
              </span>
            }
            padded={false}
            scroll
          >
            <div className="toolbar-controls toolbar-controls--inset">
              <div className="toolbar-group" role="group" aria-label="Filter by health band">
                {(
                  [
                    ["all", "All"],
                    ["at-risk", "At risk"],
                    ["watch", "Watch"],
                    ["healthy", "Healthy"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`seg-btn${registerBand === key ? " is-active" : ""}`}
                    aria-pressed={registerBand === key}
                    onClick={() => setRegisterBand(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="toolbar-end">
                <label className="toolbar-search">
                  <span className="sr-only">Filter risk register</span>
                  <input
                    type="search"
                    value={registerQuery}
                    onChange={(event) => setRegisterQuery(event.target.value)}
                    placeholder="Filter repositories…"
                  />
                </label>
                <label className="toolbar-select">
                  <span className="sr-only">Sort risk register</span>
                  <select
                    value={registerSort}
                    onChange={(event) => setRegisterSort(event.target.value as RegisterSort)}
                    aria-label="Sort repositories"
                  >
                    <option value="risk">Sort: Risk (highest first)</option>
                    <option value="score-asc">Sort: Score (lowest first)</option>
                    <option value="score-desc">Sort: Score (highest first)</option>
                    <option value="findings-desc">Sort: Most findings</option>
                    <option value="recent">Sort: Recently scanned</option>
                    <option value="name">Sort: Name A–Z</option>
                  </select>
                </label>
              </div>
            </div>
            <div className="table-scroll">
              <table className="table register">
                <thead>
                  <tr>
                    <th scope="col">Repository</th>
                    <th scope="col">Score</th>
                    <th scope="col">Critical</th>
                    <th scope="col">High</th>
                    <th scope="col">Last scan</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedWatchlist.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="muted small table-empty-cell">
                        No repositories match this filter.
                      </td>
                    </tr>
                  ) : null}
                  {sortedWatchlist.map((item) => {
                    const latest = assessmentOf(item);
                    return (
                      <tr
                        key={item.fullName}
                        className={latest === null ? "is-unscanned register-row" : "register-row"}
                        onClick={() => onOpen(item.fullName)}
                      >
                        <td>
                          <button
                            type="button"
                            className="repo-link"
                            onClick={(event) => {
                              event.stopPropagation();
                              onOpen(item.fullName);
                            }}
                          >
                            <span className="repo-owner">{item.owner}/</span>
                            {item.name}
                          </button>
                          {item.isPrivate ? <span className="lock" title="Private repository">private</span> : null}
                        </td>
                        <td>
                          {latest ? (
                            <div className="score-cell">
                              <GradeBadge score={latest.score} />
                              <ScoreBar score={latest.score} />
                              <span className="score-number">{latest.score}</span>
                            </div>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          {latest && latest.counts.critical > 0 ? (
                            <Pill tone="bad">{latest.counts.critical}</Pill>
                          ) : (
                            <span className="muted">0</span>
                          )}
                        </td>
                        <td>
                          {latest && latest.counts.high > 0 ? (
                            <span className="tone-text-warn">{latest.counts.high}</span>
                          ) : (
                            <span className="muted">0</span>
                          )}
                        </td>
                        <td className="nowrap">
                          {latest ? (
                            <span title={`${shortSha(latest.commitSha)} · ${new Date(latest.createdAt).toISOString()}`}>
                              {relativeTime(latest.createdAt)}
                            </span>
                          ) : onScan === undefined ? (
                            <span className="muted">not scanned</span>
                          ) : scanErrors[item.fullName] !== undefined ? (
                            <span className="muted small" title={scanErrors[item.fullName] ?? undefined}>
                              scan failed
                            </span>
                          ) : scanning.includes(item.fullName) ? (
                            <span className="muted">scanning…</span>
                          ) : (
                            <button
                              type="button"
                              className="link small"
                              onClick={(event) => {
                                event.stopPropagation();
                                setScanning((current) => [...current, item.fullName]);
                                void onScan(item.fullName)
                                  .then((outcome) =>
                                    setScanErrors((current) => ({
                                      ...current,
                                      [item.fullName]: outcome.state === "failed" ? outcome.message : null,
                                    })),
                                  )
                                  .catch((error: unknown) =>
                                    setScanErrors((current) => ({
                                      ...current,
                                      [item.fullName]:
                                        error instanceof Error ? error.message : "the scan did not start",
                                    })),
                                  )
                                  .finally(() =>
                                    setScanning((current) => current.filter((name) => name !== item.fullName)),
                                  );
                              }}
                            >
                              scan now
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="Exposure" subtitle="All open findings, by severity">
            <SeverityBar counts={portfolio.counts} />
            <p className="muted small card-note">{exposureNote(portfolio)}</p>
          </Card>
        </div>

        <div className="col-side stack">
          <Card title="Assessment mix" subtitle="Repositories per health band">
            <DistributionBars bands={portfolio.distribution} />
          </Card>

          <Card title="Latest activity" scroll>
            <ul className="activity">
              {portfolio.recent.map((item) => (
                <li key={item.fullName}>
                  <button
                    type="button"
                    className="link"
                    onClick={() => onOpen(item.fullName)}
                    title={item.fullName}
                  >
                    {item.fullName}
                  </button>
                  <span className="muted small activity-meta">
                    {item.score} ·{" "}
                    {item.findings === 0 ? "clean" : `${item.findings} ${item.findings === 1 ? "finding" : "findings"}`} ·{" "}
                    {relativeTime(item.at)}
                  </span>
                </li>
              ))}
              {portfolio.recent.length === 0 ? <li className="muted small">Nothing scanned yet.</li> : null}
            </ul>
          </Card>
        </div>
      </div>

      <Card
        title="What to fix first"
        subtitle="The same rule across several repositories is one piece of work, not five."
        action={<span className="muted small">from the four riskiest reports</span>}
      >
        {actions.length === 0 ? (
          <p className="muted">
            {reports.size === 0 ? "Reading the riskiest reports…" : "Nothing critical or high is open in the riskiest repositories."}
          </p>
        ) : (
          <ol className="actions-list">
            {actions.map((action, index) => (
              <li key={action.rule} className="action">
                <span className="action-index" aria-hidden="true">
                  {index + 1}
                </span>
                <div>
                  <div className="rx-head">
                    <code className="rule-id">{action.rule}</code>
                    <h3 className="rx-title">{action.ruleTitle}</h3>
                    <Pill tone={action.severity === "critical" ? "bad" : "warn"}>{action.count} open</Pill>
                  </div>
                  <p className="action-fix">
                    <InlineMarkdown text={action.fix} />
                  </p>
                  <div className="rx-meta">
                    {action.repositories.slice(0, 4).map((repo) => (
                      <button key={repo} type="button" className="tag" onClick={() => onOpen(repo)}>
                        {repo}
                      </button>
                    ))}
                    {action.repositories.length > 4 ? (
                      <span className="muted small">+{action.repositories.length - 4} more</span>
                    ) : null}
                    <a href={action.docsUrl} target="_blank" rel="noreferrer" className="action-docs">
                      Rule docs <span aria-hidden="true">↗</span>
                    </a>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}

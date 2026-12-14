import { useEffect, useMemo, useState } from "react";
import { fetchScanStatus, type RepoScanStatus, type RepositoryReport } from "../api.js";
import { buildReport } from "../model.js";
import { PASS_LABEL, VERDICT_LABEL } from "../model.js";
import { agentBrief, findingsMarkdown, reportMarkdown } from "../markdown.js";
import { downloadTextFile, reportCsv, reportJson, safeFileSlug } from "../export.js";
import { fullDate, relativeTime, shortSha, signed } from "../format.js";
import { scrollToSection } from "../section.js";
import { routePath } from "../route.js";
import { useQueryValue } from "../url-state.js";
import { Card, MicroLabel, Pill, SeverityDot } from "../components/ui.js";
import { HeatGrid, ScoreBar, ScoreRing, ScoreTrend, SeverityBar, SeverityRows, WeeklyBars } from "../components/charts.js";
import { CiPanel } from "../components/CiPanel.js";
import { PanelGrid } from "../components/PanelGrid.js";
import { PrescriptionList } from "../components/Prescription.js";
import { Ledger, type LedgerScope } from "../components/Ledger.js";
import { CopyButton, CopyMenu } from "../components/Copy.js";
import { PlainReport } from "../components/PlainReport.js";
import { ChartIndex, ChartMark, ChartTitle } from "../components/Chart.js";
import { EngineStrip } from "../components/Engine.js";
import { MainAnalytics } from "../components/MainAnalytics.js";
import { AnalyticsExplorer, type AnalyticsDeepLink, type AnalyticsTab } from "../components/AnalyticsExplorer.js";
import { normalizeBranchName } from "../analytics.js";

/**
 * Two readings of one scan. `plain` is the default because the person who needs this page most is the
 * one who did not write the code — they asked an agent to build it; `clinical` is every rule, line,
 * panel and commit, for whoever is going to fix it by hand. The choice is remembered, because the
 * person who picks one is not the person who picks the other.
 */
type View = "plain" | "clinical";

const VIEW_KEY = "repo-doctor-report-view";

function storedView(): View {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "clinical" ? "clinical" : "plain";
  } catch {
    return "plain";
  }
}

/**
 * Where this report lives, so the copied text carries a link back to it. A route is a real path, so
 * the origin plus the path is the whole address and a pasted copy still opens the report.
 */
function shareUrl(fullName: string): string {
  return `${window.location.origin}${routePath({ name: "report", fullName, section: null })}`;
}

const SAFE_RUN_URL = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/actions\/runs\/\d+$/;

function safeRunUrl(url?: string): string | null {
  return typeof url === "string" && SAFE_RUN_URL.test(url) ? url : null;
}

export function ReportView({
  raw,
  demo,
  section = null,
  onBack,
  onRefresh,
  caveat = null,
}: {
  raw: RepositoryReport;
  demo: boolean;
  /** The section the URL asked for, read once the report has rendered and its cards exist. */
  section?: string | null;
  onBack: () => void;
  /** Reload the latest report data from the server. */
  onRefresh?: () => void;
  /** What the last scan could not finish, if anything. Shown above the score so it is not read blind. */
  caveat?: string | null;
}) {
  const report = useMemo(() => buildReport(raw), [raw]);
  const repoUrl = `https://github.com/${report.fullName}`;
  /* The reading is page state, so it lives in the URL: `/r/acme/api?reading=clinical` is what one
     reader sends another, and the last-used reading is only the default for a link that says
     nothing. Read once — the stored preference is a starting point, not a live source. */
  const [view, setView] = useQueryValue("reading", useMemo(storedView, []));
  const [analyticsTab, setAnalyticsTab] = useState<AnalyticsTab>("commits");
  const [branchFilter, setBranchFilter] = useState("");
  const [ledgerScope, setLedgerScope] = useState<LedgerScope | null>(null);
  const [liveScan, setLiveScan] = useState<RepoScanStatus | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    setLedgerScope(null);
  }, [report.fullName]);

  useEffect(() => {
    if (demo || report.repository.isPrivate) {
      setLiveScan(null);
      return;
    }
    let alive = true;
    let timer: number | undefined;

    const poll = async () => {
      const status = await fetchScanStatus(report.repository.owner, report.repository.name);
      if (!alive) return;
      setLiveScan(status);
      if (status && (status.status === "queued" || status.status === "running")) {
        timer = window.setTimeout(() => void poll(), 5000);
      }
    };

    void poll();
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [demo, report.repository.owner, report.repository.name, report.repository.isPrivate]);

  function openAnalyticsTab(tab: AnalyticsTab, nextBranch?: string) {
    setAnalyticsTab(tab);
    if (nextBranch !== undefined) {
      setBranchFilter(nextBranch);
    } else if (tab !== "commits") {
      setBranchFilter("");
    }
    requestAnimationFrame(() => scrollToSection("analytics-explorer"));
  }

  function inspectFindings(target: AnalyticsDeepLink) {
    const matchedIds = new Set<string>();
    const targetSha = target.sha?.toLowerCase();
    const targetBranch = target.branch?.toLowerCase();
    for (const review of raw.reviews) {
      const reviewSha = (review.commitSha || review.headSha).toLowerCase();
      const reviewBranch = normalizeBranchName(review.ref, review.pass, review.pullNumber).toLowerCase();
      const matchesSha = targetSha !== undefined && reviewSha.startsWith(targetSha);
      const matchesPr = target.pullNumber !== undefined && review.pullNumber === target.pullNumber;
      const matchesBranch = targetBranch !== undefined && targetSha === undefined && reviewBranch === targetBranch;
      if (matchesSha || matchesPr || matchesBranch) {
        for (const finding of review.findings) matchedIds.add(finding.id);
      }
    }
    setLedgerScope({
      label: target.label,
      ...(target.sha ? { sha: target.sha } : {}),
      findingIds: [...matchedIds],
    });
    if (view !== "clinical") switchView("clinical");
    requestAnimationFrame(() => requestAnimationFrame(() => scrollToSection("findings")));
  }

  /* A shared `/r/owner/name#findings` link lands here, and only now is there a card to land on:
     the route renders a skeleton until the report arrives. Switching readings re-runs the jump,
     because the two readings do not share their section ids. */
  useEffect(() => {
    if (section === null) return;
    scrollToSection(section);
  }, [section, view]);

  function switchView(next: View) {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Private mode: the switch still works for this page, it just will not be remembered.
    }
  }
  async function exportPdf() {
    setExporting(true);
    setExportError(null);
    try {
      // pdf-lib is a third of a megabyte; only the click pays for it.
      const { downloadReportPdf } = await import("../pdf/report.js");
      await downloadReportPdf(report, { sample: demo });
    } catch {
      setExportError("The PDF could not be built.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="report">
      <nav className="crumbs" aria-label="Breadcrumb">
        <button type="button" className="link" onClick={onBack}>
          Portfolio
        </button>
        <span aria-hidden="true">/</span>
        <span>{report.repository.owner}</span>
        <span aria-hidden="true">/</span>
        <span className="mono">{report.repository.name}</span>
        <span className="crumbs-end">
          {exportError === null ? null : (
            <span className="crumbs-note" role="status">
              {exportError}
            </span>
          )}
          <div className="view-switch" role="group" aria-label="How much detail">
            <button
              type="button"
              className="view-switch-option"
              aria-pressed={view === "plain"}
              onClick={() => switchView("plain")}
              title="What it means, and what to do about it"
            >
              Plain insights
            </button>
            <button
              type="button"
              className="view-switch-option"
              aria-pressed={view === "clinical"}
              onClick={() => switchView("clinical")}
              title="Rules, lines, panels and scans"
            >
              Clinical
            </button>
          </div>
          <CopyMenu
            label="Export"
            items={[
              {
                id: "markdown",
                label: "Copy report as Markdown",
                hint: "MD",
                value: () => reportMarkdown(report, { url: shareUrl(report.fullName) }),
              },
              {
                id: "agent",
                label: "Copy brief for a coding agent",
                hint: "Prompt",
                value: () => agentBrief(report, { url: shareUrl(report.fullName) }),
              },
              {
                id: "findings",
                label: "Copy findings table",
                hint: "Table",
                value: () => findingsMarkdown(report),
              },
              {
                id: "csv",
                label: "Download findings as CSV",
                hint: ".csv",
                action: () =>
                  downloadTextFile(
                    `${safeFileSlug(report.fullName)}-findings.csv`,
                    reportCsv(report),
                    "text/csv;charset=utf-8",
                  ),
              },
              {
                id: "json",
                label: "Download report as JSON",
                hint: ".json",
                action: () =>
                  downloadTextFile(
                    `${safeFileSlug(report.fullName)}-report.json`,
                    reportJson(report),
                    "application/json;charset=utf-8",
                  ),
              },
              {
                id: "link",
                label: "Copy link to this report",
                hint: "URL",
                value: () => shareUrl(report.fullName),
              },
            ]}
          />
          {onRefresh ? (
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={onRefresh}
              title="Reload latest scan data"
            >
              Refresh
            </button>
          ) : null}
          <button
            type="button"
            className="button button--ghost button--small"
            onClick={exportPdf}
            disabled={exporting}
          >
            {exporting ? "Building PDF" : "Export PDF"}
          </button>
        </span>
      </nav>

      {view === "clinical" ? <ChartIndex base={`/r/${report.fullName}`} /> : null}

      {liveScan && (liveScan.status === "queued" || liveScan.status === "running") ? (
        <p className="banner banner--scan" role="status">
          <span className="scan-pulse" aria-hidden="true" />
          <strong>{liveScan.status === "queued" ? "Scan queued" : "Scan running in GitHub Actions"}</strong>
          {liveScan.message ? ` — ${liveScan.message}` : ""}
          {safeRunUrl(liveScan.runUrl) !== null ? (
            <>
              {" "}
              <a href={safeRunUrl(liveScan.runUrl)!} target="_blank" rel="noreferrer">
                View workflow log ↗
              </a>
            </>
          ) : null}
        </p>
      ) : null}

      {caveat === null && !(liveScan && (liveScan.status === "failed" || liveScan.status === "partial")) ? null : (
        <p className={`banner${liveScan?.status === "failed" ? " banner--critical" : ""}`} role="status">
          <strong>
            {liveScan?.status === "failed" ? "The last GitHub Actions scan failed." : "The last scan did not finish."}
          </strong>{" "}
          {caveat ?? liveScan?.message}
          {safeRunUrl(liveScan?.runUrl) !== null ? (
            <>
              {" "}
              <a href={safeRunUrl(liveScan?.runUrl)!} target="_blank" rel="noreferrer">
                Scan log ↗
              </a>
            </>
          ) : null}
        </p>
      )}

      <header className="report-head">
        <div className="report-identity">
          <div className="report-tags">
            <Pill tone="accent">{report.repository.isPrivate ? "Private" : "Public"}</Pill>
            <Pill
              tone={
                report.verdict === "critical"
                  ? "bad"
                  : report.verdict === "at-risk"
                    ? "warn"
                    : report.verdict === "watch"
                      ? "warn"
                      : "good"
              }
            >
              {VERDICT_LABEL[report.verdict]}
            </Pill>
            {report.latest ? <span className="muted small">last review {relativeTime(report.latest.createdAt)}</span> : null}
          </div>
          <h1 className="with-copy">
            {report.fullName}
            <CopyButton value={report.fullName} iconOnly title="Repository name" />
          </h1>
          <p className="report-meta">
            {report.scan ? (
              <>
                <span>
                  Full scan {relativeTime(report.scan.createdAt)} ·{" "}
                  <span className="mono">{shortSha(report.scan.commitSha)}</span>
                </span>
                <a href={report.scan ? `https://github.com/${report.fullName}/commit/${report.scan.commitSha}` : repoUrl} target="_blank" rel="noreferrer">
                  Open commit <span aria-hidden="true">↗</span>
                </a>
                {safeRunUrl(report.scan.runUrl) !== null ? (
                  <a href={safeRunUrl(report.scan.runUrl)!} target="_blank" rel="noreferrer">
                    Scan log <span aria-hidden="true">↗</span>
                  </a>
                ) : null}
              </>
            ) : (
              <span>No full scan stored yet.</span>
            )}
            <a href={repoUrl} target="_blank" rel="noreferrer">
              Repository <span aria-hidden="true">↗</span>
            </a>
          </p>
        </div>

        <div className="report-score corner">
          <ScoreRing score={report.score} grade={report.grade} />
          <div className={`delta delta--${report.delta > 0 ? "good" : report.delta < 0 ? "bad" : "flat"}`}>
            {report.delta === 0 ? "unchanged" : `${signed(report.delta)} pts`}
            <span className="delta-ref">vs previous scan</span>
          </div>
        </div>
      </header>

      <EngineStrip
        tail={
          view === "plain"
            ? "Read the same way twice: scanning this commit again gives this same list and this same score."
            : report.scan
              ? `Re-scanning ${shortSha(report.scan.commitSha)} reproduces these findings and this score.`
              : "The same commit produces the same findings and the same score."
        }
      />

      <MainAnalytics
        analytics={report.analytics}
        mode={view === "clinical" ? "clinical" : "plain"}
        activeTab={analyticsTab}
        onSelectTab={openAnalyticsTab}
        onOpenClinical={() => switchView("clinical")}
      />

      <AnalyticsExplorer
        fullName={report.fullName}
        analytics={report.analytics}
        activeTab={analyticsTab}
        onTabChange={setAnalyticsTab}
        branchFilter={branchFilter}
        onBranchFilterChange={setBranchFilter}
        onInspectFindings={inspectFindings}
      />

      {view === "plain" ? (
        <PlainReport
          report={report}
          url={shareUrl(report.fullName)}
          onClinical={() => {
            switchView("clinical");
            // The trailer sits at the foot of a long page, so the reader who takes the door would
            // otherwise land in the middle of the reading they just asked for. `#overview` is the
            // first block of the clinical view, and the helper leaves the scroll alone if it is not
            // on the page yet.
            requestAnimationFrame(() => scrollToSection("overview"));
          }}
        />
      ) : (
        <>
      <div className="kpis" id="overview">
        <div className="kpi" data-tone="brand" data-glow="">
          <span className="glow" aria-hidden="true" />
          <MicroLabel>Open findings</MicroLabel>
          <strong>{report.openFindings}</strong>
          <span className="kpi-foot">
            across {report.prescriptions.length} {report.prescriptions.length === 1 ? "rule" : "rules"}
          </span>
        </div>
        <div
          className="kpi"
          data-glow=""
          data-tone={report.counts.critical > 0 ? "bad" : report.counts.high > 0 ? "warn" : "good"}
        >
          <span className="glow" aria-hidden="true" />
          <MicroLabel>Critical / high</MicroLabel>
          <strong>
            <span className={report.counts.critical > 0 ? "tone-text-bad" : undefined}>{report.counts.critical}</span>
            <span className="kpi-divider">/</span>
            <span className={report.counts.high > 0 ? "tone-text-warn" : undefined}>{report.counts.high}</span>
          </strong>
          <span className="kpi-foot">severity of what is open</span>
        </div>
        <div className="kpi" data-glow="" data-tone={report.exposure > 0 ? "warn" : "good"}>
          <span className="glow" aria-hidden="true" />
          <MicroLabel>Risk exposure</MicroLabel>
          <strong>{report.exposure}</strong>
          <span className="kpi-foot">weighted points, lower is better</span>
        </div>
        <div className="kpi" data-tone="brand" data-glow="">
          <span className="glow" aria-hidden="true" />
          <MicroLabel>Reviews</MicroLabel>
          <strong>{report.stats.reviews}</strong>
          <span className="kpi-foot">
            {report.stats.cleanReviews} clean · {report.stats.findingsClosed} closed
          </span>
        </div>
      </div>

      <Card id="diagnosis" className="assessment">
        <div className="assessment-head">
          <div className="assessment-kicker">
            <ChartMark slot="dx" />
            <MicroLabel>Diagnosis</MicroLabel>
          </div>
          <p className="assessment-headline">{report.headline}</p>
        </div>
        <ul className="diagnosis">
          {report.diagnosis.map((line) => (
            <li key={line.text} className={`diagnosis-item tone-${line.tone}`}>
              <span className={`diagnosis-mark tone-bg-${line.tone}`} aria-hidden="true" />
              <span>{line.text}</span>
            </li>
          ))}
        </ul>
        {report.nextAction ? (
          <div className="rx-note">
            <MicroLabel>Start here</MicroLabel>
            <p>{report.nextAction}</p>
          </div>
        ) : null}
      </Card>

      <Card
        title="Test panels"
        subtitle="Each rule family is one panel, folded to a line that keeps its status and score in view. Open a panel to see what it found."
      >
        <PanelGrid panels={report.panels} scope={report.fullName} />
      </Card>

      <Card
        id="history"
        title={<ChartTitle slot="hx">History</ChartTitle>}
        subtitle="The line is every full scan. Faint dots are pull requests and commit passes, which score a diff rather than the branch."
      >
        <div className="chart-legend">
          <span>
            <span className="legend-line" aria-hidden="true" /> Full scan
          </span>
          <span>
            <span className="legend-dot" aria-hidden="true" /> Diff pass
          </span>
          <span className="muted">
            {report.series.scoreThen !== null ? `${report.series.scoreThen} → ${report.score} over twelve weeks` : ""}
          </span>
          {report.series.points.length > 0 ? (
            <span className="muted">Hover a point to read that pass.</span>
          ) : null}
        </div>
        <ScoreTrend points={report.series.points} />
        <div className="intake">
          <div className="intake-head">
            <MicroLabel>Findings introduced per week</MicroLabel>
            <SeverityBar counts={report.series.weeks.reduce(
              (sum, week) => ({
                critical: sum.critical + week.findings.critical,
                high: sum.high + week.findings.high,
                medium: sum.medium + week.findings.medium,
                low: sum.low + week.findings.low,
                info: sum.info + week.findings.info,
              }),
              { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
            )} compact />
          </div>
          <WeeklyBars weeks={report.series.weeks} />
        </div>
      </Card>

      <Card
        id="findings"
        title={<ChartTitle slot="sx">Symptoms</ChartTitle>}
        subtitle={`Everything open on the last full scan${report.scan ? ` (${fullDate(report.scan.createdAt)})` : ""}.`}
        scroll
      >
        <Ledger
          findings={report.ledger}
          scope={ledgerScope}
          onClearScope={() => setLedgerScope(null)}
        />
      </Card>

      {/*
        A clean repository prescribes nothing, which leaves the left column holding one short card
        beside two in the right column. `split--fill` lets that card take the column height and
        centres its empty state, so the row reads as a balanced pair instead of a hole.
      */}
      <div className={report.prescriptions.length === 0 ? "split split--fill" : "split"}>
        <div className="stack">
          <Card
            id="treatment"
            title={<ChartTitle slot="tx">Treatment</ChartTitle>}
            subtitle="Ranked by severity. Every line links to the commit and the line that needs the change."
          >
            <PrescriptionList items={report.prescriptions} />
          </Card>

          {report.files.length > 0 ? (
            <Card title="Worst files" scroll className="card--files">
              <ul className="file-list">
                {report.files.slice(0, 5).map((file) => (
                  <li key={file.path}>
                    <span className="with-copy">
                      <span className="file-path mono">{file.path}</span>
                      <CopyButton value={file.path} iconOnly title="File path" />
                    </span>
                    <span className="file-counts">
                      {file.counts.critical > 0 ? <SeverityDot severity="critical" /> : null}
                      {file.counts.high > 0 ? <SeverityDot severity="high" /> : null}
                      {file.counts.medium > 0 ? <SeverityDot severity="medium" /> : null}
                      <strong>{file.findings}</strong>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card title="Exposure" subtitle="Every level, including the ones this report did not find.">
            <SeverityRows counts={report.counts} />
            <p className="muted small card-note">
              {report.openFindings} open findings weigh {report.exposure} points against the score.
            </p>
          </Card>

          <Card title="When findings arrive" subtitle="Last twelve weeks">
            <HeatGrid days={report.series.days} />
          </Card>
        </div>
      </div>

      <Card
        id="commits"
        title="Scored commits"
        subtitle="Every pass stored for this repository, newest first. Ten at a time; scroll for the rest."
        scroll
        className="card--commits"
      >
        <table className="table commits-table">
          <thead>
            <tr>
              <th scope="col">Commit</th>
              <th scope="col">Pass</th>
              <th scope="col">Score</th>
              <th scope="col">Findings</th>
              <th scope="col">When</th>
            </tr>
          </thead>
          <tbody>
            {report.commits.map((commit) => (
              <tr key={`${commit.sha}-${commit.at}`}>
                <td className="commit-sha">
                  <span className="with-copy">
                    <a className="mono sha" href={commit.url} target="_blank" rel="noreferrer">
                      {shortSha(commit.sha)}
                    </a>
                    <CopyButton value={commit.sha} iconOnly title="Full commit SHA" />
                  </span>
                </td>
                <td className="nowrap commit-pass">
                  {commit.pullUrl === null ? null : (
                    <a className="link" href={commit.pullUrl} target="_blank" rel="noreferrer">
                      {PASS_LABEL[commit.pass]} (#{commit.pullNumber})
                    </a>
                  )}
                  {commit.pullUrl === null && commit.pass === "commit" ? (
                    <a className="link" href={commit.url} target="_blank" rel="noreferrer">
                      {PASS_LABEL[commit.pass]}
                    </a>
                  ) : null}
                  {commit.pullUrl === null && commit.pass !== "commit" ? PASS_LABEL[commit.pass] : null}
                </td>
                <td className="commit-score">
                  <ScoreBar score={commit.score} />
                  <span className="score-number">{commit.score}</span>
                </td>
                <td className="commit-findings">
                  {commit.findings === 0 ? (
                    <span className="muted">clean</span>
                  ) : (
                    <>
                      <span className="tone-text-warn">{commit.findings}</span>
                      {/* The header row carries this word on a wide screen; stacked, there is no
                          header left to say what the number counts. */}
                      <span className="stack-only"> {commit.findings === 1 ? "finding" : "findings"}</span>
                    </>
                  )}
                </td>
                <td className="nowrap commit-when" title={fullDate(commit.at)}>
                  {relativeTime(commit.at)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card
        id="workflows"
        title="Workflows and test results"
        subtitle="The latest run of every GitHub Actions workflow, and the checks that guarded the commit the last full scan read. Read from GitHub with the reader's own token."
      >
        <CiPanel fullName={report.fullName} commitSha={report.scan?.commitSha ?? null} sample={demo} />
        </Card>
        </>
      )}
    </div>
  );
}

/**
 * Deterministic CSV and JSON export builders for Portfolio and Report views.
 *
 * Keeps formula-injection safe RFC-4180 CSV quoting so exported spreadsheets open cleanly in
 * Excel, Google Sheets, and BI pipelines.
 */

import type { Portfolio, Report } from "./model.js";
import { assessmentOf } from "./model.js";

function csvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  // Neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`) on leading characters.
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function toCsv(headers: readonly string[], rows: ReadonlyArray<readonly (string | number | boolean | null | undefined)[]>): string {
  const lines = [
    headers.map(csvCell).join(","),
    ...rows.map((row) => row.map(csvCell).join(",")),
  ];
  return `${lines.join("\r\n")}\r\n`;
}

export function portfolioCsv(portfolio: Portfolio): string {
  return toCsv(
    ["repository", "visibility", "score", "critical", "high", "medium", "low", "info", "findings", "last_scan_at", "commit_sha"],
    portfolio.watchlist.map((item) => {
      const latest = assessmentOf(item);
      return [
        item.fullName,
        item.isPrivate ? "private" : "public",
        latest?.score ?? "",
        latest?.counts.critical ?? 0,
        latest?.counts.high ?? 0,
        latest?.counts.medium ?? 0,
        latest?.counts.low ?? 0,
        latest?.counts.info ?? 0,
        latest?.findings ?? 0,
        latest?.createdAt ?? "",
        latest?.commitSha ?? "",
      ];
    }),
  );
}

export function portfolioJson(portfolio: Portfolio): string {
  return `${JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      summary: {
        total: portfolio.total,
        scanned: portfolio.scanned,
        averageScore: portfolio.averageScore,
        medianScore: portfolio.medianScore,
        atRisk: portfolio.atRisk,
        counts: portfolio.counts,
      },
      repositories: portfolio.watchlist.map((item) => {
        const latest = assessmentOf(item);
        return {
          fullName: item.fullName,
          visibility: item.isPrivate ? "private" : "public",
          latest,
        };
      }),
    },
    null,
    2,
  )}\n`;
}

export function reportCsv(report: Report): string {
  return toCsv(
    ["repository", "severity", "rule", "path", "line", "title", "first_seen", "commit_sha", "file_url"],
    report.ledger.map((finding) => [
      report.fullName,
      finding.severity,
      finding.rule,
      finding.path,
      finding.line,
      finding.title,
      finding.firstSeen,
      finding.commitSha,
      finding.fileUrl,
    ]),
  );
}

export function reportJson(report: Report): string {
  return `${JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      repository: report.fullName,
      visibility: report.repository.isPrivate ? "private" : "public",
      score: report.score,
      grade: report.grade,
      verdict: report.verdict,
      exposure: report.exposure,
      counts: report.counts,
      analytics: report.analytics,
      findings: report.ledger,
    },
    null,
    2,
  )}\n`;
}

export function safeFileSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "repo-doctor";
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

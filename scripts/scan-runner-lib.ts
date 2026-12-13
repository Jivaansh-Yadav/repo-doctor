/**
 * Pure, testable helpers for the GitHub Actions whole-repository scan runner.
 *
 * Kept free of process/network/filesystem side effects so unit tests can verify input validation,
 * metadata-only log formatting, Markdown step summaries, and Worker ingest payloads directly.
 */

import type { Finding, Pass, Severity } from "../packages/core/src/index.js";

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;
const SAFE_RUN_URL = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/actions\/runs\/\d+$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/i;
const MAX_STORED_FINDINGS = 500;

export interface ScanLogFinding {
  id: string;
  rule: string;
  severity: Severity;
  path: string;
  line: number;
  title: string;
}

export interface ScanLogRecord {
  version: 1;
  status: "completed" | "failed";
  repository: {
    owner: string;
    repo: string;
    fullName: string;
    id: number;
    installationId: number;
    isPrivate: boolean;
  };
  pass: "scheduled" | "manual";
  requestedBy: string | null;
  ref: string | null;
  commitSha: string | null;
  score: number | null;
  conclusion: "success" | "failure" | "neutral" | null;
  counts: Record<Severity, number> | null;
  findings: ScanLogFinding[];
  filesScanned: number;
  rulesRun: number;
  durationMs: number;
  notes: string[];
  error: string | null;
  runUrl: string | null;
  reportUrl: string | null;
  scannedAt: string;
}

export interface CompletedIngestPayload {
  status: "completed";
  owner: string;
  repo: string;
  repositoryId: number;
  installationId: number;
  isPrivate: boolean;
  pass: "scheduled" | "manual";
  ref: string;
  commitSha: string;
  score: number;
  conclusion: "success" | "failure" | "neutral";
  counts: Record<Severity, number>;
  findings: ScanLogFinding[];
  createdAt: string;
  partial: string | null;
  runUrl?: string;
}

export interface FailedIngestPayload {
  status: "failed";
  owner: string;
  repo: string;
  repositoryId: number;
  installationId: number;
  isPrivate?: boolean;
  message: string;
  runUrl?: string;
}

export interface ParsedScanEnv {
  owner: string;
  repo: string;
  repositoryId: number;
  installationId: number;
  pass: "scheduled" | "manual";
  requestedBy: string | null;
  appId: string;
  privateKey: string;
  ingestUrl: string | null;
  ingestSecret: string | null;
  dashboardOrigin: string | null;
  runUrl: string | null;
  logDir: string;
  llmApiKey: string | null;
  llmModel: string;
  llmBaseUrl: string | null;
}

export function isSafeSegment(value: string): boolean {
  return value.length > 0 && value.length <= 100 && SAFE_SEGMENT.test(value) && value !== "." && value !== "..";
}

export function buildSafeRunUrl(env: {
  GITHUB_SERVER_URL?: string;
  GITHUB_REPOSITORY?: string;
  GITHUB_RUN_ID?: string;
  GITHUB_RUN_URL?: string;
}): string | null {
  const explicit = env.GITHUB_RUN_URL?.trim();
  if (explicit && SAFE_RUN_URL.test(explicit)) return explicit;

  const server = (env.GITHUB_SERVER_URL ?? "https://github.com").replace(/\/+$/, "");
  const repository = env.GITHUB_REPOSITORY?.trim() ?? "";
  const runId = env.GITHUB_RUN_ID?.trim() ?? "";
  if (!repository || !/^\d+$/.test(runId)) return null;

  const candidate = `${server}/${repository}/actions/runs/${runId}`;
  return SAFE_RUN_URL.test(candidate) ? candidate : null;
}

/** Git HTTP Basic Auth header for an installation token (`x-access-token:<token>`). */
export function gitAuthHeader(token: string): string {
  const encoded = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
  return `Authorization: Basic ${encoded}`;
}

/** Safe GitHub Actions artifact name (alphanumeric, dots, underscores, hyphens). */
export function sanitizeArtifactName(owner: string, repo: string): string {
  const clean = `${owner}-${repo}`.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 80);
  return `scan-log-${clean || "repo"}`;
}

export function parseScanEnv(env: Record<string, string | undefined>): ParsedScanEnv {
  const owner = (env.SCAN_OWNER ?? "").trim();
  const repo = (env.SCAN_REPO ?? "").trim();
  if (!isSafeSegment(owner) || !isSafeSegment(repo)) {
    throw new Error(`Invalid SCAN_OWNER/SCAN_REPO: "${owner}/${repo}"`);
  }

  const repositoryId = Number.parseInt((env.SCAN_REPOSITORY_ID ?? "0").trim(), 10);
  const installationId = Number.parseInt((env.SCAN_INSTALLATION_ID ?? "").trim(), 10);
  if (!Number.isInteger(installationId) || installationId <= 0) {
    throw new Error(`Invalid SCAN_INSTALLATION_ID: "${env.SCAN_INSTALLATION_ID ?? ""}"`);
  }
  if (!Number.isInteger(repositoryId) || repositoryId < 0) {
    throw new Error(`Invalid SCAN_REPOSITORY_ID: "${env.SCAN_REPOSITORY_ID ?? ""}"`);
  }

  const rawPass = (env.SCAN_PASS ?? "scheduled").trim();
  const pass: "scheduled" | "manual" = rawPass === "manual" ? "manual" : "scheduled";

  const appId = (env.GITHUB_APP_ID ?? "").trim();
  const privateKey = (env.GITHUB_PRIVATE_KEY ?? "").trim();
  if (!appId || !privateKey) {
    throw new Error("GITHUB_APP_ID and GITHUB_PRIVATE_KEY are required to run scans");
  }

  const ingestUrl = (env.SCAN_INGEST_URL ?? "").trim().replace(/\/+$/, "") || null;
  if (ingestUrl !== null && !/^https:\/\//i.test(ingestUrl) && !/^http:\/\/localhost(?::\d+)?$/i.test(ingestUrl)) {
    throw new Error("SCAN_INGEST_URL must use https://");
  }

  const ingestSecret = (env.INGEST_SECRET ?? "").trim() || null;
  const dashboardOrigin = (env.DASHBOARD_ORIGIN ?? "").trim().replace(/\/+$/, "") || ingestUrl;

  return {
    owner,
    repo,
    repositoryId,
    installationId,
    pass,
    requestedBy: (env.SCAN_REQUESTED_BY ?? "").trim() || null,
    appId,
    privateKey,
    ingestUrl,
    ingestSecret,
    dashboardOrigin,
    runUrl: buildSafeRunUrl(env),
    logDir: (env.SCAN_LOG_DIR ?? "").trim() || "/tmp/repo-doctor-scan",
    llmApiKey: (env.LLM_API_KEY ?? "").trim() || null,
    llmModel: (env.LLM_MODEL ?? "").trim() || "gpt-4o-mini",
    llmBaseUrl: (env.LLM_BASE_URL ?? "").trim() || null,
  };
}

/** Convert core findings to metadata-only records. Source snippets are intentionally stripped. */
export function metadataFindings(findings: readonly Finding[]): ScanLogFinding[] {
  return findings.slice(0, MAX_STORED_FINDINGS).map((finding) => ({
    id: finding.id,
    rule: finding.ruleId,
    severity: finding.severity,
    path: finding.file,
    line: Math.max(0, Math.trunc(finding.line)),
    title: finding.title.slice(0, 500),
  }));
}

export function buildReportUrl(origin: string | null, owner: string, repo: string): string | null {
  if (!origin) return null;
  return `${origin.replace(/\/+$/, "")}/r/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

export function buildCompletedLog(input: {
  owner: string;
  repo: string;
  repositoryId: number;
  installationId: number;
  isPrivate: boolean;
  pass: "scheduled" | "manual";
  requestedBy: string | null;
  ref: string;
  commitSha: string;
  score: number;
  conclusion: "success" | "failure" | "neutral";
  counts: Record<Severity, number>;
  findings: readonly Finding[];
  filesScanned: number;
  rulesRun: number;
  durationMs: number;
  notes: readonly string[];
  runUrl: string | null;
  reportUrl: string | null;
  scannedAt: string;
}): ScanLogRecord {
  return {
    version: 1,
    status: "completed",
    repository: {
      owner: input.owner,
      repo: input.repo,
      fullName: `${input.owner}/${input.repo}`,
      id: input.repositoryId,
      installationId: input.installationId,
      isPrivate: input.isPrivate,
    },
    pass: input.pass,
    requestedBy: input.requestedBy,
    ref: input.ref,
    commitSha: input.commitSha,
    score: Math.round(input.score),
    conclusion: input.conclusion,
    counts: input.counts,
    findings: metadataFindings(input.findings),
    filesScanned: input.filesScanned,
    rulesRun: input.rulesRun,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    notes: [...input.notes],
    error: null,
    runUrl: input.runUrl,
    reportUrl: input.reportUrl,
    scannedAt: input.scannedAt,
  };
}

export function buildFailedLog(input: {
  owner: string;
  repo: string;
  repositoryId: number;
  installationId: number;
  isPrivate: boolean;
  pass: "scheduled" | "manual";
  requestedBy: string | null;
  durationMs: number;
  error: string;
  runUrl: string | null;
  reportUrl: string | null;
  scannedAt: string;
}): ScanLogRecord {
  return {
    version: 1,
    status: "failed",
    repository: {
      owner: input.owner,
      repo: input.repo,
      fullName: `${input.owner}/${input.repo}`,
      id: input.repositoryId,
      installationId: input.installationId,
      isPrivate: input.isPrivate,
    },
    pass: input.pass,
    requestedBy: input.requestedBy,
    ref: null,
    commitSha: null,
    score: null,
    conclusion: null,
    counts: null,
    findings: [],
    filesScanned: 0,
    rulesRun: 0,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    notes: [],
    error: input.error.slice(0, 300),
    runUrl: input.runUrl,
    reportUrl: input.reportUrl,
    scannedAt: input.scannedAt,
  };
}

export function buildCompletedIngestPayload(
  log: ScanLogRecord,
  partial: string | null = null,
): CompletedIngestPayload {
  if (
    log.status !== "completed" ||
    log.ref === null ||
    log.commitSha === null ||
    !COMMIT_SHA.test(log.commitSha) ||
    log.score === null ||
    log.conclusion === null ||
    log.counts === null
  ) {
    throw new Error("Cannot build completed ingest payload from incomplete scan log");
  }

  return {
    status: "completed",
    owner: log.repository.owner,
    repo: log.repository.repo,
    repositoryId: log.repository.id,
    installationId: log.repository.installationId,
    isPrivate: log.repository.isPrivate,
    pass: log.pass,
    ref: log.ref,
    commitSha: log.commitSha,
    score: log.score,
    conclusion: log.conclusion,
    counts: log.counts,
    findings: log.findings,
    createdAt: log.scannedAt,
    partial,
    ...(log.runUrl === null ? {} : { runUrl: log.runUrl }),
  };
}

export function buildFailedIngestPayload(log: ScanLogRecord): FailedIngestPayload {
  return {
    status: "failed",
    owner: log.repository.owner,
    repo: log.repository.repo,
    repositoryId: log.repository.id,
    installationId: log.repository.installationId,
    isPrivate: log.repository.isPrivate,
    message: (log.error ?? "scan failed").slice(0, 300),
    ...(log.runUrl === null ? {} : { runUrl: log.runUrl }),
  };
}

function escapeCell(value: string): string {
  return value.replace(/[|\r\n]+/g, " ").trim();
}

/** Markdown summary appended to `$GITHUB_STEP_SUMMARY` so every scan log is readable in GitHub Actions UI. */
export function renderStepSummary(log: ScanLogRecord): string {
  const lines: string[] = [];
  const fullName = log.repository.fullName;

  if (log.status === "failed") {
    lines.push(`## Repo Doctor scan failed: \`${fullName}\``);
    lines.push("");
    lines.push(`- **Pass:** \`${log.pass}\``);
    lines.push(`- **Error:** ${escapeCell(log.error ?? "unknown error")}`);
    lines.push(`- **Duration:** ${(log.durationMs / 1000).toFixed(1)}s`);
    if (log.reportUrl) lines.push(`- **Report:** ${log.reportUrl}`);
    lines.push("");
    return lines.join("\n");
  }

  const counts = log.counts!;
  lines.push(`## Repo Doctor scan: \`${fullName}\` — **${log.score}/100**`);
  lines.push("");
  lines.push(
    `| Pass | Commit | Conclusion | Files | Rules | Duration |`,
  );
  lines.push(`| --- | --- | --- | ---: | ---: | ---: |`);
  lines.push(
    `| \`${log.pass}\` | \`${(log.commitSha ?? "").slice(0, 7)}\` | ${log.conclusion} | ${log.filesScanned} | ${log.rulesRun} | ${(log.durationMs / 1000).toFixed(1)}s |`,
  );
  lines.push("");
  lines.push(
    `**Findings (${log.findings.length}):** ${counts.critical} critical · ${counts.high} high · ${counts.medium} medium · ${counts.low} low · ${counts.info} info`,
  );
  if (log.reportUrl) {
    lines.push("");
    lines.push(`Dashboard report: ${log.reportUrl}`);
  }

  if (log.findings.length > 0) {
    lines.push("");
    lines.push("| Severity | Rule | Location | Finding |");
    lines.push("| --- | --- | --- | --- |");
    for (const finding of log.findings.slice(0, 25)) {
      const location = finding.line > 0 ? `${finding.path}:${finding.line}` : finding.path;
      lines.push(
        `| ${finding.severity} | \`${escapeCell(finding.rule)}\` | \`${escapeCell(location)}\` | ${escapeCell(finding.title)} |`,
      );
    }
    if (log.findings.length > 25) {
      lines.push("");
      lines.push(`_Showing 25 of ${log.findings.length} findings. Full JSON log is attached as a workflow artifact._`);
    }
  }

  if (log.notes.length > 0) {
    lines.push("");
    lines.push("### Notes");
    for (const note of log.notes.slice(0, 10)) {
      lines.push(`- ${escapeCell(note)}`);
    }
  }

  lines.push("");
  return lines.join("\n");
}

/** Scrub any known secret values before writing error messages to logs or ingest payloads. */
export function redactSecrets(text: string, secrets: readonly (string | null | undefined)[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  return result;
}

export type RunnerPass = Extract<Pass, "scheduled" | "manual">;

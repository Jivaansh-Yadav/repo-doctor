/**
 * Everything the dashboard knows about the API.
 *
 * Two endpoints and one optional GitHub call made by the browser with the reader's own token:
 * the token is never sent to our Worker, never stored on the server and never logged.
 */

export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type Conclusion = "success" | "failure" | "neutral";
export type Pass = "pr" | "commit" | "scheduled" | "manual" | "local";

export interface SeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
}

export interface Finding {
  id: string;
  rule: string;
  severity: Severity;
  path: string;
  line: number;
  title: string;
}

export interface RepositoryLatest {
  pullNumber: number | null;
  headSha: string;
  commitSha: string;
  pass: Pass;
  score: number;
  conclusion: Conclusion;
  counts: SeverityCounts;
  findings: number;
  createdAt: string;
  /** GitHub Actions run URL carrying the scan log, when the scan ran in Actions. */
  runUrl?: string;
}

export interface RepositoryListItem {
  owner: string;
  name: string;
  fullName: string;
  isPrivate: boolean;
  /** Newest review of any pass: the "last activity" line. */
  latest: RepositoryLatest | null;
  /** Newest whole-repository pass. Absent from older payloads, so readers fall back to `latest`. */
  latestScan?: RepositoryLatest | null;
}

export interface ReportReview {
  pullNumber: number | null;
  headSha: string;
  commitSha: string;
  pass: Pass;
  ref: string;
  agentAuthored: boolean;
  score: number;
  conclusion: Conclusion;
  counts: SeverityCounts;
  createdAt: string;
  findings: Finding[];
  /** GitHub Actions run URL carrying the scan log, when the scan ran in Actions. */
  runUrl?: string;
}

export interface RepositoryReport {
  repository: { owner: string; name: string; fullName: string; isPrivate: boolean };
  reviews: ReportReview[];
  generatedAt: string;
}

export interface GitHubRepository {
  fullName: string;
  private: boolean;
  pushedAt: string | null;
  language: string | null;
  stars: number;
}

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${BASE}${path}`, { signal, headers: { accept: "application/json" } });
  if (!response.ok) throw new ApiError(`Request failed with ${response.status}`, response.status);
  return (await response.json()) as T;
}

export async function fetchRepositories(signal?: AbortSignal): Promise<RepositoryListItem[]> {
  const data = await getJson<{ repositories?: RepositoryListItem[] }>("/api/public/repos", signal);
  return data.repositories ?? [];
}

export async function searchRepositories(
  query: string,
  signal?: AbortSignal,
): Promise<RepositoryListItem[]> {
  const qs = query.trim() === "" ? "" : `?q=${encodeURIComponent(query.trim())}`;
  const data = await getJson<{ repositories?: RepositoryListItem[] }>(
    `/api/public/repos/search${qs}`,
    signal,
  );
  return data.repositories ?? [];
}

/**
 * The report for one repository.
 *
 * A signed-in account goes to its own door first: the public endpoint only answers for repositories
 * in the public directory, and answering "not reviewed" for a private repository the person owns is
 * the one answer that is always wrong. The public endpoint stays the fallback, because a repository
 * an account does not cover can still be readable by everyone.
 */
export async function fetchReport(
  owner: string,
  name: string,
  options: { account?: boolean; signal?: AbortSignal } = {},
): Promise<RepositoryReport> {
  const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/report`;
  if (options.account === true) {
    try {
      return await getJson<RepositoryReport>(`/api/me${path}`, options.signal);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      if (status !== 401 && status !== 404 && status !== 501) throw error;
    }
  }
  return getJson<RepositoryReport>(`/api/public${path}`, options.signal);
}

export interface RepoScanStatus {
  status: "idle" | "queued" | "running" | "completed" | "partial" | "failed";
  message: string;
  updatedAt: string | null;
  runUrl?: string;
}

/** Live scan status for a public repository (queued/running/completed/partial/failed + Actions run URL). */
export async function fetchScanStatus(
  owner: string,
  name: string,
  signal?: AbortSignal,
): Promise<RepoScanStatus | null> {
  try {
    return await getJson<RepoScanStatus>(
      `/api/public/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/scan-status`,
      signal,
    );
  } catch {
    return null;
  }
}

/** `owner/name`, trimmed, with no protocol and no trailing slash. Returns null for anything else. */
export function parseFullName(input: string): string | null {
  const cleaned = input
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  if (!/^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/.test(cleaned)) return null;
  return cleaned;
}

const TOKEN_KEY = "repo-doctor.github-token";

/** The token lives in this tab only: sessionStorage, never localStorage, never our server. */
export function readGitHubToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveGitHubToken(token: string): void {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Private mode: the token works for this render and is gone on reload.
  }
}

export function forgetGitHubToken(): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Nothing stored, nothing to forget.
  }
}

async function githubGet<T>(path: string, token: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, {
    signal,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
    },
  });
  if (response.status === 401) throw new ApiError("GitHub rejected the token.", 401);
  if (response.status === 404) throw new ApiError("GitHub has no such workflow history, or the token cannot see it.", 404);
  if (response.status === 403) throw new ApiError("GitHub refused the request, or the rate limit ran out.", 403);
  if (!response.ok) throw new ApiError(`GitHub answered ${response.status}.`, response.status);
  return (await response.json()) as T;
}

/**
 * The reader's own repositories, read straight from GitHub in the browser.
 * `affiliation` covers repositories they own, collaborate on, or reach through an organisation.
 */
export async function fetchGitHubRepositories(token: string, signal?: AbortSignal): Promise<GitHubRepository[]> {
  const rows = await githubGet<
    Array<{
      full_name: string;
      private: boolean;
      pushed_at: string | null;
      language: string | null;
      stargazers_count: number;
    }>
  >("/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member", token, signal);
  return rows.map((row) => ({
    fullName: row.full_name,
    private: row.private,
    pushedAt: row.pushed_at,
    language: row.language,
    stars: row.stargazers_count,
  }));
}

export type WorkflowConclusion = "success" | "failure" | "cancelled" | "skipped" | "timed_out" | "neutral" | "action_required" | "stale" | "startup_failure" | null;

export interface WorkflowRun {
  id: number;
  /** The workflow's own name, which is what a reader recognises: "CI", "deploy", "repo-doctor". */
  name: string;
  /** `push`, `pull_request`, `schedule`, `workflow_dispatch` … */
  event: string;
  branch: string | null;
  status: string;
  conclusion: WorkflowConclusion;
  startedAt: string;
  /** Seconds between the run starting and its last update; null while it is still going. */
  seconds: number | null;
  url: string;
  runNumber: number;
}

/**
 * One row per workflow: the newest run of each. Eight runs of "CI" tell a reader less than one CI
 * row and one deploy row, and the question is "is it green", not "what happened on Tuesday".
 */
export async function fetchWorkflows(token: string, fullName: string, signal?: AbortSignal): Promise<WorkflowRun[]> {
  const data = await githubGet<{
    workflow_runs?: Array<{
      id: number;
      name: string | null;
      display_title?: string;
      event: string;
      head_branch: string | null;
      status: string;
      conclusion: WorkflowConclusion;
      run_started_at: string | null;
      updated_at: string | null;
      created_at: string;
      html_url: string;
      run_number: number;
      path?: string;
    }>;
  }>(`/repos/${fullName}/actions/runs?per_page=30&exclude_pull_requests=false`, token, signal);

  const verdicts = new Map<string, WorkflowRun>();
  const waiting = new Map<string, WorkflowRun>();
  for (const run of data.workflow_runs ?? []) {
    const name = run.name ?? run.path ?? "workflow";
    // `action_required` is a run waiting for someone to approve it — a bot's pull request, usually.
    // Taking it as the workflow's latest verdict would report a healthy pipeline as broken.
    const approval = run.conclusion === "action_required" || run.conclusion === "stale";
    if (approval ? waiting.has(name) : verdicts.has(name)) continue;
    const startedAt = run.run_started_at ?? run.created_at;
    const start = Date.parse(startedAt);
    const end = run.status === "completed" && run.updated_at ? Date.parse(run.updated_at) : Number.NaN;
    (approval ? waiting : verdicts).set(name, {
      id: run.id,
      name,
      event: run.event,
      branch: run.head_branch,
      status: run.status,
      conclusion: run.conclusion,
      startedAt,
      seconds: Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.round((end - start) / 1000) : null,
      url: run.html_url,
      runNumber: run.run_number,
    });
  }
  const chosen = [...verdicts.values(), ...[...waiting].filter(([name]) => !verdicts.has(name)).map(([, run]) => run)];
  return chosen.sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt));
}

export type CheckConclusion = "success" | "failure" | "neutral" | "cancelled" | "skipped" | "timed_out" | "action_required" | null;

export interface CheckResult {
  id: number;
  name: string;
  status: string;
  conclusion: CheckConclusion;
  seconds: number | null;
  url: string | null;
  app: string | null;
  /** The first line of what the check reported, when GitHub carries one. */
  detail: string | null;
}

/** The checks GitHub ran on a commit: the build, the tests, the linters that guarded this scan. */
export async function fetchChecks(
  token: string,
  fullName: string,
  ref: string,
  signal?: AbortSignal,
): Promise<CheckResult[]> {
  const data = await githubGet<{
    check_runs?: Array<{
      id: number;
      name: string;
      status: string;
      conclusion: CheckConclusion;
      started_at: string | null;
      completed_at: string | null;
      html_url: string | null;
      details_url?: string | null;
      output?: { title?: string | null; summary?: string | null } | null;
      app?: { name?: string | null } | null;
    }>;
  }>(`/repos/${fullName}/commits/${encodeURIComponent(ref)}/check-runs?per_page=60&filter=latest`, token, signal);

  return (data.check_runs ?? []).map((check) => {
    const start = check.started_at ? Date.parse(check.started_at) : Number.NaN;
    const end = check.completed_at ? Date.parse(check.completed_at) : Number.NaN;
    const detail = check.output?.title?.trim() ?? "";
    return {
      id: check.id,
      name: check.name,
      status: check.status,
      conclusion: check.conclusion,
      seconds: Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.round((end - start) / 1000) : null,
      url: check.details_url ?? check.html_url ?? null,
      app: check.app?.name ?? null,
      detail: detail === "" || detail === check.name ? null : detail,
    };
  });
}

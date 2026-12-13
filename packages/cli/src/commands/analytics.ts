/**
 * `repo-doctor analytics <owner/repo>`: inspect Main Analytics (composite summation + main branch),
 * Commit Analytics, PR Analytics, and Branchwise Analytics from the terminal.
 *
 * Uses the exact same `@repo-doctor/core` mathematical engine as the dashboard, and authenticates
 * with the stored owner session token when available so private repositories remain owner-only.
 */

import {
  computeRepositoryAnalytics,
  type AnalyticsReviewInput,
  type RepositoryAnalytics,
} from "@repo-doctor/core";
import { enumFlag, hasFlag, numberFlag, parseArgs, UsageError, type CommandSpec } from "../args.js";
import { EXIT, type Io, type RunContext } from "../io.js";
import { ApiFailure, apiBase, apiJson, readCredentials, reportUrlFor } from "../session.js";

const GREEN = "\u001b[32m";
const YELLOW = "\u001b[33m";
const RED = "\u001b[31m";
const BOLD = "\u001b[1m";
const RESET = "\u001b[0m";

type AnalyticsView = "all" | "main" | "commits" | "prs" | "branches";
type AnalyticsSort = "newest" | "score" | "risk" | "findings";

interface ReportPayload {
  repository: {
    owner: string;
    name: string;
    fullName: string;
    isPrivate: boolean;
  };
  reviews: AnalyticsReviewInput[];
}

export const ANALYTICS_SPEC: CommandSpec = {
  name: "analytics",
  summary: "Show composite main-branch, commit, PR, and branchwise analytics for a repository.",
  usage:
    "repo-doctor analytics <owner/repo> [--view all|main|commits|prs|branches] [--sort newest|score|risk|findings] [--limit N] [--format text|json]",
  values: ["view", "sort", "limit", "format"],
  positionals: 1,
  positionalName: "owner/repo",
};

function colourScore(io: Io, score: number, text: string): string {
  if (!io.colour) return text;
  const colour = score >= 90 ? GREEN : score >= 75 ? YELLOW : RED;
  return `${colour}${text}${RESET}`;
}

function heading(io: Io, text: string): string {
  return io.colour ? `${BOLD}${text}${RESET}` : text;
}

function formatSlope(slope: number): string {
  if (slope === 0) return "0.00";
  return `${slope > 0 ? "+" : ""}${slope.toFixed(2)}`;
}

function parseRepoSlug(slug: string): { owner: string; repo: string } {
  const parts = slug.trim().split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new UsageError(`expected <owner/repo> (got \`${slug}\`).`);
  }
  return { owner: parts[0], repo: parts[1] };
}

async function fetchReport(
  base: string,
  owner: string,
  repo: string,
  token: string | undefined,
): Promise<ReportPayload> {
  const pathSuffix = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/report`;
  if (token) {
    try {
      return await apiJson<ReportPayload>(base, `/api/me/repos${pathSuffix}`, { token });
    } catch (error) {
      // If the user is signed in but requesting a public repo outside their installation, try public API.
      if (!(error instanceof ApiFailure) || (error.status !== 404 && error.status !== 403 && error.status !== 401)) {
        throw error;
      }
    }
  }
  return apiJson<ReportPayload>(base, `/api/public/repos${pathSuffix}`);
}

function renderMainSection(io: Io, analytics: RepositoryAnalytics): void {
  const { composite, mainBranch } = analytics;
  io.out(heading(io, `Main Analytics (${mainBranch.branchName})`));
  io.out(
    `  Composite Score   ${colourScore(io, composite.score, `${composite.score}/100`)}   ` +
      `Main Branch: ${colourScore(io, mainBranch.score, `${mainBranch.score}/100`)} (${mainBranch.passRate}% pass >=90)`,
  );
  io.out(`  Summation Math    S = Σ ŵᵢ · sᵢ = ${composite.formula}`);
  io.out(
    `  Global Totals     Σ sᵢ = ${composite.totalScorePoints.toLocaleString()} / ${composite.maxScorePoints.toLocaleString()} ` +
      `(${composite.cumulativeEfficiency}% efficiency · ${composite.totalReviews} reviews)`,
  );
  io.out(
    `  Distribution      μ = ${composite.mean} · median x̃ = ${composite.median} · σ = ${composite.stdDev} · ` +
      `stability = ${composite.stabilityIndex}/100 · slope β₁ = ${formatSlope(composite.trendSlope)} pts/run`,
  );
  io.out("");
  io.out("  Dimension Breakdown:");
  for (const term of composite.terms) {
    const status = term.active
      ? `${String(term.score).padStart(3)}/100   ŵ=${String(Math.round(term.weight * 100)).padStart(3)}%   +${term.contribution.toFixed(1).padStart(5)} pts`
      : "  —       inactive (0 samples)";
    io.out(`    ${term.label.padEnd(15)} ${status}   (${term.samples} samples)`);
  }
}

function renderCommitsSection(io: Io, analytics: RepositoryAnalytics, sort: AnalyticsSort, limit: number): void {
  const { commits } = analytics;
  io.out("");
  io.out(heading(io, `Commit Analytics (${commits.count} commits)`));
  io.out(
    `  Weighted: ${commits.score}/100 (λ=0.85) · Clean: ${commits.cleanRate}% (${commits.cleanCount}/${commits.count}) · ` +
      `Σ sᵢ=${commits.scoreSum.toLocaleString()} · β₁=${formatSlope(commits.trendSlope)}`,
  );
  if (commits.items.length === 0) {
    io.out("  (no commit passes recorded yet)");
    return;
  }
  const sorted = [...commits.items].sort((a, b) => {
    switch (sort) {
      case "score":
        return b.score - a.score || b.at.localeCompare(a.at);
      case "risk":
        return a.score - b.score || b.exposure - a.exposure;
      case "findings":
        return b.findings - a.findings || b.exposure - a.exposure;
      case "newest":
      default:
        return b.at.localeCompare(a.at);
    }
  });
  for (const row of sorted.slice(0, limit)) {
    const score = colourScore(io, row.score, String(row.score).padStart(3));
    const findings = row.findings === 0 ? "clean" : `${row.findings} findings`;
    io.out(
      `  ${row.sha.slice(0, 7)}  ${row.branch.padEnd(18)}  ${score}  ${findings.padEnd(12)}  exp:${String(row.exposure).padStart(3)}  ${row.at.slice(0, 10)}`,
    );
  }
}

function renderPrsSection(io: Io, analytics: RepositoryAnalytics, sort: AnalyticsSort, limit: number): void {
  const { pullRequests } = analytics;
  io.out("");
  io.out(heading(io, `PR Analytics (${pullRequests.uniquePrs} PRs / ${pullRequests.count} runs)`));
  if (pullRequests.items.length === 0) {
    io.out("  (no pull request reviews recorded yet)");
    return;
  }
  io.out(
    `  Weighted: ${pullRequests.score}/100 · Pass rate (>=90): ${pullRequests.passRate}% · ` +
      `Σ sᵢ=${pullRequests.scoreSum.toLocaleString()} · findings=${pullRequests.totalFindings}`,
  );
  const sorted = [...pullRequests.items].sort((a, b) => {
    switch (sort) {
      case "score":
        return b.score - a.score || b.at.localeCompare(a.at);
      case "risk":
        return a.score - b.score || b.exposure - a.exposure;
      case "findings":
        return b.findings - a.findings || b.exposure - a.exposure;
      case "newest":
      default:
        return b.at.localeCompare(a.at);
    }
  });
  for (const row of sorted.slice(0, limit)) {
    const score = colourScore(io, row.score, String(row.score).padStart(3));
    const prLabel = row.pullNumber > 0 ? `#${row.pullNumber}`.padEnd(6) : "PR    ";
    const findings = row.findings === 0 ? "clean" : `${row.findings} findings`;
    io.out(
      `  ${prLabel}  ${row.sha.slice(0, 7)}  ${score}  ${findings.padEnd(12)}  exp:${String(row.exposure).padStart(3)}  ${row.at.slice(0, 10)}`,
    );
  }
}

function renderBranchesSection(io: Io, analytics: RepositoryAnalytics, sort: AnalyticsSort, limit: number): void {
  const { branches } = analytics;
  io.out("");
  io.out(heading(io, `Branchwise Analytics (${branches.count} branches)`));
  io.out(
    `  Branchwise score: ${branches.score}/100 · μ=${branches.mean} · σ=${branches.stdDev} · ` +
      `cleanest=${branches.cleanestBranch ?? "—"} · riskiest=${branches.riskiestBranch ?? "—"}`,
  );
  if (branches.items.length === 0) {
    io.out("  (no branches recorded yet)");
    return;
  }
  const sorted = [...branches.items].sort((a, b) => {
    switch (sort) {
      case "score":
        return b.latestScore - a.latestScore || a.exposure - b.exposure;
      case "risk":
        return b.exposure - a.exposure || a.latestScore - b.latestScore;
      case "findings":
        return b.openFindings - a.openFindings || b.exposure - a.exposure;
      case "newest":
      default:
        return Number(b.isDefault) - Number(a.isDefault) || b.lastAt.localeCompare(a.lastAt);
    }
  });
  const width = Math.max(12, ...sorted.slice(0, limit).map((row) => row.branch.length + (row.isDefault ? 10 : 0)));
  for (const row of sorted.slice(0, limit)) {
    const label = `${row.branch}${row.isDefault ? " (default)" : ""}`.padEnd(width);
    const score = colourScore(io, row.latestScore, String(row.latestScore).padStart(3));
    io.out(
      `  ${label}  ${score}  wtd:${String(row.weightedScore).padStart(3)}  μ:${String(row.meanScore).padStart(5)}  ` +
        `σ:${String(row.stdDev).padStart(4)}  ${row.fullScans}F/${row.commits}C/${row.prs}P  open:${row.openFindings}`,
    );
  }
}

export async function analyticsCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, ANALYTICS_SPEC);
  const { io } = ctx;
  if (hasFlag(parsed, "help")) {
    io.out([
      ANALYTICS_SPEC.summary,
      "",
      `Usage: ${ANALYTICS_SPEC.usage}`,
      "",
      "Options:",
      "  --view all|main|commits|prs|branches   Analytics section to print (default: all)",
      "  --sort newest|score|risk|findings      Sort rows within commits/PRs/branches (default: newest)",
      "  --limit N                              Max rows per drill-down section (default: 10)",
      "  --format text|json                     Output format (default: text)",
    ].join("\n"));
    return EXIT.ok;
  }

  const slug = parsed.positionals[0];
  if (!slug) {
    throw new UsageError("analytics requires <owner/repo>. Example: `repo-doctor analytics owner/repo`.");
  }
  const { owner, repo } = parseRepoSlug(slug);
  const view = enumFlag<AnalyticsView>(parsed, "view", ["all", "main", "commits", "prs", "branches"] as const, "all");
  const sort = enumFlag<AnalyticsSort>(parsed, "sort", ["newest", "score", "risk", "findings"] as const, "newest");
  const limit = numberFlag(parsed, "limit", 10);
  const format = enumFlag(parsed, "format", ["text", "json"] as const, "text");

  const base = apiBase(io);
  const credentials = await readCredentials(io);

  let payload: ReportPayload;
  try {
    payload = await fetchReport(base, owner, repo, credentials?.token);
  } catch (error) {
    const status = error instanceof ApiFailure ? error.status : 500;
    const message =
      status === 401 || status === 403 || status === 404
        ? `Repository ${owner}/${repo} was not found or is private. Private repo analytics require signing in as the owner with \`repo-doctor login\`.`
        : error instanceof Error
          ? error.message
          : String(error);
    if (format === "json") io.out(JSON.stringify({ error: message, status }));
    else io.err(`repo-doctor: ${message}`);
    return EXIT.degraded;
  }

  const analytics = computeRepositoryAnalytics(payload.reviews);

  if (format === "json") {
    io.out(
      JSON.stringify(
        {
          repository: payload.repository,
          view,
          sort,
          analytics,
        },
        null,
        2,
      ),
    );
    return EXIT.ok;
  }

  io.out(
    `${payload.repository.fullName} (${payload.repository.isPrivate ? "private" : "public"}) — ` +
      reportUrlFor(base, payload.repository.owner, payload.repository.name),
  );
  io.out("");

  if (view === "all" || view === "main") renderMainSection(io, analytics);
  if (view === "all" || view === "commits") renderCommitsSection(io, analytics, sort, limit);
  if (view === "all" || view === "prs") renderPrsSection(io, analytics, sort, limit);
  if (view === "all" || view === "branches") renderBranchesSection(io, analytics, sort, limit);

  return EXIT.ok;
}

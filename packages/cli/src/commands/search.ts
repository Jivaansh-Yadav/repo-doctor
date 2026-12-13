/**
 * `repo-doctor search`: search public repository analytics directly from the terminal.
 *
 * Public repositories are intentionally discoverable by search rather than cluttering a user's
 * personal recently-scanned list. Private repositories are never returned here; sign in as the
 * repository owner and use `repo-doctor status` or `repo-doctor analytics <owner/repo>` instead.
 */

import { enumFlag, hasFlag, numberFlag, parseArgs, type CommandSpec } from "../args.js";
import { EXIT, type Io, type RunContext } from "../io.js";
import { ApiFailure, apiBase, apiJson, reportUrlFor } from "../session.js";

const GREEN = "\u001b[32m";
const YELLOW = "\u001b[33m";
const RED = "\u001b[31m";
const RESET = "\u001b[0m";

type SearchSort = "relevance" | "score" | "risk" | "recent" | "name";

interface SearchReviewSummary {
  score: number;
  findings: number;
  counts: { critical: number; high: number; medium: number; low: number; info: number };
  createdAt: string;
}

interface SearchRepoItem {
  owner: string;
  name: string;
  fullName: string;
  isPrivate: boolean;
  latestScan: SearchReviewSummary | null;
  latest: SearchReviewSummary | null;
}

export const SEARCH_SPEC: CommandSpec = {
  name: "search",
  summary: "Search public repository analytics by owner or name.",
  usage: "repo-doctor search [query] [--sort relevance|score|risk|recent|name] [--limit N] [--format text|json]",
  values: ["sort", "limit", "format"],
  positionals: 1,
  positionalName: "query",
};

function latestOf(item: SearchRepoItem): SearchReviewSummary | null {
  return item.latestScan ?? item.latest ?? null;
}

function bandOf(score: number): { label: string; colour: string } {
  if (score >= 90) return { label: "healthy", colour: GREEN };
  if (score >= 75) return { label: "watch", colour: YELLOW };
  if (score >= 50) return { label: "at risk", colour: YELLOW };
  return { label: "critical", colour: RED };
}

function paint(io: Io, score: number | null, text: string): string {
  if (score === null || !io.colour) return text;
  return `${bandOf(score).colour}${text}${RESET}`;
}

function sortItems(items: readonly SearchRepoItem[], sort: SearchSort): SearchRepoItem[] {
  if (sort === "relevance") return [...items];
  return [...items].sort((a, b) => {
    const al = latestOf(a);
    const bl = latestOf(b);
    switch (sort) {
      case "score":
        return (bl?.score ?? -1) - (al?.score ?? -1) || a.fullName.localeCompare(b.fullName);
      case "risk":
        return (al?.score ?? 101) - (bl?.score ?? 101) || (bl?.findings ?? 0) - (al?.findings ?? 0);
      case "recent":
        return (bl?.createdAt ?? "").localeCompare(al?.createdAt ?? "") || a.fullName.localeCompare(b.fullName);
      case "name":
      default:
        return a.fullName.localeCompare(b.fullName);
    }
  });
}

export async function searchCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, SEARCH_SPEC);
  const { io } = ctx;
  if (hasFlag(parsed, "help")) {
    io.out([
      SEARCH_SPEC.summary,
      "",
      `Usage: ${SEARCH_SPEC.usage}`,
      "",
      "Options:",
      "  --sort relevance|score|risk|recent|name   Order matching repositories (default: relevance)",
      "  --limit N                                 Maximum repositories to display (default: 20)",
      "  --format text|json                        Output format (default: text)",
    ].join("\n"));
    return EXIT.ok;
  }

  const query = (parsed.positionals[0] ?? "").trim();
  const format = enumFlag(parsed, "format", ["text", "json"] as const, "text");
  const sort = enumFlag(parsed, "sort", ["relevance", "score", "risk", "recent", "name"] as const, "relevance");
  const limit = numberFlag(parsed, "limit", 20);
  const base = apiBase(io);

  let payload: { query: string; repositories: SearchRepoItem[] };
  try {
    const qs = query === "" ? "" : `?q=${encodeURIComponent(query)}`;
    payload = await apiJson<{ query: string; repositories: SearchRepoItem[] }>(
      base,
      `/api/public/repos/search${qs}`,
    );
  } catch (error) {
    const message = error instanceof ApiFailure ? error.message : String(error);
    if (format === "json") io.out(JSON.stringify({ error: message }));
    else io.err(`repo-doctor: search failed: ${message}`);
    return EXIT.degraded;
  }

  const repositories = sortItems(payload.repositories, sort).slice(0, limit);

  if (format === "json") {
    io.out(JSON.stringify({ query, sort, count: repositories.length, repositories }, null, 2));
    return EXIT.ok;
  }

  if (repositories.length === 0) {
    io.out(
      query === ""
        ? "No public repositories have been indexed yet."
        : `No public repositories matched "${query}". Private repos require owner login via \`repo-doctor login\`.`,
    );
    return EXIT.ok;
  }

  io.out(
    query === ""
      ? `Public repository analytics (${repositories.length} shown)`
      : `Public repositories matching "${query}" (${repositories.length} shown)`,
  );
  io.out("");

  const width = Math.max(...repositories.map((item) => item.fullName.length));
  for (const item of repositories) {
    const latest = latestOf(item);
    const scoreText = latest === null ? "  —" : String(latest.score).padStart(3);
    const band = latest === null ? "unscanned" : bandOf(latest.score).label.padEnd(8);
    const findings = latest === null ? "" : latest.findings === 0 ? " · clean" : ` · ${latest.findings} open`;
    const when = latest === null ? "" : `  ${latest.createdAt.slice(0, 10)}`;
    const line = `  ${item.fullName.padEnd(width)}  ${scoreText}  ${band}${findings}${when}`;
    io.out(paint(io, latest?.score ?? null, line));
  }

  const first = repositories[0];
  if (first) {
    io.out("");
    io.out(`Inspect analytics: repo-doctor analytics ${first.fullName}`);
    io.out(`Dashboard report:  ${reportUrlFor(base, first.owner, first.name)}`);
  }

  return EXIT.ok;
}

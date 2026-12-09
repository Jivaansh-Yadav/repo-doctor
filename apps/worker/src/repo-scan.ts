/**
 * A whole-repository pass, run on demand.
 *
 * Everything else the Worker does is about a diff: a pull request appeared, a commit landed. That
 * leaves a hole in the product — installing the App on a repository that has not seen a push since
 * gives the dashboard nothing to show, and "no metrics" reads as "broken", not "not scanned yet".
 *
 * So this is the `manual` pass: read the default branch, run every rule over the tree, store the
 * score. It is the same `runPass` the pull request and push paths call, with an `fs` view instead
 * of a diff view, which is exactly how `repo-doctor scan` works on a developer's machine.
 */

import {
  countBySeverity,
  loadConfig,
  parseBaselineOrNull,
  runPass,
  type ReviewStats,
} from "@repo-doctor/core";
import { RULES } from "@repo-doctor/rules";
import { getFileAtRef, type GhClient } from "@repo-doctor/github";
import type { ReviewDeps } from "./review.js";
import { githubRepoView } from "./repo-view.js";
import { recordHealthIssue } from "./health-issue.js";
import type { ArchiveTree } from "./archive.js";
import { errorMessage, log } from "./log.js";

export interface ScanTarget {
  owner: string;
  repo: string;
  installationId: number;
  repositoryId: number;
  /** Files this pass may read; the Worker sized it from SCAN_SUBREQUEST_BUDGET. */
  readBudget?: number;
  /** Anything the caller already knows about the default branch, to save one request. */
  branch?: string;
  sha?: string;
  /**
   * The commit as one archive, so a scan is bounded by memory rather than by the Worker's subrequest
   * allowance. The queue supplies it; a caller without a token simply does not, and reads one file
   * at a time as before.
   */
  archive?: (ref: { owner: string; repo: string; sha: string }) => Promise<{ tree: ArchiveTree } | { error: string }>;
  /**
   * The dashboard page for this repository. The health issue links to it instead of repeating what
   * the report already renders.
   */
  reportUrl?: string;
}

export interface ScanOutcome {
  ok: boolean;
  branch: string;
  sha: string;
  score: number;
  conclusion: "success" | "failure" | "neutral";
  findings: number;
  filesReviewed: number;
  notes: string[];
  /** Set when the pass stopped early: the score covers part of the tree. */
  partial: { message: string } | null;
}

interface RepoPayload {
  id: number;
  default_branch: string;
  private: boolean;
}

interface RefPayload {
  object: { sha: string };
}

/** Read the default branch and its head commit. Two requests, both cheap, both cached by GitHub. */
async function resolveHead(
  client: GhClient,
  target: ScanTarget,
): Promise<{ branch: string; sha: string }> {
  let branch = target.branch;
  if (branch === undefined) {
    const repo = await client.request<RepoPayload>("GET /repos/{owner}/{repo}", {
      owner: target.owner,
      repo: target.repo,
    });
    branch = repo.data.default_branch;
  }

  if (target.sha !== undefined) return { branch, sha: target.sha };

  const ref = await client.request<RefPayload>("GET /repos/{owner}/{repo}/git/ref/{ref}", {
    owner: target.owner,
    repo: target.repo,
    ref: `heads/${branch}`,
  });
  return { branch, sha: ref.data.object.sha };
}

/**
 * Score the whole default branch and store it as a `manual` pass. Returns the outcome rather than
 * throwing, because a scan that could not finish still has to leave a note rather than silence.
 */
export async function scanRepository(deps: ReviewDeps, target: ScanTarget): Promise<ScanOutcome> {
  const startedAt = Date.now();
  const { branch, sha } = await resolveHead(deps.client, target);
  const headAt = Date.now();
  const notes: string[] = [];

  const archive = target.archive;
  const built = await githubRepoView(deps.client, {
    owner: target.owner,
    repo: target.repo,
    ref: sha,
    ...(target.readBudget !== undefined ? { readBudget: target.readBudget } : {}),
    ...(archive !== undefined ? { archive: () => archive({ owner: target.owner, repo: target.repo, sha }) } : {}),
  });
  const viewAt = Date.now();
  // Configuration comes from the scanned commit: a scan reports the repository as it is now.
  const parsed = await loadConfig((path) =>
    getFileAtRef(deps.client, { owner: target.owner, repo: target.repo, path, ref: sha }),
  );
  notes.push(...parsed.warnings);

  let baseline = null;
  try {
    const text = await getFileAtRef(deps.client, {
      owner: target.owner,
      repo: target.repo,
      path: parsed.config.baseline,
      ref: sha,
    });
    baseline = parseBaselineOrNull(text);
  } catch (error) {
    notes.push(`\`${parsed.config.baseline}\` could not be read: ${errorMessage(error)}`);
  }

  const suppressed = await deps.store.listIgnores(target.repositoryId).catch(() => [] as string[]);
  const now = deps.now;

  const run = await runPass({
    pass: "manual",
    view: built.view,
    config: parsed.config,
    rules: RULES,
    suppressed: new Set(suppressed),
    baseline,
    ...(now ? { now: () => new Date(now()) } : {}),
    clients: {
      ...(deps.llm ? { llm: deps.llm } : {}),
      ...(deps.osv ? { osv: deps.osv } : {}),
      ...(deps.registry ? { registry: deps.registry } : {}),
    },
  });

  // `built.notes` is read after the run: a rule that exhausts the read budget adds its note late.
  notes.push(...built.notes, ...run.notes);
  const all = run.findings;
  const stats: ReviewStats = {
    filesReviewed: built.stats.filesSelected,
    filesTotal: built.stats.filesTotal,
    notes,
  };

  await deps.store.saveReview({
    repositoryId: target.repositoryId,
    installationId: target.installationId,
    owner: target.owner,
    repo: target.repo,
    pullNumber: null,
    headSha: sha,
    pass: "manual",
    ref: `refs/heads/${branch}`,
    commitSha: sha,
    agentAuthored: false,
    score: run.score,
    conclusion: run.conclusion,
    counts: countBySeverity(all),
    findings: all.map((finding) => ({
      id: finding.id,
      rule: finding.ruleId,
      severity: finding.severity,
      path: finding.file,
      line: finding.line,
      title: finding.title,
    })),
    createdAt: new Date(now?.() ?? Date.now()).toISOString(),
  });

  // The scan is stored, so the score exists whatever happens next. The issue is the durable half: it
  // is the only place in the repository itself that says a scan ran and what it found.
  const truncationNote = notes.find(
    (note) => note.includes("subrequest budget") || note.includes("out of subrequests"),
  );
  // A partial pass still reports what it found — its findings are real even when its silence is not
  // evidence. It just cannot close the issue, which `partial` enforces in publishHealthIssue.
  const published = await recordHealthIssue(deps.client, {
    owner: target.owner,
    repo: target.repo,
    branch,
    sha,
    score: run.score,
    conclusion: run.conclusion,
    findings: all,
    notes,
    openIssue: parsed.config.passes.scheduled.openIssue,
    ...(truncationNote === undefined ? {} : { partial: true }),
    ...(now ? { now: () => now() } : {}),
    ...(target.reportUrl === undefined ? {} : { reportUrl: target.reportUrl }),
  });
  if (published.note !== null) notes.push(published.note);

  log("info", "manual scan stored", {
    repo: `${target.owner}/${target.repo}`,
    branch,
    sha,
    score: run.score,
    findings: all.length,
    files: stats.filesReviewed,
    notes: stats.notes.length,
    headMs: headAt - startedAt,
    viewMs: viewAt - headAt,
    passMs: Date.now() - viewAt,
    readCount: built.reads.count,
    readMs: built.reads.ms,
    archiveFiles: built.archive?.files ?? 0,
    totalMs: Date.now() - startedAt,
  });

  return {
    ok: true,
    branch,
    sha,
    score: run.score,
    conclusion: run.conclusion,
    findings: all.length,
    filesReviewed: stats.filesReviewed,
    notes,
    partial: truncationNote === undefined ? null : { message: truncationNote },
  };
}

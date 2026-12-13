/**
 * The Repo health issue, written by a hosted scan.
 *
 * The Action has always left one durable artefact behind: an issue that says what the score is, what
 * changed since the last pass and what to fix first. The App did not. A repository could be installed,
 * scanned from the dashboard, sit at 80/100 with two high findings, and its issue list stayed empty —
 * the only trace was a row in someone else's dashboard. This closes that gap with the same body the
 * Action writes, so the two surfaces produce one artefact rather than two formats.
 *
 * Deliberate choices:
 *
 * - One issue, found by its hidden marker, not by its title. The title carries the score, so it
 *   changes on every pass that moves the number.
 * - A clean scan closes the issue instead of leaving "100/100, nothing open" in the list forever.
 *   The next regression opens a fresh one, so the list reads as "things that are wrong right now".
 * - Never throws. A scan that failed because it could not file its own report has punished the
 *   repository for a permission the installer may not have granted.
 */

import {
  HEALTH_MARKER,
  parseHealthSnapshot,
  renderHealthReport,
  snapshotOf,
  type Finding,
} from "@repo-doctor/core";
import { ISSUE_LABEL, createIssue, updateIssue, type GhClient } from "@repo-doctor/github";
import type { Conclusion } from "./store.js";
import { errorMessage, log } from "./log.js";

export interface HealthIssueTarget {
  owner: string;
  repo: string;
  branch: string;
  sha: string;
  score: number;
  conclusion: Conclusion;
  findings: readonly Finding[];
  notes: readonly string[];
  /** Where a reader can see the full report. The issue links to it instead of repeating it. */
  reportUrl?: string;
  /** GitHub Actions run URL carrying the scan log, when the scan ran in Actions. */
  runUrl?: string;
  /** From `passes.scheduled.openIssue`: the same switch that governs the Action's report. */
  openIssue: boolean;
  /**
   * The pass did not cover the whole tree, so the score is a floor. It is still worth reporting —
   * the findings it did make are real — but it can never be the reason an issue is closed.
   */
  partial?: boolean;
  now?: () => number;
}

export type HealthIssueState = "opened" | "updated" | "resolved" | "skipped";

export interface HealthIssueOutcome {
  state: HealthIssueState;
  number: number | null;
  /** Why nothing was written, when the state is `skipped`. */
  reason?: string;
}

const LIST_ROUTE = "GET /repos/{owner}/{repo}/issues";

/**
 * The open `repo-doctor` issues, oldest first, or a thrown error when the list could not be read.
 *
 * `listIssuesByLabel` reads a failed list as "no issues", which here would open a second report on
 * top of the one it could not see — and two reports diverge on every later scan. So the status is
 * checked, and the caller turns the throw into a note.
 */
async function listHealthIssues(
  client: GhClient,
  target: HealthIssueTarget,
): Promise<Array<{ number: number; body: string }>> {
  const response = await client.request<unknown>(LIST_ROUTE, {
    owner: target.owner,
    repo: target.repo,
    labels: ISSUE_LABEL,
    state: "open",
    per_page: 100,
  });
  if (response.status !== 200 || !Array.isArray(response.data)) {
    throw new Error(`the issue list could not be read (HTTP ${response.status})`);
  }

  const issues: Array<{ number: number; body: string }> = [];
  for (const entry of response.data) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    // Pull requests share this endpoint; they are not ours to rewrite.
    if (record.pull_request !== undefined) continue;
    if (typeof record.number !== "number" || typeof record.body !== "string") continue;
    if (!record.body.includes(HEALTH_MARKER)) continue;
    issues.push({ number: record.number, body: record.body });
  }
  return issues.sort((a, b) => a.number - b.number);
}

/** A repository is clean when there is nothing to fix and the score is full. Both, not either. */
export function isClean(score: number, findings: readonly Finding[]): boolean {
  return findings.length === 0 && score >= 100;
}

/**
 * Write the report, or close it when the repository has nothing left to report.
 *
 * Returns what happened rather than throwing: the caller turns a failure into a note on the scan,
 * the way every other best-effort step in this Worker does.
 */
export async function publishHealthIssue(
  client: GhClient,
  target: HealthIssueTarget,
): Promise<HealthIssueOutcome> {
  if (!target.openIssue) {
    return { state: "skipped", number: null, reason: "passes.scheduled.openIssue is off" };
  }

  const nothingToFix = isClean(target.score, target.findings);
  // A partial pass closes nothing: "no findings in the part we read" is not "nothing to fix".
  const clean = nothingToFix && target.partial !== true;
  const [existing, ...duplicates] = await listHealthIssues(client, target);

  // A second copy would diverge forever, so the older one wins and the rest are closed. Same rule
  // the Action applies, and the reason the marker exists rather than a title match.
  for (const duplicate of duplicates) {
    await updateIssue(client, {
      owner: target.owner,
      repo: target.repo,
      issueNumber: duplicate.number,
      state: "closed",
    });
  }

  if (nothingToFix && existing === undefined) {
    return { state: "skipped", number: null, reason: "nothing to report" };
  }

  const previous = existing === undefined ? null : parseHealthSnapshot(existing.body);
  const at = new Date(target.now?.() ?? Date.now());
  const report = renderHealthReport({
    snapshot: snapshotOf({
      score: target.score,
      conclusion: target.conclusion,
      findings: target.findings,
      headSha: target.sha,
      at,
    }),
    findings: target.findings,
    previous,
    notes: target.notes,
    source: "the repo-doctor app on every scan of this repository",
    ...(target.reportUrl === undefined ? {} : { reportUrl: target.reportUrl }),
    ...(target.runUrl === undefined ? {} : { runUrl: target.runUrl }),
  });

  if (existing === undefined) {
    const number = await createIssue(client, {
      owner: target.owner,
      repo: target.repo,
      title: report.title,
      body: report.body,
      labels: [ISSUE_LABEL],
    });
    return { state: number === null ? "skipped" : "opened", number };
  }

  const written = await updateIssue(client, {
    owner: target.owner,
    repo: target.repo,
    issueNumber: existing.number,
    title: report.title,
    body: report.body,
    ...(clean ? { state: "closed" as const } : {}),
  });
  return { state: clean ? "resolved" : "updated", number: written ? existing.number : null };
}

/**
 * The scan's version of the above: publishes, turns anything that went wrong into a note the report
 * can show, and never fails the pass.
 */
export async function recordHealthIssue(
  client: GhClient,
  target: HealthIssueTarget,
): Promise<{ outcome: HealthIssueOutcome | null; note: string | null }> {
  try {
    const outcome = await publishHealthIssue(client, target);
    log("info", "health issue", {
      repo: `${target.owner}/${target.repo}`,
      state: outcome.state,
      issue: outcome.number,
      score: target.score,
    });
    return { outcome, note: null };
  } catch (error) {
    const message = errorMessage(error);
    log("warn", "health issue failed", { repo: `${target.owner}/${target.repo}`, error: message });
    return {
      outcome: null,
      note: `The health report issue could not be written — the App needs \`issues: write\` on this repository: ${message}`,
    };
  }
}

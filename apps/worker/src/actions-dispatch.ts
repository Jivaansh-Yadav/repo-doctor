/**
 * Dispatch whole-repository scans to the GitHub Actions runner workflow inside `repo-doctor`.
 *
 * Whole-repository scanning used to run inside the Cloudflare Worker queue consumer, where the
 * Workers free-plan subrequest limit truncated larger trees and logs lived only in ephemeral tail
 * output. Dispatching to `workflow_dispatch` moves both execution and durable log retention to
 * GitHub Actions.
 */

import { isSafeName } from "./api.js";
import type { Env } from "./env.js";
import type { ScanJob } from "./jobs.js";

export const DEFAULT_SCAN_RUNNER_REPO = "Jivaansh-Yadav/repo-doctor";
export const DEFAULT_SCAN_RUNNER_WORKFLOW = "scan-runner.yml";
export const DEFAULT_SCAN_RUNNER_REF = "main";

const WORKFLOW_FILE = /^[A-Za-z0-9._-]+\.(?:yml|yaml)$/;
const SAFE_REF = /^[A-Za-z0-9._/-]+$/;

export interface DispatchScanOptions {
  fetch?: typeof fetch;
}

export interface DispatchedScan {
  runnerRepo: string;
  workflow: string;
  ref: string;
}

export function parseRunnerRepo(raw: string): { owner: string; repo: string } {
  const trimmed = raw.trim();
  const parts = trimmed.split("/");
  if (parts.length !== 2) {
    throw new Error(`SCAN_RUNNER_REPO must be formatted as owner/repo (got "${trimmed}")`);
  }
  const [owner, repo] = parts as [string, string];
  if (!isSafeName(owner) || !isSafeName(repo)) {
    throw new Error(`SCAN_RUNNER_REPO contains unsafe characters: "${trimmed}"`);
  }
  return { owner, repo };
}

export async function dispatchScanWorkflow(
  env: Env,
  job: ScanJob,
  options: DispatchScanOptions = {},
): Promise<DispatchedScan> {
  if (!isSafeName(job.owner) || !isSafeName(job.repo)) {
    throw new Error(`refusing to dispatch scan for unsafe repository name: ${job.owner}/${job.repo}`);
  }

  const token = env.ACTIONS_DISPATCH_TOKEN?.trim() ?? "";
  if (token === "") {
    throw new Error(
      "ACTIONS_DISPATCH_TOKEN is not configured; cannot dispatch scan to GitHub Actions",
    );
  }

  const runnerRepoRaw = env.SCAN_RUNNER_REPO?.trim() || DEFAULT_SCAN_RUNNER_REPO;
  const runner = parseRunnerRepo(runnerRepoRaw);

  const workflow = env.SCAN_RUNNER_WORKFLOW?.trim() || DEFAULT_SCAN_RUNNER_WORKFLOW;
  if (!WORKFLOW_FILE.test(workflow)) {
    throw new Error(`SCAN_RUNNER_WORKFLOW must be a workflow filename (got "${workflow}")`);
  }

  const ref = env.SCAN_RUNNER_REF?.trim() || DEFAULT_SCAN_RUNNER_REF;
  if (!SAFE_REF.test(ref) || ref.includes("..")) {
    throw new Error(`SCAN_RUNNER_REF is not a valid git ref (got "${ref}")`);
  }

  const fetchImpl = options.fetch ?? fetch;
  const endpoint = `https://api.github.com/repos/${runner.owner}/${runner.repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "user-agent": "repo-doctor-worker",
      "x-github-api-version": "2022-11-28",
    },
    body: JSON.stringify({
      ref,
      inputs: {
        owner: job.owner,
        repo: job.repo,
        repository_id: String(job.repositoryId),
        installation_id: String(job.installationId),
        pass: "manual",
        requested_by: job.requestedBy ?? "",
      },
    }),
  });

  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 200);
    throw new Error(
      `GitHub Actions workflow_dispatch failed (HTTP ${response.status})${detail ? `: ${detail}` : ""}`,
    );
  }

  return { runnerRepo: `${runner.owner}/${runner.repo}`, workflow, ref };
}

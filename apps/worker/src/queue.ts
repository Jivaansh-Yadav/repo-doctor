/** Queue consumer: one job per review or command, with a bounded retry and a dead-letter queue. */

import { createLlmClient, createOsvClient, createRegistryClient } from "@repo-doctor/core";
import {
  createOctokitClient,
  getInstallationOctokit,
  getInstallationToken,
  withRetry,
  type GhClient,
} from "@repo-doctor/github";
import { fetchTreeArchive } from "./archive.js";
import { MAX_FILE_BYTES } from "./repo-view.js";
import { handleCommand } from "./commands.js";
import { readAppSetup, type Env } from "./env.js";
import type { QueueJob } from "./jobs.js";
import { errorMessage, log } from "./log.js";
import { meteredOsv, meteredRegistry, scanBudgetFrom } from "./budget.js";
import { clearScanStatus, recordPartialScan, recordScanFailure } from "./scan-status.js";
import { reviewPush } from "./commit-pass.js";
import { scanRepository, type ScanOutcome } from "./repo-scan.js";
import { explainFinding, reviewPullRequest, type ReviewDeps } from "./review.js";
import { createStore, type Store } from "./store.js";

export function buildDeps(env: Env, client: GhClient, store: Store): ReviewDeps {
  // One allowance for the whole invocation, split before any rule runs: see src/budget.ts.
  const budget = scanBudgetFrom(env.SCAN_SUBREQUEST_BUDGET);
  const llm = env.LLM_API_KEY
    ? createLlmClient({
        apiKey: env.LLM_API_KEY,
        model: env.LLM_MODEL ?? "gpt-4o-mini",
        ...(env.LLM_BASE_URL ? { baseUrl: env.LLM_BASE_URL } : {}),
      })
    : undefined;

  const osv = meteredOsv(
    createOsvClient(
      env.OSV_ENDPOINT ? { endpoint: env.OSV_ENDPOINT, timeoutMs: 8_000 } : { timeoutMs: 8_000 },
    ),
    budget,
  );

  const registry = meteredRegistry(
    createRegistryClient(
      env.NPM_ENDPOINT ? { endpoint: env.NPM_ENDPOINT, timeoutMs: 8_000 } : { timeoutMs: 8_000 },
    ),
    budget,
  );

  return {
    client,
    store,
    ...(llm ? { llm } : {}),
    osv,
    registry,
    ...(env.ANALYTICS ? { analytics: env.ANALYTICS } : {}),
  };
}

/** A scan asked for from the dashboard: score the default branch, store it as a `manual` pass. */
async function reviewScan(
  deps: ReviewDeps,
  job: QueueJob & { kind: "scan" },
  env: Env,
): Promise<ScanOutcome> {
  const reportUrl = reportUrlFor(env, job.owner, job.repo);
  return scanRepository(deps, {
    owner: job.owner,
    repo: job.repo,
    installationId: job.installationId,
    repositoryId: job.repositoryId,
    readBudget: scanBudgetFrom(env.SCAN_SUBREQUEST_BUDGET).reads,
    // The whole commit arrives as one request, so the read budget stops deciding how much of the
    // repository a score is about. An archive that cannot be fetched falls back to per-file reads.
    archive: async ({ owner, repo, sha }) => {
      const token = await getInstallationToken(readAppSetup(env), job.installationId);
      return fetchTreeArchive({
        owner,
        repo,
        sha,
        token,
        maxFileBytes: MAX_FILE_BYTES,
      });
    },
    ...(reportUrl === undefined ? {} : { reportUrl }),
  });
}

/**
 * Where a reader can see the report behind the issue. The dashboard routes on the hash, and the same
 * link answers for the sample estate, so there is one shape to remember.
 */
function reportUrlFor(env: Env, owner: string, repo: string): string | undefined {
  const origin = env.PUBLIC_ORIGIN ?? env.DASHBOARD_ORIGIN;
  if (origin === undefined) return undefined;
  return `${origin.replace(/\/$/, "")}/#/r/${owner}/${repo}`;
}

export async function handleQueue(batch: MessageBatch<QueueJob>, env: Env): Promise<void> {
  const store = createStore(env);
  // One line per delivery: on a hosted Worker this is the difference between "the scan is slow" and
  // "the consumer never ran", and the dashboard cannot tell them apart.
  log("info", "queue batch", {
    size: batch.messages.length,
    queue: batch.queue,
    kinds: batch.messages.map((message) => message.body?.kind ?? "review").join(","),
  });

  for (const message of batch.messages) {
    const job = message.body;
    try {
      const octokit = await getInstallationOctokit(readAppSetup(env), job.installationId);
      const client = withRetry(createOctokitClient(octokit));
      const deps = buildDeps(env, client, store);

      if (job.kind === "scan") {
        const outcome = await reviewScan(deps, job, env);
        if (outcome.partial === null) {
          await clearScanStatus(env, job.repositoryId);
        } else {
          await recordPartialScan(env, job.repositoryId, outcome.partial.message);
        }
      } else if (job.kind === "push") {
        await reviewPush(deps, job);
      } else if (job.command) {
        await handleCommand(
          {
            client,
            store,
            enqueue: async (next) => {
              await env.REVIEW_QUEUE.send(next);
            },
            explain: (id) => explainFinding(deps, job, id),
          },
          job,
        );
      } else {
        await reviewPullRequest(deps, job);
      }

      message.ack();
    } catch (error) {
      const attempts = message.attempts;
      log("error", "queue job failed", {
        repo: `${job.owner}/${job.repo}`,
        pr: job.kind === undefined ? job.pullNumber : undefined,
        ref: job.kind === "push" ? job.ref : undefined,
        trigger: job.kind === "push" ? "push" : job.kind === "scan" ? "scan" : job.trigger,
        delivery: job.kind === "scan" ? undefined : job.deliveryId,
        error: errorMessage(error),
        attempts,
      });

      if (job.kind === "scan") {
        // A scan is somebody waiting on a button, so the failure is recorded where they are already
        // looking instead of being retried into the dead-letter queue. Two attempts cover a GitHub
        // blip; past that the honest answer is "this scan failed, press it again", which is a state
        // the dashboard can show. Keeping the retry count low also keeps one unreadable repository
        // from filling the queue's error budget, which is what pauses a consumer.
        await recordScanFailure(env, job.repositoryId, errorMessage(error), attempts).catch(
          () => undefined,
        );
        if (attempts >= 2) {
          message.ack();
          continue;
        }
      }

      message.retry();
    }
  }
}

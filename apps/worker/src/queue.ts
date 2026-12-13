/** Queue consumer: one job per review or command, with a bounded retry and a dead-letter queue. */

import { createLlmClient, createOsvClient, createRegistryClient } from "@repo-doctor/core";
import {
  createOctokitClient,
  getInstallationOctokit,
  withRetry,
  type GhClient,
} from "@repo-doctor/github";
import { dispatchScanWorkflow, type DispatchedScan, type DispatchScanOptions } from "./actions-dispatch.js";
import { handleCommand } from "./commands.js";
import { readAppSetup, type Env } from "./env.js";
import type { QueueJob, ScanJob } from "./jobs.js";
import { errorMessage, log } from "./log.js";
import { meteredOsv, meteredRegistry, scanBudgetFrom } from "./budget.js";
import { recordScanFailure } from "./scan-status.js";
import { reviewPush } from "./commit-pass.js";
import { explainFinding, reviewPullRequest, type ReviewDeps } from "./review.js";
import { createStore, type Store } from "./store.js";
import { reportUrlFor } from "./urls.js";

export interface QueueOptions {
  /** Override Actions dispatch in tests. */
  dispatchScan?: (
    env: Env,
    job: ScanJob,
    options?: DispatchScanOptions,
  ) => Promise<DispatchedScan>;
}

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
    // One place decides where a report lives, so the comment, the check run and the issue agree.
    reportUrl: (owner: string, repo: string) => reportUrlFor(env, owner, repo),
  };
}

export async function handleQueue(
  batch: MessageBatch<QueueJob>,
  env: Env,
  options: QueueOptions = {},
): Promise<void> {
  const store = createStore(env);
  const dispatchScan = options.dispatchScan ?? dispatchScanWorkflow;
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
      if (job.kind === "scan") {
        // Whole-repository scans run in GitHub Actions of `repo-doctor` so there is no Cloudflare
        // subrequest cap and full scan logs + artifacts stay natively in GitHub Actions.
        const dispatched = await dispatchScan(env, job);
        log("info", "scan dispatched to github actions", {
          repo: `${job.owner}/${job.repo}`,
          runner: dispatched.runnerRepo,
          workflow: dispatched.workflow,
          ref: dispatched.ref,
          by: job.requestedBy,
        });
        message.ack();
        continue;
      }

      const octokit = await getInstallationOctokit(readAppSetup(env), job.installationId);
      const client = withRetry(createOctokitClient(octokit));
      const deps = buildDeps(env, client, store);

      if (job.kind === "push") {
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

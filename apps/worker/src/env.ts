import type { QueueJob } from "./jobs.js";
import type { AnalyticsSink } from "./metrics.js";

export interface Env {
  /** Secrets and vars from wrangler.toml plus `wrangler secret put`. */
  GITHUB_APP_ID: string;
  GITHUB_PRIVATE_KEY: string;
  GITHUB_WEBHOOK_SECRET: string;
  DEDUPE: KVNamespace;
  REVIEW_QUEUE: Queue<QueueJob>;
  /** Sessions, device codes and CLI tokens. Without it, sign-in is off and the site stays public. */
  AUTH?: KVNamespace;
  /** Review metadata, when there is no Supabase. See kv-store.ts. */
  DATA?: KVNamespace;
  /** HMAC key for the session cookie. Without it, no cookie can be trusted and nobody is signed in. */
  SESSION_SECRET?: string;
  /** The GitHub App's user-authorization credentials. Absent means sign-in falls back to a token. */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** The App's slug: what "Install" links to. */
  GITHUB_APP_SLUG?: string;
  /** Canonical origin, when it differs from the request's. Used for OAuth redirects. */
  PUBLIC_ORIGIN?: string;
  ENVIRONMENT?: string;
  /**
   * Subrequests one scan may spend, all of them: file reads, OSV and registry lookups together.
   * A Worker gets 50 per invocation on the free plan and 1,000 on the paid one; the default (40)
   * is the free-plan size, and spending more than the plan allows fails the scan outright.
   * See src/budget.ts.
   */
  SCAN_SUBREQUEST_BUDGET?: string;
  DASHBOARD_ORIGIN?: string;
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  LLM_BASE_URL?: string;
  OSV_ENDPOINT?: string;
  NPM_ENDPOINT?: string;
  /** Neon Postgres pooled connection string (preferred primary store over Supabase and KV). */
  DATABASE_URL?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_KEY?: string;
  /**
   * GitHub token with `actions: write` on `SCAN_RUNNER_REPO` used to dispatch whole-repo scans
   * to repo-doctor's GitHub Actions workflow instead of running them inside the Worker.
   */
  ACTIONS_DISPATCH_TOKEN?: string;
  /** Repository hosting the scan runner workflow, e.g. `Jivaansh-Yadav/repo-doctor`. */
  SCAN_RUNNER_REPO?: string;
  /** Workflow filename or id inside `SCAN_RUNNER_REPO`. Defaults to `scan-runner.yml`. */
  SCAN_RUNNER_WORKFLOW?: string;
  /** Branch or tag of `SCAN_RUNNER_REPO` to dispatch. Defaults to `main`. */
  SCAN_RUNNER_REF?: string;
  /** Shared bearer secret authenticating `POST /api/ingest/scan` callbacks from GitHub Actions. */
  INGEST_SECRET?: string;
  /** Optional Analytics Engine dataset; see wrangler.toml. */
  ANALYTICS?: AnalyticsSink;
  /** The dashboard build, served from this Worker when `[assets]` is configured. */
  ASSETS?: Fetcher;
}

export interface AppSetupConfig {
  appId: string;
  privateKey: string;
  webhookSecret: string;
}

/** Fail fast on a missing binding instead of throwing an opaque 500 mid-review. */
export function readAppSetup(env: Env): AppSetupConfig {
  const missing = (
    ["GITHUB_APP_ID", "GITHUB_PRIVATE_KEY", "GITHUB_WEBHOOK_SECRET"] as const
  ).filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(`missing required configuration: ${missing.join(", ")}`);
  }
  return {
    appId: env.GITHUB_APP_ID,
    privateKey: env.GITHUB_PRIVATE_KEY,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET,
  };
}

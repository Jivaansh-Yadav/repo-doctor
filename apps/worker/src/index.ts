/**
 * HTTP surface. `POST /webhook` verifies the HMAC over the raw body before anything else, then
 * dedupes by delivery id and enqueues. Nothing slow happens inside the 10-second webhook budget.
 */

import { Hono } from "hono";
import {
  createOctokitClient,
  getInstallationOctokit,
  hasWriteAccess,
  postIssueComment,
  type GhClient,
} from "@repo-doctor/github";
import { dispatchScanWorkflow } from "./actions-dispatch.js";
import { isSafeName, listRepositories, reportFor, summarizeRepository, REPORT_LIMIT } from "./api.js";
import { registerAuthRoutes, type AuthDeps } from "./auth-routes.js";
import { checkRateLimit } from "./commands.js";
import { readAppSetup, type Env } from "./env.js";
import { registerIngestRoutes } from "./ingest.js";
import type { QueueJob } from "./jobs.js";
import { errorMessage, log } from "./log.js";
import { forgetListing } from "./listing.js";
import { handleQueue } from "./queue.js";
import { readScanStatus } from "./scan-status.js";
import { createStore, fetchLatestMaps, type Store } from "./store.js";
import {
  createMemoryKv,
  createNeonKv,
  createNeonScanStatusStore,
  type ScanStatusStore,
} from "./neon-kv.js";
import { createNeonStore, createPgPool } from "./neon-store.js";
import { verifySignature } from "./verify.js";
import { decide } from "./webhook.js";

const VERSION = "0.7.0"; // x-release-please-version
const DELIVERY_TTL_SECONDS = 24 * 60 * 60;
/** GitHub's largest pull_request payloads are a few hundred KB; anything far past that is abuse. */
const MAX_WEBHOOK_BYTES = 10 * 1024 * 1024;

export interface AppDeps {
  /** Installation-scoped client. Injected so the webhook can be tested without a GitHub App. */
  getClient: (installationId: number) => Promise<GhClient>;
  /** Metadata store. Injected so the public API can be tested without Postgres. */
  getStore: (env: Env) => Store;
  /** Optional scan-run progress store (Neon Postgres `scan_runs`). */
  getScanStatus?: (env: Env) => ScanStatusStore | null;
  /** Sign-in. Injected so the auth routes can be tested without GitHub. */
  auth: AuthDeps;
}

async function defaultGetClient(env: Env, installationId: number): Promise<GhClient> {
  const octokit = await getInstallationOctokit(readAppSetup(env), installationId);
  return createOctokitClient(octokit);
}

export function createApp(overrides: Partial<AppDeps> = {}) {
  const app = new Hono<{ Bindings: Env }>();
  const getClient = overrides.getClient;
  const getStore = overrides.getStore ?? ((env: Env) => createStore(env));
  const getScanStatus = overrides.getScanStatus ?? (() => null);

  /** CORS is limited to the configured dashboard origin; there is no wildcard. */
  const cors = (c: { req: { header: (name: string) => string | undefined }; header: (name: string, value: string) => void }, env: Env) => {
    const allowed = env.DASHBOARD_ORIGIN?.trim();
    const origin = c.req.header("origin");
    if (!allowed || allowed === "*" || !origin) return;
    if (origin === allowed) {
      c.header("access-control-allow-origin", origin);
      c.header("vary", "origin");
      c.header("access-control-allow-methods", "GET, OPTIONS");
      c.header("access-control-allow-headers", "content-type");
    }
  };

  app.get("/healthz", (c) => c.json({ ok: true, version: VERSION }));

  registerAuthRoutes(app, { getStore, ...(overrides.auth ?? {}) });
  registerIngestRoutes(app, { getStore, getScanStatus });

  app.post("/webhook", async (c) => {
    // Refuse a huge body before it is buffered: this endpoint is public and unauthenticated until
    // the signature is checked, so the size check has to come first.
    const declared = Number(c.req.header("content-length") ?? Number.NaN);
    if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES) {
      log("warn", "rejected webhook", { reason: "too large", bytes: declared });
      return c.json({ error: "payload too large" }, 413);
    }

    const raw = await c.req.text();
    if (raw.length > MAX_WEBHOOK_BYTES) {
      log("warn", "rejected webhook", { reason: "too large", bytes: raw.length });
      return c.json({ error: "payload too large" }, 413);
    }

    const secret = c.env.GITHUB_WEBHOOK_SECRET ?? "";
    const signature = c.req.header("x-hub-signature-256") ?? null;

    if (!(await verifySignature(secret, raw, signature))) {
      log("warn", "rejected webhook", { reason: "signature", delivery: c.req.header("x-github-delivery") });
      return c.json({ error: "invalid signature" }, 401);
    }

    const event = c.req.header("x-github-event") ?? "";
    const delivery = c.req.header("x-github-delivery") ?? "";
    if (delivery === "") return c.json({ error: "missing X-GitHub-Delivery" }, 400);

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: "payload is not valid JSON" }, 400);
    }

    const decision = decide(event, payload, delivery);

    if (decision.kind === "ping") return c.json({ ok: true, pong: true });
    if (decision.kind === "ignored") {
      log("info", "webhook ignored", { event, reason: decision.reason, delivery });
      return c.json({ ok: true, ignored: decision.reason }, 202);
    }
    if (decision.kind === "invalid") {
      log("warn", "webhook payload rejected", { event, reason: decision.reason, delivery });
      return c.json({ error: decision.reason }, 400);
    }

    const dedupeKey = `delivery:${delivery}`;
    if ((await c.env.DEDUPE.get(dedupeKey)) !== null) {
      return c.json({ ok: true, duplicate: true }, 202);
    }

    if (decision.kind === "installation") {
      // The cached listing is what makes the dashboard open instantly; this event is the only thing
      // that can invalidate it, so it is handled here rather than waiting out the ten-minute window.
      if (c.env.AUTH !== undefined) await forgetListing(c.env.AUTH, decision.installationId);
      log("info", "installation changed", {
        installation: decision.installationId,
        action: decision.action,
        delivery,
      });
      return c.json({ ok: true, installation: decision.action }, 202);
    }

    if (decision.kind === "review") {
      await c.env.REVIEW_QUEUE.send(decision.job);
      await c.env.DEDUPE.put(dedupeKey, "1", { expirationTtl: DELIVERY_TTL_SECONDS });
      return c.json({ ok: true, queued: "review" }, 202);
    }

    if (decision.kind === "commit") {
      await c.env.REVIEW_QUEUE.send(decision.job);
      await c.env.DEDUPE.put(dedupeKey, "1", { expirationTtl: DELIVERY_TTL_SECONDS });
      return c.json({ ok: true, queued: "commit" }, 202);
    }

    // Commands and help replies are only for people who can already push to the repository.
    const { job } = decision;
    const actor = decision.kind === "command" ? decision.job.command?.actor : decision.actor;
    if (actor === undefined) return c.json({ ok: true, ignored: "no actor" }, 202);

    let allowed = false;
    try {
      const client = getClient ? await getClient(job.installationId) : await defaultGetClient(c.env, job.installationId);
      allowed = await hasWriteAccess(client, { owner: job.owner, repo: job.repo, username: actor });
    } catch (error) {
      log("error", "could not check command permissions", { error: errorMessage(error), actor });
      return c.json({ error: "permission check failed" }, 500);
    }

    if (!allowed) {
      log("info", "command refused", { actor, repo: `${job.owner}/${job.repo}`, reason: "no write access" });
      return c.json({ ok: true, ignored: "actor cannot write to this repository" }, 202);
    }

    const hourBucket = Math.floor(Date.now() / 3_600_000);
    if (!(await checkRateLimit(c.env.DEDUPE, `command:${actor}:${hourBucket}`, 20))) {
      log("warn", "command rate limited", { actor, repo: `${job.owner}/${job.repo}` });
      return c.json({ ok: true, ignored: "rate limited" }, 202);
    }

    if (decision.kind === "reply") {
      const client = getClient ? await getClient(job.installationId) : await defaultGetClient(c.env, job.installationId);
      await postIssueComment(client, {
        owner: job.owner,
        repo: job.repo,
        pullNumber: job.pullNumber,
        body: decision.body,
      });
      await c.env.DEDUPE.put(dedupeKey, "1", { expirationTtl: DELIVERY_TTL_SECONDS });
      return c.json({ ok: true, replied: true }, 202);
    }

    await c.env.REVIEW_QUEUE.send(decision.job);
    await c.env.DEDUPE.put(dedupeKey, "1", { expirationTtl: DELIVERY_TTL_SECONDS });
    return c.json({ ok: true, queued: "command" }, 202);
  });

  app.options("/api/public/*", (c) => {
    cors(c, c.env);
    return c.body(null, 204);
  });

  app.get("/api/public/repos", async (c) => {
    cors(c, c.env);
    const store = getStore(c.env);
    const repositories = (await store.listPublicRepositories()).filter(
      (repo) => repo.isPublic && !repo.isPrivate,
    );
    const bounded = repositories.slice(0, 100);
    const { latest, scans } = await fetchLatestMaps(store, bounded);
    c.header("cache-control", "public, max-age=60");
    return c.json({ repositories: listRepositories(bounded, latest, scans) });
  });

  app.get("/api/public/repos/search", async (c) => {
    cors(c, c.env);
    const rawQuery = (c.req.query("q") ?? "").trim().toLowerCase();
    const store = getStore(c.env);
    const publicRepos = (await store.listPublicRepositories()).filter(
      (repo) => repo.isPublic && !repo.isPrivate,
    );
    const matched =
      rawQuery === ""
        ? publicRepos
        : publicRepos.filter(
            (repo) =>
              repo.fullName.toLowerCase().includes(rawQuery) ||
              repo.name.toLowerCase().includes(rawQuery) ||
              repo.owner.toLowerCase().includes(rawQuery),
          );
    matched.sort((a, b) => {
      if (rawQuery !== "") {
        const aExact = a.fullName.toLowerCase() === rawQuery || a.name.toLowerCase() === rawQuery ? 0 : 1;
        const bExact = b.fullName.toLowerCase() === rawQuery || b.name.toLowerCase() === rawQuery ? 0 : 1;
        if (aExact !== bExact) return aExact - bExact;
        const aPrefix = a.name.toLowerCase().startsWith(rawQuery) || a.fullName.toLowerCase().startsWith(rawQuery) ? 0 : 1;
        const bPrefix = b.name.toLowerCase().startsWith(rawQuery) || b.fullName.toLowerCase().startsWith(rawQuery) ? 0 : 1;
        if (aPrefix !== bPrefix) return aPrefix - bPrefix;
      }
      return a.fullName.localeCompare(b.fullName);
    });
    const limited = matched.slice(0, 50);
    const { latest, scans } = await fetchLatestMaps(store, limited);
    c.header("cache-control", "public, max-age=30");
    return c.json({ query: rawQuery, repositories: listRepositories(limited, latest, scans) });
  });

  app.get("/api/public/repos/:owner/:repo/scan-status", async (c) => {
    cors(c, c.env);
    const owner = c.req.param("owner");
    const name = c.req.param("repo");
    if (!isSafeName(owner) || !isSafeName(name)) return c.json({ error: "not found" }, 404);

    const store = getStore(c.env);
    const repository = await store.findRepository(`${owner}/${name}`);
    if (repository === null || !repository.isPublic || repository.isPrivate) {
      return c.json({ error: "not found" }, 404);
    }

    const statusStore = getScanStatus(c.env);
    const tracked = statusStore ? await statusStore.latest(owner, name).catch(() => null) : null;
    if (tracked !== null) {
      c.header("cache-control", "no-store");
      return c.json({
        status: tracked.status,
        message: tracked.message,
        updatedAt: tracked.updatedAt,
        ...(tracked.runUrl ? { runUrl: tracked.runUrl } : {}),
      });
    }

    const kvStatus = await readScanStatus(c.env, repository.id).catch(() => null);
    if (kvStatus !== null) {
      c.header("cache-control", "no-store");
      return c.json({
        status: kvStatus.state,
        message: kvStatus.message,
        updatedAt: kvStatus.at,
        ...(kvStatus.runUrl ? { runUrl: kvStatus.runUrl } : {}),
      });
    }

    const latestScan = await store.getLatestScan(repository.id).catch(() => null);
    c.header("cache-control", "no-store");
    if (latestScan !== null) {
      return c.json({
        status: "completed",
        message: `Latest scan scored ${latestScan.score} on ${latestScan.ref}.`,
        updatedAt: latestScan.createdAt,
        ...(latestScan.runUrl ? { runUrl: latestScan.runUrl } : {}),
      });
    }

    return c.json({ status: "idle", message: "", updatedAt: null });
  });

  app.get("/api/public/repos/:owner/:repo", async (c) => {
    cors(c, c.env);
    const owner = c.req.param("owner");
    const name = c.req.param("repo");
    if (!isSafeName(owner) || !isSafeName(name)) return c.json({ error: "not found" }, 404);

    const store = getStore(c.env);
    const repository = await store.findRepository(`${owner}/${name}`);
    // Unknown and private repositories are indistinguishable from the outside.
    if (repository === null || !repository.isPublic || repository.isPrivate) {
      return c.json({ error: "not found" }, 404);
    }

    const reviews = await store.listReviews(repository.id, 30);
    c.header("cache-control", "public, max-age=60");
    return c.json(summarizeRepository(repository, reviews));
  });

  /** The full ledger for one repository: every stored review carries its commit and its findings. */
  app.get("/api/public/repos/:owner/:repo/report", async (c) => {
    cors(c, c.env);
    const owner = c.req.param("owner");
    const name = c.req.param("repo");
    if (!isSafeName(owner) || !isSafeName(name)) return c.json({ error: "not found" }, 404);

    const store = getStore(c.env);
    const repository = await store.findRepository(`${owner}/${name}`);
    // Unknown and private repositories are indistinguishable from the outside.
    if (repository === null || !repository.isPublic || repository.isPrivate) {
      return c.json({ error: "not found" }, 404);
    }

    const reviews = await store.listReviews(repository.id, REPORT_LIMIT);
    c.header("cache-control", "public, max-age=60");
    return c.json(reportFor(repository, reviews, new Date().toISOString()));
  });

  /**
   * The dashboard is a static build served from this same origin, so anything the API does not
   * answer is an asset request. `/api/`, `/webhook` and `/healthz` stay JSON: a typo in an API path
   * must not come back as `index.html` with a 200.
   */
  app.notFound((c) => {
    const path = new URL(c.req.url).pathname;
    const looksLikeApi = path.startsWith("/api/") || path === "/webhook" || path === "/healthz";
    const assets = c.env.ASSETS;
    const readable = c.req.method === "GET" || c.req.method === "HEAD";
    if (assets === undefined || looksLikeApi || !readable) {
      return c.json({ error: "not found" }, 404);
    }
    return assets.fetch(c.req.raw);
  });

  app.onError((error, c) => {
    log("error", "unhandled error", { path: new URL(c.req.url).pathname, error: errorMessage(error) });
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}

export const app = createApp();

/**
 * Fallback queue used inside Cloudflare Workers when `[[queues.producers]]` is not bound:
 * whole-repo scans dispatch straight to GitHub Actions (`scan-runner.yml`) and record live status
 * in Neon Postgres (`scan_runs`), while PR/commit/command jobs run inside `ctx.waitUntil`.
 */
function buildWorkerFallbackQueue(
  getEnv: () => Env,
  scanStatus: ScanStatusStore | null,
  ctx?: ExecutionContext,
): Queue<QueueJob> {
  const dispatch = async (job: QueueJob): Promise<void> => {
    const env = getEnv();
    if (job.kind === "scan") {
      await scanStatus
        ?.record({
          repositoryId: job.repositoryId,
          owner: job.owner,
          repo: job.repo,
          status: "queued",
          message: `Queued scan for ${job.owner}/${job.repo}.`,
          requestedBy: job.requestedBy ?? "system",
        })
        .catch(() => undefined);

      if ((env.ACTIONS_DISPATCH_TOKEN?.trim() ?? "") !== "") {
        try {
          await dispatchScanWorkflow(env, job);
          await scanStatus
            ?.record({
              repositoryId: job.repositoryId,
              owner: job.owner,
              repo: job.repo,
              status: "running",
              message: `Dispatched scan to GitHub Actions (${env.SCAN_RUNNER_REPO ?? "repo-doctor"}).`,
              requestedBy: job.requestedBy ?? "system",
            })
            .catch(() => undefined);
          return;
        } catch (error) {
          const msg = errorMessage(error);
          await scanStatus
            ?.record({
              repositoryId: job.repositoryId,
              owner: job.owner,
              repo: job.repo,
              status: "failed",
              message: `GitHub Actions dispatch failed: ${msg}`,
              requestedBy: job.requestedBy ?? "system",
            })
            .catch(() => undefined);
          log("error", "GitHub Actions scan dispatch failed", { error: msg });
          return;
        }
      }
    }

    const batch = {
      messages: [
        {
          id: `${job.kind}-${Date.now()}`,
          body: job,
          attempts: 1,
          ack() {},
          retry() {},
        },
      ],
    } as unknown as MessageBatch<QueueJob>;

    await handleQueue(batch, env);
  };

  const schedule = (job: QueueJob): void => {
    const promise = dispatch(job).catch((error) => {
      log("error", "worker background job failed", { kind: job.kind, error: errorMessage(error) });
    });
    if (ctx) {
      ctx.waitUntil(promise);
    }
  };

  return {
    async send(job: QueueJob): Promise<void> {
      schedule(job);
    },
    async sendBatch(messages: Iterable<{ body: QueueJob }>): Promise<void> {
      for (const item of messages) {
        schedule(item.body);
      }
    },
  } as unknown as Queue<QueueJob>;
}

/**
 * Cloudflare Worker entrypoint.
 *
 * When `DATABASE_URL` (Neon Postgres) is configured, creates a request-scoped `pg.Pool` so TCP
 * sockets are never shared across Worker requests (closed via `ctx.waitUntil(pool.end())`), and
 * automatically fills in `DEDUPE`, `AUTH` (when `SESSION_SECRET` is set), `scan_runs` status, and
 * GitHub Actions dispatch if Cloudflare KV / Queue bindings are omitted.
 */
export default {
  async fetch(request: Request, rawEnv: Env, ctx?: ExecutionContext): Promise<Response> {
    const dbUrl = rawEnv.DATABASE_URL?.trim() ?? "";
    const pool = dbUrl !== "" ? createPgPool(dbUrl, { max: 3 }) : null;
    const scanStatus = pool ? createNeonScanStatusStore(pool) : null;
    const store = pool ? createNeonStore({ connectionString: dbUrl, db: pool }) : undefined;

    const envHolder: { current?: Env } = {};
    const dedupeKv = rawEnv.DEDUPE ?? (pool ? createNeonKv(pool, "dedupe") : createMemoryKv());
    const authKv =
      rawEnv.AUTH ??
      ((rawEnv.SESSION_SECRET?.trim() ?? "") !== ""
        ? pool
          ? createNeonKv(pool, "auth")
          : createMemoryKv()
        : undefined);
    const reviewQueue =
      rawEnv.REVIEW_QUEUE ?? buildWorkerFallbackQueue(() => envHolder.current!, scanStatus, ctx);

    const env: Env = {
      ...rawEnv,
      DEDUPE: dedupeKv,
      REVIEW_QUEUE: reviewQueue,
      ...(authKv ? { AUTH: authKv } : {}),
    };
    envHolder.current = env;

    const runtimeApp =
      store !== undefined || scanStatus !== null
        ? createApp({
            ...(store !== undefined ? { getStore: () => store } : {}),
            ...(scanStatus !== null ? { getScanStatus: () => scanStatus } : {}),
          })
        : app;

    try {
      return await runtimeApp.fetch(request, env, ctx as Parameters<typeof runtimeApp.fetch>[2]);
    } finally {
      if (pool) {
        const cleanup = pool.end().catch(() => undefined);
        if (ctx) {
          ctx.waitUntil(cleanup);
        } else {
          await cleanup;
        }
      }
    }
  },
  queue: handleQueue,
};

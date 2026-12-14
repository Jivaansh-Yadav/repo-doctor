/**
 * Full-stack Node/Express server for repo-doctor backed by Neon Postgres and GitHub Actions.
 *
 * Replaces Cloudflare Workers completely:
 *  - Serves `/api/*`, `/webhook`, and `/healthz` via the Hono application wired directly to Neon
 *    Postgres (`repositories`, `reviews`, `ignores`, `kv_entries`, `scan_runs`).
 *  - Runs GitHub OAuth sign-in, CLI device login, private repository access, and scan dispatch
 *    natively in Node without Cloudflare KV or Cloudflare Queues.
 *  - Dispatches whole-repo scans directly to repo-doctor's GitHub Actions workflow (`scan-runner.yml`)
 *    and tracks live progress in `scan_runs`.
 *  - Serves the Vite dashboard in dev (with a WebSocket-free `/@vite/client` shim when HMR is off)
 *    or static `apps/dashboard/dist` in production on port 3000.
 */

import { config as loadEnv } from "dotenv";
import express from "express";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { dispatchScanWorkflow } from "./apps/worker/src/actions-dispatch.js";
import type { Env } from "./apps/worker/src/env.js";
import { createApp } from "./apps/worker/src/index.js";
import type { QueueJob } from "./apps/worker/src/jobs.js";
import {
  createMemoryKv,
  createMemoryScanStatusStore,
  createNeonKv,
  createNeonScanStatusStore,
  ensureAuthAndScanTables,
  type ScanStatusStore,
} from "./apps/worker/src/neon-kv.js";
import { createNeonStore, createPgPool } from "./apps/worker/src/neon-store.js";
import { handleQueue } from "./apps/worker/src/queue.js";
import { memoryStore, type Store } from "./apps/worker/src/store.js";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

const VERSION = "0.7.0";
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";
const ROUTE_SHELL = /^\/(?:r\/[^/]+\/[^/]+|portfolio|repositories|connect|cli)\/?$/;

/**
 * Clean no-WebSocket `/@vite/client` module used in dev when HMR is disabled.
 * Prevents Vite 6's `createWebSocketModuleRunnerTransport` from opening a failing WebSocket
 * behind Cloud Run / reverse-proxy previews while keeping CSS injection and module imports intact.
 */
const VITE_CLIENT_NO_WS_SHIM = `
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) {
  return url;
}
export class ErrorOverlay {}
export const overlayId = "vite-error-overlay";
`;

function logLine(level: "info" | "error", message: string): void {
  const stream = level === "error" ? process.stderr : process.stdout;
  stream.write(`${JSON.stringify({ level, message, time: new Date().toISOString() })}\n`);
}

interface ServerBacking {
  store: Store;
  dedupeKv: KVNamespace;
  authKv: KVNamespace | undefined;
  scanStatus: ScanStatusStore;
  hasNeon: boolean;
  authEnabled: boolean;
  checkDb: () => Promise<boolean>;
}

async function buildBacking(): Promise<ServerBacking> {
  const connectionString = process.env.DATABASE_URL?.trim() ?? "";
  const sessionSecret = process.env.SESSION_SECRET?.trim() ?? "";
  const authEnabled = sessionSecret !== "";

  if (connectionString !== "") {
    const pool = createPgPool(connectionString);
    await ensureAuthAndScanTables(pool).catch((error) => {
      logLine(
        "error",
        `ensureAuthAndScanTables warning: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    return {
      store: createNeonStore({ connectionString, db: pool }),
      dedupeKv: createNeonKv(pool, "dedupe"),
      authKv: authEnabled ? createNeonKv(pool, "auth") : undefined,
      scanStatus: createNeonScanStatusStore(pool),
      hasNeon: true,
      authEnabled,
      checkDb: async () => {
        const { rows } = await pool.query<{ ok: number }>("SELECT 1 AS ok");
        return rows[0]?.ok === 1;
      },
    };
  }

  return {
    store: memoryStore(),
    dedupeKv: createMemoryKv(),
    authKv: authEnabled ? createMemoryKv() : undefined,
    scanStatus: createMemoryScanStatusStore(),
    hasNeon: false,
    authEnabled,
    checkDb: async () => true,
  };
}

/**
 * Node-native job dispatcher replacing Cloudflare Queues:
 *  - Whole-repo scans dispatch straight to GitHub Actions (`scan-runner.yml`) when configured,
 *    recording live status transitions (`queued` -> `running` / `failed`) in Neon Postgres.
 *  - PR / commit / command jobs execute asynchronously through `handleQueue`.
 */
function buildNodeQueue(getEnv: () => Env, scanStatus: ScanStatusStore): Queue<QueueJob> {
  const dispatch = async (job: QueueJob): Promise<void> => {
    const env = getEnv();
    if (job.kind === "scan") {
      await scanStatus
        .record({
          repositoryId: job.repositoryId,
          owner: job.owner,
          repo: job.repo,
          status: "queued",
          message: `Queued scan for ${job.owner}/${job.repo}.`,
          requestedBy: job.requestedBy,
        })
        .catch(() => undefined);

      if ((env.ACTIONS_DISPATCH_TOKEN?.trim() ?? "") !== "") {
        try {
          await dispatchScanWorkflow(env, job);
          await scanStatus
            .record({
              repositoryId: job.repositoryId,
              owner: job.owner,
              repo: job.repo,
              status: "running",
              message: `Dispatched scan to GitHub Actions (${env.SCAN_RUNNER_REPO ?? "repo-doctor"}).`,
              requestedBy: job.requestedBy,
            })
            .catch(() => undefined);
          return;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          await scanStatus
            .record({
              repositoryId: job.repositoryId,
              owner: job.owner,
              repo: job.repo,
              status: "failed",
              message: `GitHub Actions dispatch failed: ${msg}`,
              requestedBy: job.requestedBy,
            })
            .catch(() => undefined);
          logLine("error", `GitHub Actions scan dispatch failed: ${msg}`);
          return;
        }
      }
    }

    // Fallback: process asynchronously via handleQueue in Node.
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

    void handleQueue(batch, env).catch((error) => {
      logLine(
        "error",
        `background job failed (${job.kind}): ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  };

  return {
    async send(job: QueueJob): Promise<void> {
      void dispatch(job);
    },
    async sendBatch(messages: Iterable<{ body: QueueJob }>): Promise<void> {
      for (const item of messages) {
        void dispatch(item.body);
      }
    },
  } as unknown as Queue<QueueJob>;
}

function buildRuntimeEnv(backing: ServerBacking): Env {
  const holder: { current?: Env } = {};
  const queue = buildNodeQueue(() => holder.current!, backing.scanStatus);

  const env: Env = {
    GITHUB_APP_ID: process.env.GITHUB_APP_ID ?? "",
    GITHUB_PRIVATE_KEY: process.env.GITHUB_PRIVATE_KEY ?? "",
    GITHUB_WEBHOOK_SECRET: process.env.GITHUB_WEBHOOK_SECRET ?? "",
    DEDUPE: backing.dedupeKv,
    REVIEW_QUEUE: queue,
    ...(backing.authKv ? { AUTH: backing.authKv } : {}),
    ...(process.env.SESSION_SECRET ? { SESSION_SECRET: process.env.SESSION_SECRET } : {}),
    ...(process.env.GITHUB_CLIENT_ID ? { GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID } : {}),
    ...(process.env.GITHUB_CLIENT_SECRET ? { GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET } : {}),
    ...(process.env.GITHUB_APP_SLUG ? { GITHUB_APP_SLUG: process.env.GITHUB_APP_SLUG } : {}),
    ...(process.env.PUBLIC_ORIGIN ? { PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN } : {}),
    ...(process.env.DASHBOARD_ORIGIN ? { DASHBOARD_ORIGIN: process.env.DASHBOARD_ORIGIN } : {}),
    ...(process.env.DATABASE_URL ? { DATABASE_URL: process.env.DATABASE_URL } : {}),
    ...(process.env.ACTIONS_DISPATCH_TOKEN ? { ACTIONS_DISPATCH_TOKEN: process.env.ACTIONS_DISPATCH_TOKEN } : {}),
    ...(process.env.SCAN_RUNNER_REPO ? { SCAN_RUNNER_REPO: process.env.SCAN_RUNNER_REPO } : {}),
    ...(process.env.SCAN_RUNNER_WORKFLOW ? { SCAN_RUNNER_WORKFLOW: process.env.SCAN_RUNNER_WORKFLOW } : {}),
    ...(process.env.SCAN_RUNNER_REF ? { SCAN_RUNNER_REF: process.env.SCAN_RUNNER_REF } : {}),
    ...(process.env.INGEST_SECRET ? { INGEST_SECRET: process.env.INGEST_SECRET } : {}),
    ...(process.env.LLM_API_KEY ? { LLM_API_KEY: process.env.LLM_API_KEY } : {}),
    ...(process.env.LLM_MODEL ? { LLM_MODEL: process.env.LLM_MODEL } : {}),
    ...(process.env.LLM_BASE_URL ? { LLM_BASE_URL: process.env.LLM_BASE_URL } : {}),
    ...(process.env.OSV_ENDPOINT ? { OSV_ENDPOINT: process.env.OSV_ENDPOINT } : {}),
    ...(process.env.NPM_ENDPOINT ? { NPM_ENDPOINT: process.env.NPM_ENDPOINT } : {}),
    ...(process.env.SCAN_SUBREQUEST_BUDGET ? { SCAN_SUBREQUEST_BUDGET: process.env.SCAN_SUBREQUEST_BUDGET } : {}),
    ENVIRONMENT: IS_PROD ? "production" : "development",
  };
  holder.current = env;
  return env;
}

/** Bridge an Express request directly to the Web Fetch Hono app, preserving cookies and raw bodies. */
async function bridgeToHono(
  honoApp: ReturnType<typeof createApp>,
  env: Env,
  req: express.Request,
  res: express.Response,
): Promise<void> {
  const proto = req.protocol || "http";
  const host = req.get("host") || `localhost:${PORT}`;
  const url = `${proto}://${host}${req.originalUrl}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const rawBody = Buffer.isBuffer(req.body) ? req.body : undefined;
  const webRequest = new Request(url, {
    method: req.method,
    headers,
    ...(hasBody && rawBody !== undefined ? { body: new Uint8Array(rawBody) } : {}),
  });

  const webResponse = await honoApp.fetch(webRequest, env);
  res.status(webResponse.status);

  const setCookies =
    typeof (webResponse.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie === "function"
      ? (webResponse.headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
      : [];
  if (setCookies.length > 0) {
    res.setHeader("set-cookie", setCookies);
  }
  webResponse.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") return;
    res.setHeader(key, value);
  });

  const payload = Buffer.from(await webResponse.arrayBuffer());
  res.end(payload);
}

async function start(): Promise<void> {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  const backing = await buildBacking();
  const runtimeEnv = buildRuntimeEnv(backing);
  const apiApp = createApp({
    getStore: () => backing.store,
    getScanStatus: () => backing.scanStatus,
  });

  app.get("/healthz", async (_req, res) => {
    try {
      const dbOk = await backing.checkDb();
      if (!dbOk) {
        res.status(503).json({
          ok: false,
          version: VERSION,
          database: backing.hasNeon ? "neon" : "memory",
          authEnabled: backing.authEnabled,
        });
        return;
      }
      res.json({
        ok: true,
        version: VERSION,
        database: backing.hasNeon ? "neon" : "memory",
        authEnabled: backing.authEnabled,
      });
    } catch {
      res.status(503).json({
        ok: false,
        version: VERSION,
        database: "neon",
        authEnabled: backing.authEnabled,
      });
    }
  });

  // Preserve raw bytes for webhook HMAC verification and forward all `/api/*` + `/webhook` traffic to Hono.
  const rawBodyParser = express.raw({ type: () => true, limit: "10mb" });
  const handleApi: express.RequestHandler = (req, res, next) => {
    bridgeToHono(apiApp, runtimeEnv, req, res).catch(next);
  };
  app.all("/webhook", rawBodyParser, handleApi);
  app.all("/api", rawBodyParser, handleApi);
  app.all("/api/{*splat}", rawBodyParser, handleApi);

  if (IS_PROD) {
    const distDir = resolve(process.cwd(), "apps", "dashboard", "dist");
    app.use(express.static(distDir));
    app.get(/.*/, (_req, res) => {
      const indexFile = resolve(distDir, "index.html");
      if (existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(503).send("Dashboard build not found. Run `npm run build` first.");
      }
    });
  } else {
    const dashboardRequire = createRequire(resolve(process.cwd(), "apps", "dashboard", "package.json"));
    const viteEntry = pathToFileURL(dashboardRequire.resolve("vite")).href;
    const { createServer } = (await import(viteEntry)) as {
      createServer: (config: Record<string, unknown>) => Promise<{ middlewares: express.RequestHandler }>;
    };
    const vite = await createServer({
      root: resolve(process.cwd(), "apps", "dashboard"),
      configFile: resolve(process.cwd(), "apps", "dashboard", "vite.config.ts"),
      server: { middlewareMode: true, hmr: false, ws: false, proxy: undefined },
      appType: "spa",
    });

    // Serve the WebSocket-free `/@vite/client` shim so Vite 6 never opens a failing WebSocket.
    app.get("/@vite/client", (_req, res) => {
      res.type("application/javascript").setHeader("cache-control", "no-store").send(VITE_CLIENT_NO_WS_SHIM);
    });

    app.use((req, _res, next) => {
      const path = (req.url ?? "").split("?")[0] ?? "";
      if (ROUTE_SHELL.test(path)) req.url = "/index.html";
      next();
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, "0.0.0.0", () => {
    logLine(
      "info",
      `repo-doctor v${VERSION} listening on http://0.0.0.0:${PORT} (db=${backing.hasNeon ? "neon" : "memory"}, auth=${backing.authEnabled ? "on" : "off"}, mode=${IS_PROD ? "prod" : "dev"})`,
    );
  });
}

start().catch((error) => {
  logLine("error", `server failed to start: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

/**
 * Full-stack local & production server for repo-doctor backed directly by Neon Postgres.
 *
 * Serves the public dashboard API (`/api/public/*`, `/api/ingest/scan`, `/healthz`) directly from
 * PostgreSQL via standard `pg` (`createPgPool` / `createNeonStore`), and mounts Vite middleware in
 * dev (or static `apps/dashboard/dist` in production) on port 3000.
 */

import { config as loadEnv } from "dotenv";
import express from "express";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  REPORT_LIMIT,
  isSafeName,
  listRepositories,
  reportFor,
  summarizeRepository,
} from "./apps/worker/src/api.js";
import { ingestScanSchema, verifyBearerSecret } from "./apps/worker/src/ingest.js";
import { createNeonStore, createPgPool } from "./apps/worker/src/neon-store.js";
import { memoryStore, type Store, type StoredReview } from "./apps/worker/src/store.js";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

const VERSION = "0.6.0";
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";
const ROUTE_SHELL = /^\/(?:r\/[^/]+\/[^/]+|repositories|connect|cli)\/?$/;

function buildStore(): { store: Store; hasNeon: boolean; checkDb: () => Promise<boolean> } {
  const connectionString = process.env.DATABASE_URL?.trim() ?? "";
  if (connectionString !== "") {
    const pool = createPgPool(connectionString);
    return {
      store: createNeonStore({ connectionString, db: pool }),
      hasNeon: true,
      checkDb: async () => {
        const { rows } = await pool.query<{ ok: number }>("SELECT 1 AS ok");
        return rows[0]?.ok === 1;
      },
    };
  }
  return {
    store: memoryStore(),
    hasNeon: false,
    checkDb: async () => true,
  };
}

function logLine(level: "info" | "error", message: string): void {
  const stream = level === "error" ? process.stderr : process.stdout;
  stream.write(`${JSON.stringify({ level, message, time: new Date().toISOString() })}\n`);
}

async function start(): Promise<void> {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));

  const { store, hasNeon, checkDb } = buildStore();

  app.get("/healthz", async (_req, res) => {
    try {
      const dbOk = await checkDb();
      if (!dbOk) {
        res.status(503).json({ ok: false, version: VERSION, database: hasNeon ? "neon" : "memory" });
        return;
      }
      res.json({ ok: true, version: VERSION, database: hasNeon ? "neon" : "memory" });
    } catch {
      res.status(503).json({ ok: false, version: VERSION, database: "neon" });
    }
  });

  app.get("/api/auth/config", (_req, res) => {
    const slug = process.env.GITHUB_APP_SLUG?.trim() || "repo-doctor-app";
    res.setHeader("cache-control", "public, max-age=300");
    res.json({
      oauth: false,
      appSlug: slug,
      installUrl: `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`,
    });
  });

  app.get("/api/me", (_req, res) => {
    res.status(501).json({ error: "sign-in is not configured on this local server" });
  });

  app.get("/api/me/repos/:owner/:repo", (_req, res) => {
    res.status(401).json({ error: "sign in with the repository owner's GitHub account to view private repositories" });
  });

  app.get("/api/me/repos/:owner/:repo/report", (_req, res) => {
    res.status(401).json({ error: "sign in with the repository owner's GitHub account to view private repositories" });
  });

  app.get("/api/public/repos", async (_req, res) => {
    try {
      const repositories = (await store.listPublicRepositories()).filter(
        (repo) => repo.isPublic && !repo.isPrivate,
      );
      const bounded = repositories.slice(0, 100);
      const [latestEntries, scanEntries] = await Promise.all([
        Promise.all(
          bounded.map(
            async (repo) => [repo.id, await store.getLatestReview(repo.id)] as const,
          ),
        ),
        Promise.all(
          bounded.map(
            async (repo) => [repo.id, await store.getLatestScan(repo.id)] as const,
          ),
        ),
      ]);
      res.setHeader("cache-control", "public, max-age=30");
      res.json({
        repositories: listRepositories(
          repositories,
          new Map(latestEntries),
          new Map(scanEntries),
        ),
      });
    } catch (error) {
      logLine("error", `list public repos failed: ${error instanceof Error ? error.message : String(error)}`);
      res.status(500).json({ error: "failed to read repositories" });
    }
  });

  app.get("/api/public/repos/search", async (req, res) => {
    try {
      const rawQuery = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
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
          const aPrefix =
            a.name.toLowerCase().startsWith(rawQuery) || a.fullName.toLowerCase().startsWith(rawQuery) ? 0 : 1;
          const bPrefix =
            b.name.toLowerCase().startsWith(rawQuery) || b.fullName.toLowerCase().startsWith(rawQuery) ? 0 : 1;
          if (aPrefix !== bPrefix) return aPrefix - bPrefix;
        }
        return a.fullName.localeCompare(b.fullName);
      });
      const limited = matched.slice(0, 50);
      const [latestEntries, scanEntries] = await Promise.all([
        Promise.all(
          limited.map(
            async (repo) => [repo.id, await store.getLatestReview(repo.id)] as const,
          ),
        ),
        Promise.all(
          limited.map(
            async (repo) => [repo.id, await store.getLatestScan(repo.id)] as const,
          ),
        ),
      ]);
      res.setHeader("cache-control", "public, max-age=30");
      res.json({
        query: rawQuery,
        repositories: listRepositories(limited, new Map(latestEntries), new Map(scanEntries)),
      });
    } catch (error) {
      logLine("error", `search public repos failed: ${error instanceof Error ? error.message : String(error)}`);
      res.status(500).json({ error: "failed to search repositories" });
    }
  });

  app.get("/api/public/repos/:owner/:repo", async (req, res) => {
    const owner = req.params.owner ?? "";
    const name = req.params.repo ?? "";
    if (!isSafeName(owner) || !isSafeName(name)) {
      res.status(404).json({ error: "not found" });
      return;
    }

    try {
      const repository = await store.findRepository(`${owner}/${name}`);
      if (repository === null || !repository.isPublic || repository.isPrivate) {
        res.status(404).json({ error: "not found" });
        return;
      }
      const reviews = await store.listReviews(repository.id, 30);
      res.setHeader("cache-control", "public, max-age=30");
      res.json(summarizeRepository(repository, reviews));
    } catch (error) {
      logLine("error", `summary failed: ${error instanceof Error ? error.message : String(error)}`);
      res.status(500).json({ error: "failed to read repository summary" });
    }
  });

  app.get("/api/public/repos/:owner/:repo/report", async (req, res) => {
    const owner = req.params.owner ?? "";
    const name = req.params.repo ?? "";
    if (!isSafeName(owner) || !isSafeName(name)) {
      res.status(404).json({ error: "not found" });
      return;
    }

    try {
      const repository = await store.findRepository(`${owner}/${name}`);
      if (repository === null || !repository.isPublic || repository.isPrivate) {
        res.status(404).json({ error: "not found" });
        return;
      }
      const reviews = await store.listReviews(repository.id, REPORT_LIMIT);
      res.setHeader("cache-control", "public, max-age=30");
      res.json(reportFor(repository, reviews, new Date().toISOString()));
    } catch (error) {
      logLine("error", `report failed: ${error instanceof Error ? error.message : String(error)}`);
      res.status(500).json({ error: "failed to read repository report" });
    }
  });

  app.post("/api/ingest/scan", async (req, res) => {
    const secret = process.env.INGEST_SECRET?.trim() ?? "";
    if (secret === "") {
      res.status(501).json({ error: "scan ingest is not configured" });
      return;
    }

    const authorized = await verifyBearerSecret(secret, req.header("authorization"));
    if (!authorized) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }

    const parsed = ingestScanSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid scan ingest payload" });
      return;
    }

    const data = parsed.data;
    if (data.status === "failed") {
      res.json({ ok: true, status: "failed" });
      return;
    }

    try {
      const fullName = `${data.owner}/${data.repo}`;
      const existing = await store.findRepository(fullName).catch(() => null);
      const isPrivate = data.isPrivate ?? existing?.isPrivate ?? false;

      await store.upsertRepository({
        id: data.repositoryId,
        owner: data.owner,
        name: data.repo,
        fullName,
        installationId: data.installationId,
        isPrivate,
        isPublic: !isPrivate,
      });

      const review: StoredReview = {
        repositoryId: data.repositoryId,
        installationId: data.installationId,
        owner: data.owner,
        repo: data.repo,
        pullNumber: null,
        headSha: data.commitSha,
        pass: data.pass,
        ref: data.ref,
        commitSha: data.commitSha,
        agentAuthored: false,
        score: Math.round(data.score),
        conclusion: data.conclusion,
        counts: data.counts,
        findings: data.findings,
        createdAt: data.createdAt ?? new Date().toISOString(),
        ...(data.runUrl === undefined ? {} : { runUrl: data.runUrl }),
      };

      await store.saveReview(review);
      res.json({ ok: true, status: "completed", score: review.score, findings: data.findings.length });
    } catch (error) {
      logLine("error", `ingest failed: ${error instanceof Error ? error.message : String(error)}`);
      res.status(500).json({ error: "failed to store scan" });
    }
  });

  // Never serve HTML for unknown API endpoints.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "not found" });
  });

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
      server: { middlewareMode: true, hmr: false, proxy: undefined },
      appType: "spa",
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
      `repo-doctor server listening on http://0.0.0.0:${PORT} (db=${hasNeon ? "neon" : "memory"}, mode=${IS_PROD ? "prod" : "dev"})`,
    );
  });
}

start().catch((error) => {
  logLine("error", `server failed to start: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

/**
 * Neon Postgres key-value store & live scan-run status store.
 *
 * Implements the `KVNamespace` contract over the `kv_entries` table in PostgreSQL (and provides an
 * in-memory fallback when no database URL is set), removing all runtime dependence on Cloudflare KV.
 * Every query is strictly parameterized with `$1, $2, ...` placeholders.
 */

import type { PgExecutor } from "./neon-store.js";

export type ScanRunState = "queued" | "running" | "completed" | "partial" | "failed";

export interface ScanRunStatus {
  owner: string;
  repo: string;
  repositoryId: number | null;
  status: ScanRunState;
  message: string;
  runUrl?: string;
  requestedBy: string;
  updatedAt: string;
}

export interface ScanStatusStore {
  record(entry: Omit<ScanRunStatus, "updatedAt"> & { updatedAt?: string }): Promise<void>;
  latest(owner: string, repo: string): Promise<ScanRunStatus | null>;
}

/**
 * Ensure the `kv_entries` and `scan_runs` tables exist. Safe to call on server startup.
 */
export async function ensureAuthAndScanTables(db: PgExecutor): Promise<void> {
  await db.query(
    `CREATE TABLE IF NOT EXISTS kv_entries (
      namespace TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      expires_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (namespace, key)
    )`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS kv_entries_expires_idx
      ON kv_entries (namespace, expires_at)
      WHERE expires_at IS NOT NULL`,
  );
  await db.query(
    `CREATE TABLE IF NOT EXISTS scan_runs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      repository_id BIGINT,
      owner TEXT NOT NULL,
      repo TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'partial', 'failed')),
      message TEXT NOT NULL DEFAULT '',
      run_url TEXT,
      requested_by TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS scan_runs_repo_updated_idx
      ON scan_runs (LOWER(owner), LOWER(repo), updated_at DESC)`,
  );
}

/**
 * PostgreSQL-backed KV namespace using `kv_entries`. Supports TTL expiration (`expirationTtl`) and
 * prefix listing with zero Cloudflare dependencies.
 */
export function createNeonKv(db: PgExecutor, namespace: string): KVNamespace {
  return {
    async get(key: string): Promise<string | null> {
      const { rows } = await db.query<{ value: string }>(
        `SELECT value
         FROM kv_entries
         WHERE namespace = $1
           AND key = $2
           AND (expires_at IS NULL OR expires_at > NOW())
         LIMIT 1`,
        [namespace, key],
      );
      return rows[0]?.value ?? null;
    },

    async put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream, options?: { expirationTtl?: number }): Promise<void> {
      const text = typeof value === "string" ? value : String(value);
      const ttlSeconds =
        options?.expirationTtl !== undefined && Number.isFinite(options.expirationTtl) && options.expirationTtl > 0
          ? Math.trunc(options.expirationTtl)
          : null;
      const expiresAt = ttlSeconds === null ? null : new Date(Date.now() + ttlSeconds * 1000).toISOString();

      await db.query(
        `INSERT INTO kv_entries (namespace, key, value, expires_at, updated_at)
         VALUES ($1, $2, $3, $4::timestamptz, NOW())
         ON CONFLICT (namespace, key)
         DO UPDATE SET
           value = EXCLUDED.value,
           expires_at = EXCLUDED.expires_at,
           updated_at = NOW()`,
        [namespace, key, text, expiresAt],
      );
    },

    async delete(key: string): Promise<void> {
      await db.query(
        `DELETE FROM kv_entries
         WHERE namespace = $1 AND key = $2`,
        [namespace, key],
      );
    },

    async list(options?: { prefix?: string | null; limit?: number }): Promise<{
      keys: Array<{ name: string }>;
      list_complete: boolean;
      cacheStatus: string | null;
    }> {
      const prefix = options?.prefix ?? "";
      const limit = Math.max(1, Math.min(Math.trunc(options?.limit ?? 1000), 1000));
      const { rows } = await db.query<{ key: string }>(
        `SELECT key
         FROM kv_entries
         WHERE namespace = $1
           AND key LIKE $2
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY key ASC
         LIMIT $3`,
        [namespace, `${prefix.replace(/[%_\\]/g, "\\$&")}%`, limit],
      );
      return {
        keys: rows.map((row) => ({ name: row.key })),
        list_complete: rows.length < limit,
        cacheStatus: null,
      };
    },
  };
}

/** In-memory KV fallback for local development without a database connection. */
export function createMemoryKv(): KVNamespace {
  const entries = new Map<string, { value: string; expiresAt: number | null }>();
  const isAlive = (item: { expiresAt: number | null }) =>
    item.expiresAt === null || item.expiresAt > Date.now();

  return {
    async get(key: string): Promise<string | null> {
      const entry = entries.get(key);
      if (!entry) return null;
      if (!isAlive(entry)) {
        entries.delete(key);
        return null;
      }
      return entry.value;
    },
    async put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream, options?: { expirationTtl?: number }): Promise<void> {
      const text = typeof value === "string" ? value : String(value);
      const expiresAt =
        options?.expirationTtl !== undefined && options.expirationTtl > 0
          ? Date.now() + options.expirationTtl * 1000
          : null;
      entries.set(key, { value: text, expiresAt });
    },
    async delete(key: string): Promise<void> {
      entries.delete(key);
    },
    async list(options?: { prefix?: string | null; limit?: number }) {
      const prefix = options?.prefix ?? "";
      const limit = options?.limit ?? 1000;
      const keys: Array<{ name: string }> = [];
      for (const [k, v] of entries.entries()) {
        if (!isAlive(v)) {
          entries.delete(k);
          continue;
        }
        if (k.startsWith(prefix)) keys.push({ name: k });
        if (keys.length >= limit) break;
      }
      return { keys, list_complete: true, cacheStatus: null };
    },
  };
}

export function createNeonScanStatusStore(db: PgExecutor): ScanStatusStore {
  return {
    async record(entry): Promise<void> {
      const updatedAt = entry.updatedAt ?? new Date().toISOString();
      await db.query(
        `INSERT INTO scan_runs (repository_id, owner, repo, status, message, run_url, requested_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)`,
        [
          entry.repositoryId,
          entry.owner,
          entry.repo,
          entry.status,
          entry.message,
          entry.runUrl ?? null,
          entry.requestedBy,
          updatedAt,
        ],
      );
    },

    async latest(owner: string, repo: string): Promise<ScanRunStatus | null> {
      const { rows } = await db.query<{
        repository_id: string | number | null;
        owner: string;
        repo: string;
        status: ScanRunState;
        message: string;
        run_url: string | null;
        requested_by: string;
        updated_at: string | Date;
      }>(
        `SELECT repository_id, owner, repo, status, message, run_url, requested_by, updated_at
         FROM scan_runs
         WHERE LOWER(owner) = LOWER($1) AND LOWER(repo) = LOWER($2)
         ORDER BY updated_at DESC
         LIMIT 1`,
        [owner, repo],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        repositoryId: row.repository_id === null ? null : Number(row.repository_id),
        owner: row.owner,
        repo: row.repo,
        status: row.status,
        message: row.message,
        ...(row.run_url ? { runUrl: row.run_url } : {}),
        requestedBy: row.requested_by,
        updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : new Date(row.updated_at).toISOString(),
      };
    },
  };
}

export function createMemoryScanStatusStore(): ScanStatusStore {
  const byRepo = new Map<string, ScanRunStatus>();
  return {
    async record(entry): Promise<void> {
      const key = `${entry.owner}/${entry.repo}`.toLowerCase();
      byRepo.set(key, {
        ...entry,
        updatedAt: entry.updatedAt ?? new Date().toISOString(),
      });
    },
    async latest(owner: string, repo: string): Promise<ScanRunStatus | null> {
      return byRepo.get(`${owner}/${repo}`.toLowerCase()) ?? null;
    },
  };
}

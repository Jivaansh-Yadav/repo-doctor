/**
 * PostgreSQL store for Neon Postgres powered by the standard `pg` driver (`node-postgres`).
 *
 * Connects directly via a standard `postgresql://` `DATABASE_URL` connection string — no Neon
 * npm packages required. Works in Node.js (Express server, migration scripts, CI) and Cloudflare
 * Workers (`nodejs_compat`). Every query uses parameterized `$1, $2, ...` placeholders and
 * explicit column projections (no `SELECT *`) to prevent SQL injection and minimize egress.
 */

import pg from "pg";
import type { Severity } from "@repo-doctor/core";
import type { RepositoryRecord, Store, StoredPass, StoredReview } from "./store.js";

export interface PgExecutor {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: R[] }>;
}

export interface NeonStoreConfig {
  /** PostgreSQL connection string (`DATABASE_URL`, e.g. Neon pooled `postgresql://...`). */
  connectionString: string;
  /** Optional `pg.Pool` or test executor override for shared pooling and deterministic unit tests. */
  db?: PgExecutor;
}

interface ReviewRow extends Record<string, unknown> {
  repository_id: string | number;
  installation_id: string | number;
  owner: string;
  repo: string;
  pull_number: number | null;
  head_sha: string;
  pass: string | null;
  ref: string | null;
  commit_sha: string | null;
  agent_authored: boolean | null;
  score: number;
  conclusion: string;
  counts: Record<string, number> | null;
  findings: unknown;
  run_url: string | null;
  created_at: string | Date;
}

interface RepositoryRow extends Record<string, unknown> {
  id: string | number;
  owner: string;
  name: string;
  full_name: string;
  installation_id: string | number;
  is_private: boolean;
  is_public: boolean;
}

const SEVERITY_KEYS: readonly Severity[] = ["critical", "high", "medium", "low", "info"];

/**
 * Normalize `sslmode=require` to `sslmode=verify-full` for `pg-connection-string` when
 * `uselibpqcompat` is absent so `pg` enforces strict TLS certificate verification cleanly
 * without emitting deprecation warnings.
 */
export function normalizePostgresUrl(connectionString: string): string {
  try {
    const parsed = new URL(connectionString);
    if (
      parsed.searchParams.get("sslmode") === "require" &&
      parsed.searchParams.get("uselibpqcompat") !== "true"
    ) {
      parsed.searchParams.set("sslmode", "verify-full");
    }
    return parsed.toString();
  } catch {
    return connectionString;
  }
}

/**
 * Derive a direct (unpooled) Postgres connection string for DDL migrations when only a pooled
 * `DATABASE_URL` is configured. Removes `-pooler` from the hostname if present.
 */
export function toDirectConnectionString(connectionString: string): string {
  try {
    const parsed = new URL(connectionString);
    parsed.hostname = parsed.hostname.replace(/-pooler(?=\.)/, "");
    return parsed.toString();
  } catch {
    return connectionString.replace("-pooler.", ".");
  }
}

/** Create a standard `pg.Pool` configured for a PostgreSQL / Neon connection string. */
export function createPgPool(connectionString: string, options?: { max?: number }): pg.Pool {
  return new pg.Pool({
    connectionString: normalizePostgresUrl(connectionString),
    max: options?.max ?? 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
}

function toIsoString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function countsOf(raw: Record<string, number> | null): Record<Severity, number> {
  const map = raw ?? {};
  return {
    critical: Number(map.critical ?? 0),
    high: Number(map.high ?? 0),
    medium: Number(map.medium ?? 0),
    low: Number(map.low ?? 0),
    info: Number(map.info ?? 0),
  };
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return [];
  }
}

function findingsOf(raw: unknown): StoredReview["findings"] {
  const list = typeof raw === "string" ? safeJsonParse(raw) : raw;
  if (!Array.isArray(list)) return [];
  return list
    .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
    .map((entry) => ({
      id: String(entry.id ?? ""),
      rule: String(entry.rule ?? ""),
      severity: SEVERITY_KEYS.includes(entry.severity as Severity) ? (entry.severity as Severity) : "low",
      path: String(entry.path ?? ""),
      line: Number(entry.line ?? 0),
      title: String(entry.title ?? ""),
    }));
}

function toPass(value: string | null): StoredPass {
  if (value === "commit" || value === "scheduled" || value === "manual" || value === "local") {
    return value;
  }
  return "pr";
}

function toReview(row: ReviewRow): StoredReview {
  const pull = row.pull_number === null || Number(row.pull_number) === 0 ? null : Number(row.pull_number);
  return {
    repositoryId: Number(row.repository_id),
    installationId: Number(row.installation_id),
    owner: row.owner,
    repo: row.repo,
    pullNumber: pull,
    headSha: row.head_sha,
    pass: toPass(row.pass),
    ref: row.ref ?? (pull === null ? "" : `refs/pull/${pull}/head`),
    commitSha: row.commit_sha && row.commit_sha.length > 0 ? row.commit_sha : row.head_sha,
    agentAuthored: row.agent_authored === true,
    score: Number(row.score),
    conclusion: row.conclusion === "failure" || row.conclusion === "success" ? row.conclusion : "neutral",
    counts: countsOf(row.counts),
    findings: findingsOf(row.findings),
    ...(typeof row.run_url === "string" && row.run_url.length > 0 ? { runUrl: row.run_url } : {}),
    createdAt: toIsoString(row.created_at),
  };
}

function toRepository(row: RepositoryRow): RepositoryRecord {
  return {
    id: Number(row.id),
    owner: row.owner,
    name: row.name,
    fullName: row.full_name,
    installationId: Number(row.installation_id),
    isPrivate: row.is_private === true,
    isPublic: row.is_public === true,
  };
}

const REVIEW_COLUMNS = `
  repository_id, installation_id, owner, repo, pull_number, head_sha,
  pass, ref, commit_sha, agent_authored, score, conclusion,
  counts, findings, run_url, created_at
`.trim();

const REPO_COLUMNS = "id, owner, name, full_name, installation_id, is_private, is_public";

export function createNeonStore(config: NeonStoreConfig): Store {
  const db: PgExecutor = config.db ?? createPgPool(config.connectionString);

  return {
    async saveReview(review) {
      const pullNumber = review.pullNumber ?? 0;
      const countsJson = JSON.stringify(review.counts);
      const findingsJson = JSON.stringify(review.findings);
      const runUrl = review.runUrl ?? null;

      await db.query(
        `INSERT INTO reviews (
          repository_id, installation_id, owner, repo, pull_number, head_sha,
          pass, ref, commit_sha, agent_authored, score, conclusion,
          counts, findings, run_url, created_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11, $12,
          $13::jsonb, $14::jsonb, $15, $16::timestamptz
        )
        ON CONFLICT (repository_id, pass, commit_sha, pull_number)
        DO UPDATE SET
          installation_id = EXCLUDED.installation_id,
          owner = EXCLUDED.owner,
          repo = EXCLUDED.repo,
          head_sha = EXCLUDED.head_sha,
          ref = EXCLUDED.ref,
          agent_authored = EXCLUDED.agent_authored,
          score = EXCLUDED.score,
          conclusion = EXCLUDED.conclusion,
          counts = EXCLUDED.counts,
          findings = EXCLUDED.findings,
          run_url = COALESCE(EXCLUDED.run_url, reviews.run_url),
          created_at = EXCLUDED.created_at`,
        [
          review.repositoryId,
          review.installationId,
          review.owner,
          review.repo,
          pullNumber,
          review.headSha,
          review.pass,
          review.ref,
          review.commitSha,
          review.agentAuthored,
          review.score,
          review.conclusion,
          countsJson,
          findingsJson,
          runUrl,
          review.createdAt,
        ],
      );
    },

    async findReview(repositoryId, pass, commitSha) {
      const { rows } = await db.query<ReviewRow>(
        `SELECT ${REVIEW_COLUMNS}
         FROM reviews
         WHERE repository_id = $1
           AND pass = $2
           AND commit_sha = $3
         LIMIT 1`,
        [repositoryId, pass, commitSha],
      );
      return rows[0] ? toReview(rows[0]) : null;
    },

    async getLatestReview(repositoryId, pullNumber) {
      const { rows } =
        pullNumber === undefined
          ? await db.query<ReviewRow>(
              `SELECT ${REVIEW_COLUMNS}
               FROM reviews
               WHERE repository_id = $1
               ORDER BY created_at DESC
               LIMIT 1`,
              [repositoryId],
            )
          : await db.query<ReviewRow>(
              `SELECT ${REVIEW_COLUMNS}
               FROM reviews
               WHERE repository_id = $1
                 AND pull_number = $2
               ORDER BY created_at DESC
               LIMIT 1`,
              [repositoryId, pullNumber],
            );
      return rows[0] ? toReview(rows[0]) : null;
    },

    async listReviews(repositoryId, limit) {
      const bounded = Math.max(1, Math.min(Math.trunc(limit), 120));
      const { rows } = await db.query<ReviewRow>(
        `SELECT ${REVIEW_COLUMNS}
         FROM reviews
         WHERE repository_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [repositoryId, bounded],
      );
      return rows.map(toReview);
    },

    async getLatestScan(repositoryId) {
      const { rows } = await db.query<ReviewRow>(
        `SELECT ${REVIEW_COLUMNS}
         FROM reviews
         WHERE repository_id = $1
           AND pass IN ('scheduled', 'manual', 'local')
         ORDER BY created_at DESC
         LIMIT 1`,
        [repositoryId],
      );
      return rows[0] ? toReview(rows[0]) : null;
    },

    async getLatestReviewsForRepositories(repositoryIds) {
      const result = new Map<number, StoredReview | null>(repositoryIds.map((id) => [id, null]));
      if (repositoryIds.length === 0) return result;
      const { rows } = await db.query<ReviewRow>(
        `SELECT DISTINCT ON (repository_id) ${REVIEW_COLUMNS}
         FROM reviews
         WHERE repository_id = ANY($1::bigint[])
         ORDER BY repository_id, created_at DESC`,
        [repositoryIds],
      );
      for (const row of rows) {
        result.set(Number(row.repository_id), toReview(row));
      }
      return result;
    },

    async getLatestScansForRepositories(repositoryIds) {
      const result = new Map<number, StoredReview | null>(repositoryIds.map((id) => [id, null]));
      if (repositoryIds.length === 0) return result;
      const { rows } = await db.query<ReviewRow>(
        `SELECT DISTINCT ON (repository_id) ${REVIEW_COLUMNS}
         FROM reviews
         WHERE repository_id = ANY($1::bigint[])
           AND pass IN ('scheduled', 'manual', 'local')
         ORDER BY repository_id, created_at DESC`,
        [repositoryIds],
      );
      for (const row of rows) {
        result.set(Number(row.repository_id), toReview(row));
      }
      return result;
    },

    async listIgnores(repositoryId) {
      const { rows } = await db.query<{ finding_id: string }>(
        `SELECT finding_id
         FROM ignores
         WHERE repository_id = $1`,
        [repositoryId],
      );
      return rows.map((row) => row.finding_id);
    },

    async addIgnore(repositoryId, findingId, actor) {
      await db.query(
        `INSERT INTO ignores (repository_id, finding_id, actor)
         VALUES ($1, $2, $3)
         ON CONFLICT (repository_id, finding_id) DO NOTHING`,
        [repositoryId, findingId, actor],
      );
    },

    async findRepository(fullName) {
      const { rows } = await db.query<RepositoryRow>(
        `SELECT ${REPO_COLUMNS}
         FROM repositories
         WHERE LOWER(full_name) = LOWER($1)
         LIMIT 1`,
        [fullName],
      );
      return rows[0] ? toRepository(rows[0]) : null;
    },

    async upsertRepository(repository) {
      await db.query(
        `INSERT INTO repositories (
          id, owner, name, full_name, installation_id, is_private, is_public, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
        ON CONFLICT (id)
        DO UPDATE SET
          owner = EXCLUDED.owner,
          name = EXCLUDED.name,
          full_name = EXCLUDED.full_name,
          installation_id = EXCLUDED.installation_id,
          is_private = EXCLUDED.is_private,
          is_public = EXCLUDED.is_public,
          updated_at = NOW()`,
        [
          repository.id,
          repository.owner,
          repository.name,
          repository.fullName,
          repository.installationId,
          repository.isPrivate,
          repository.isPublic,
        ],
      );
    },

    async listPublicRepositories() {
      const { rows } = await db.query<RepositoryRow>(
        `SELECT ${REPO_COLUMNS}
         FROM repositories
         WHERE is_public = TRUE
         ORDER BY full_name ASC`,
      );
      return rows.map(toRepository);
    },
  };
}

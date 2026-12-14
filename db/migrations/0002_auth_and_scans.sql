-- 0002_auth_and_scans.sql — Neon Postgres tables for auth sessions, OAuth state, CLI tokens,
-- rate limiting, webhook deduplication, and live GitHub Actions scan progress.
-- Replaces Cloudflare Workers KV so the entire stack runs on Node/Express + Neon + GitHub Actions.

CREATE TABLE IF NOT EXISTS kv_entries (
  namespace TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (namespace, key)
);

CREATE INDEX IF NOT EXISTS kv_entries_expires_idx
  ON kv_entries (namespace, expires_at)
  WHERE expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS scan_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id BIGINT,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'partial', 'failed')),
  message TEXT NOT NULL DEFAULT '',
  run_url TEXT,
  requested_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS scan_runs_repo_updated_idx
  ON scan_runs (LOWER(owner), LOWER(repo), updated_at DESC);

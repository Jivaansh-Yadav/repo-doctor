-- 0001_neon_schema.sql — repo-doctor metadata store on Neon Postgres.
--
-- Only finding metadata lives here: rule id, severity, path, line number, title, scores, and
-- GitHub Actions run URLs. Source code, diffs, and secrets are never written to this database.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS repositories (
  id BIGINT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  full_name TEXT NOT NULL,
  installation_id BIGINT NOT NULL,
  is_private BOOLEAN NOT NULL DEFAULT TRUE,
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS repositories_full_name_key
  ON repositories (LOWER(full_name));
CREATE INDEX IF NOT EXISTS repositories_installation_idx
  ON repositories (installation_id);
CREATE INDEX IF NOT EXISTS repositories_public_idx
  ON repositories (full_name) WHERE is_public;

CREATE TABLE IF NOT EXISTS reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id BIGINT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
  installation_id BIGINT NOT NULL,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  pull_number INTEGER NOT NULL DEFAULT 0 CHECK (pull_number >= 0),
  head_sha TEXT NOT NULL CHECK (LENGTH(head_sha) BETWEEN 7 AND 64),
  pass TEXT NOT NULL DEFAULT 'pr' CHECK (pass IN ('pr', 'commit', 'scheduled', 'manual', 'local')),
  ref TEXT NOT NULL DEFAULT '',
  commit_sha TEXT NOT NULL DEFAULT '',
  agent_authored BOOLEAN NOT NULL DEFAULT FALSE,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  conclusion TEXT NOT NULL CHECK (conclusion IN ('success', 'failure', 'neutral')),
  counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  run_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS reviews_pass_commit_key
  ON reviews (repository_id, pass, commit_sha, pull_number);
CREATE INDEX IF NOT EXISTS reviews_repository_created_idx
  ON reviews (repository_id, created_at DESC);
CREATE INDEX IF NOT EXISTS reviews_pull_idx
  ON reviews (repository_id, pull_number, created_at DESC);
CREATE INDEX IF NOT EXISTS reviews_pass_created_idx
  ON reviews (repository_id, pass, created_at DESC);

CREATE TABLE IF NOT EXISTS ignores (
  repository_id BIGINT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
  finding_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (repository_id, finding_id)
);

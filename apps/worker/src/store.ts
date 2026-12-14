/**
 * Storage contract. Only finding metadata is stored (rule, severity, path, line, title) — never the
 * line text, never a diff, never a file. The dashboard reads through the Worker, never Supabase.
 */

import type { Severity } from "@repo-doctor/core";
import type { Env } from "./env.js";
import { createKvStore } from "./kv-store.js";
import { createNeonStore } from "./neon-store.js";
import { createSupabaseStore } from "./supabase-store.js";

export type Conclusion = "success" | "failure" | "neutral";

/** Which pass produced a stored result. The dashboard groups by it; the store dedupes on it. */
export type StoredPass = "pr" | "commit" | "scheduled" | "manual" | "local";

export interface StoredFinding {
  id: string;
  /** Permanent rule id (`SEC-001`). Column name kept for the D1 schema. */
  rule: string;
  severity: Severity;
  path: string;
  line: number;
  title: string;
}

export interface StoredReview {
  repositoryId: number;
  installationId: number;
  owner: string;
  repo: string;
  /** `null` for a pass that was not about a pull request, which is every commit pass. */
  pullNumber: number | null;
  headSha: string;
  pass: StoredPass;
  /** The ref the pass scored (`refs/heads/main`, `refs/pull/12/head`). */
  ref: string;
  /** The commit whose diff was scored. Dedupe key together with the repository and the pass. */
  commitSha: string;
  agentAuthored: boolean;
  score: number;
  conclusion: Conclusion;
  counts: Record<Severity, number>;
  findings: StoredFinding[];
  createdAt: string;
  /** GitHub Actions run URL storing this scan's execution logs and artifacts, when run in Actions. */
  runUrl?: string;
}

export interface RepositoryRecord {
  id: number;
  owner: string;
  name: string;
  fullName: string;
  installationId: number;
  isPrivate: boolean;
  isPublic: boolean;
}

export interface Store {
  saveReview(review: StoredReview): Promise<void>;
  getLatestReview(repositoryId: number, pullNumber?: number): Promise<StoredReview | null>;
  /** Newest pass that read the whole repository: scheduled, manual or local. Not a diff pass. */
  getLatestScan(repositoryId: number): Promise<StoredReview | null>;
  /** Optional batched lookup eliminating N+1 queries on directory & search listings. */
  getLatestReviewsForRepositories?(repositoryIds: readonly number[]): Promise<Map<number, StoredReview>>;
  getLatestScansForRepositories?(repositoryIds: readonly number[]): Promise<Map<number, StoredReview>>;
  listReviews(repositoryId: number, limit: number): Promise<StoredReview[]>;
  /** Dedupe for push deliveries: has this exact commit already been scored by this pass? */
  findReview(repositoryId: number, pass: StoredPass, commitSha: string): Promise<StoredReview | null>;
  listIgnores(repositoryId: number): Promise<string[]>;
  addIgnore(repositoryId: number, findingId: string, actor: string): Promise<void>;
  findRepository(fullName: string): Promise<RepositoryRecord | null>;
  upsertRepository(repository: RepositoryRecord): Promise<void>;
  listPublicRepositories(): Promise<RepositoryRecord[]>;
}

/**
 * Resolve latest review + latest full scan maps for a list of repositories in 2 batched queries
 * when supported by the store (Postgres `DISTINCT ON`), falling back cleanly for custom stores.
 */
export async function fetchLatestMaps(
  store: Store,
  repositories: readonly RepositoryRecord[],
): Promise<{
  latest: Map<number, StoredReview | null>;
  scans: Map<number, StoredReview | null>;
}> {
  const ids = repositories.map((repo) => repo.id);
  if (ids.length === 0) {
    return { latest: new Map(), scans: new Map() };
  }
  if (store.getLatestReviewsForRepositories && store.getLatestScansForRepositories) {
    const [latestMap, scansMap] = await Promise.all([
      store.getLatestReviewsForRepositories(ids),
      store.getLatestScansForRepositories(ids),
    ]);
    const latest = new Map<number, StoredReview | null>();
    const scans = new Map<number, StoredReview | null>();
    for (const id of ids) {
      latest.set(id, latestMap.get(id) ?? null);
      scans.set(id, scansMap.get(id) ?? null);
    }
    return { latest, scans };
  }
  const [latestEntries, scanEntries] = await Promise.all([
    Promise.all(ids.map(async (id) => [id, await store.getLatestReview(id)] as const)),
    Promise.all(ids.map(async (id) => [id, await store.getLatestScan(id)] as const)),
  ]);
  return { latest: new Map(latestEntries), scans: new Map(scanEntries) };
}

export interface RepositoryInput {
  id: number;
  owner: string;
  name: string;
  fullName?: string;
  installationId: number;
  /** `repository.private` from the event that mentioned it. Absent when the payload did not say. */
  repositoryPrivate?: boolean;
}

/**
 * The record a pass writes.
 *
 * Visibility is the only field a pass can get wrong without noticing: an omitted flag used to mean
 * "not public and not private", which kept every repository out of the public directory forever.
 * So the payload is the authority when it spoke, and silence falls back to what was already stored —
 * and to "not public" when nothing was, because guessing the other way leaks a repository name.
 */
export function repositoryRecord(input: RepositoryInput, existing: RepositoryRecord | null): RepositoryRecord {
  const isPrivate = input.repositoryPrivate ?? existing?.isPrivate ?? false;
  const isPublic =
    input.repositoryPrivate === undefined ? (existing?.isPublic ?? false) : !input.repositoryPrivate;
  return {
    id: input.id,
    owner: input.owner,
    name: input.name,
    fullName: input.fullName ?? `${input.owner}/${input.name}`,
    installationId: input.installationId,
    isPrivate,
    isPublic,
  };
}

/** Read the current record, then write the corrected one. One round trip more than a blind upsert. */
export async function recordRepository(store: Store, input: RepositoryInput): Promise<RepositoryRecord> {
  const fullName = input.fullName ?? `${input.owner}/${input.name}`;
  const existing = await store.findRepository(fullName).catch(() => null);
  const record = repositoryRecord(input, existing);
  await store.upsertRepository(record);
  return record;
}

/** In-isolate store for `wrangler dev` and tests. Never used when Supabase is configured. */
export function memoryStore(): Store {
  const reviews = new Map<string, StoredReview>();
  const ignores = new Map<number, Set<string>>();
  const repositories = new Map<string, RepositoryRecord>();

  // A commit pass stores `pullNumber: null`; the key uses 0 for it, exactly like the database does.
  const keyOf = (review: StoredReview) =>
    `${review.repositoryId}:${review.pass}:${review.commitSha}:${review.pullNumber ?? 0}`;

  return {
    async saveReview(review) {
      reviews.set(keyOf(review), review);
    },
    async getLatestReview(repositoryId, pullNumber) {
      const matching = [...reviews.values()]
        .filter((review) => review.repositoryId === repositoryId)
        .filter((review) => pullNumber === undefined || review.pullNumber === pullNumber)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return matching[0] ?? null;
    },
    async getLatestScan(repositoryId) {
      return (
        [...reviews.values()]
          .filter(
            (review) =>
              review.repositoryId === repositoryId &&
              (review.pass === "scheduled" || review.pass === "manual" || review.pass === "local"),
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
      );
    },
    async getLatestReviewsForRepositories(repositoryIds) {
      const wanted = new Set(repositoryIds);
      const map = new Map<number, StoredReview>();
      const ordered = [...reviews.values()]
        .filter((review) => wanted.has(review.repositoryId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      for (const review of ordered) {
        if (!map.has(review.repositoryId)) map.set(review.repositoryId, review);
      }
      return map;
    },
    async getLatestScansForRepositories(repositoryIds) {
      const wanted = new Set(repositoryIds);
      const map = new Map<number, StoredReview>();
      const ordered = [...reviews.values()]
        .filter(
          (review) =>
            wanted.has(review.repositoryId) &&
            (review.pass === "scheduled" || review.pass === "manual" || review.pass === "local"),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      for (const review of ordered) {
        if (!map.has(review.repositoryId)) map.set(review.repositoryId, review);
      }
      return map;
    },
    async findReview(repositoryId, pass, commitSha) {
      const review = reviews.get(`${repositoryId}:${pass}:${commitSha}:0`);
      return review ?? null;
    },
    async listReviews(repositoryId, limit) {
      return [...reviews.values()]
        .filter((review) => review.repositoryId === repositoryId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit);
    },
    async listIgnores(repositoryId) {
      return [...(ignores.get(repositoryId) ?? [])];
    },
    async addIgnore(repositoryId, findingId) {
      const set = ignores.get(repositoryId) ?? new Set<string>();
      set.add(findingId);
      ignores.set(repositoryId, set);
    },
    async findRepository(fullName) {
      return repositories.get(fullName.toLowerCase()) ?? null;
    },
    async upsertRepository(repository) {
      repositories.set(repository.fullName.toLowerCase(), repository);
    },
    async listPublicRepositories() {
      return [...repositories.values()].filter((repository) => repository.isPublic);
    },
  };
}

let fallback: Store | null = null;

/**
 * Precedence: an explicit database, then KV, then the in-isolate map.
 *
 * KV sits in the middle because it is the difference between "deployed and empty" and "deployed
 * and useful": the memory store is per isolate, so a hosted dashboard that fell back to it showed
 * whatever the isolate that answered the request had happened to see. The map stays last for
 * `wrangler dev` and tests, where a namespace binding is not there to write to.
 */
export function createStore(env: Env): Store {
  if (env.DATABASE_URL) {
    return createNeonStore({ connectionString: env.DATABASE_URL });
  }
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY) {
    return createSupabaseStore({ url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_KEY });
  }
  if (env.DATA !== undefined) return createKvStore(env.DATA);
  fallback ??= memoryStore();
  return fallback;
}

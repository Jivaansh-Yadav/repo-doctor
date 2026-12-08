/**
 * The KV store: the dashboard's memory when there is no Supabase.
 *
 * The Worker previously fell back to a per-isolate `Map`, which meant a deployed dashboard was
 * empty in every isolate it had not personally served. That is invisible in tests and fatal for a
 * hosted product, so the fallback is now durable: reviews live in a KV namespace, written once per
 * pass and read by key.
 *
 * Layout, all under one namespace:
 *   repo:<owner/name>          RepositoryRecord (findRepository)
 *   pub:<repositoryId>         RepositoryRecord, only while the repository is public (the directory)
 *   rv:<repoId>:<invTs>:…      StoredReview, key sorts newest-first (listReviews)
 *   rvx:<repoId>:<pass>:<sha>  timestamp of an existing review (findReview, the push dedupe)
 *   latest:<repoId>:any        newest review of any pass
 *   latest:<repoId>:scan       newest whole-repository pass
 *   latest:<repoId>:pr:<n>     newest review of one pull request
 *   ign:<repoId>               string[] of ignored finding ids
 *
 * Inverted timestamps keep KV's lexicographic listing in newest-first order without a secondary
 * index. Values are JSON blobs; a review with 200 findings is well under KV's 25 MB value limit,
 * and the metadata stored is the same metadata Supabase stores — no code, no diff, no line text.
 */

import type { Env } from "./env.js";
import type { RepositoryRecord, Store, StoredPass, StoredReview } from "./store.js";

const MAX_INVERTED = 9_999_999_999_999;

function inverted(when: string): string {
  const epoch = Date.parse(when);
  const safe = Number.isFinite(epoch) ? epoch : Date.now();
  return String(Math.max(0, MAX_INVERTED - safe)).padStart(13, "0");
}

function reviewKey(review: StoredReview): string {
  return `rv:${review.repositoryId}:${inverted(review.createdAt)}:${review.pass}:${review.commitSha}`;
}

function dedupeKey(repositoryId: number, pass: StoredPass, commitSha: string): string {
  return `rvx:${repositoryId}:${pass}:${commitSha}`;
}

function scanPass(pass: StoredPass): boolean {
  return pass === "scheduled" || pass === "manual" || pass === "local";
}

export function createKvStore(kv: KVNamespace): Store {
  const readJson = async <T>(key: string): Promise<T | null> => {
    const raw = await kv.get(key);
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  };

  const readPointer = async (key: string): Promise<StoredReview | null> => {
    const key_ = await kv.get(key);
    if (key_ === null) return null;
    return readJson<StoredReview>(key_);
  };

  return {
    async saveReview(review) {
      const key = reviewKey(review);
      await kv.put(key, JSON.stringify(review));
      await kv.put(dedupeKey(review.repositoryId, review.pass, review.commitSha), inverted(review.createdAt));

      // Pointers make the dashboard one read per repository instead of a scan. A pointer only moves
      // forward: a slow job finishing after a newer pass must not drag "latest" back in time.
      const point = async (name: string) => {
        const current = await kv.get(name);
        if (current !== null) {
          const previous = await readJson<StoredReview>(current);
          if (previous !== null && previous.createdAt > review.createdAt) return;
        }
        await kv.put(name, key);
      };

      await point(`latest:${review.repositoryId}:any`);
      if (scanPass(review.pass)) await point(`latest:${review.repositoryId}:scan`);
      if (review.pullNumber !== null) await point(`latest:${review.repositoryId}:pr:${review.pullNumber}`);
    },

    async getLatestReview(repositoryId, pullNumber) {
      const key = await kv.get(
        pullNumber === undefined ? `latest:${repositoryId}:any` : `latest:${repositoryId}:pr:${pullNumber}`,
      );
      if (key === null) return null;
      return readJson<StoredReview>(key);
    },

    async getLatestScan(repositoryId) {
      return readPointer(`latest:${repositoryId}:scan`);
    },

    async listReviews(repositoryId, limit) {
      const listed = await kv.list({ prefix: `rv:${repositoryId}:`, limit: Math.max(1, Math.min(limit, 100)) });
      const reviews = await Promise.all(listed.keys.map((entry) => readJson<StoredReview>(entry.name)));
      return reviews.filter((review): review is StoredReview => review !== null);
    },

    async findReview(repositoryId, pass, commitSha) {
      const stamp = await kv.get(dedupeKey(repositoryId, pass, commitSha));
      if (stamp === null) return null;
      return readJson<StoredReview>(`rv:${repositoryId}:${stamp}:${pass}:${commitSha}`);
    },

    async listIgnores(repositoryId) {
      return (await readJson<string[]>(`ign:${repositoryId}`)) ?? [];
    },

    async addIgnore(repositoryId, findingId) {
      const current = (await readJson<string[]>(`ign:${repositoryId}`)) ?? [];
      if (current.includes(findingId)) return;
      await kv.put(`ign:${repositoryId}`, JSON.stringify([...current, findingId]));
    },

    async findRepository(fullName) {
      return readJson<RepositoryRecord>(`repo:${fullName.toLowerCase()}`);
    },

    async upsertRepository(repository) {
      const record = JSON.stringify(repository);
      await kv.put(`repo:${repository.fullName.toLowerCase()}`, record);
      // The directory is a second key so listing is one read per row, and a repository that turns
      // private disappears from it without a query.
      if (repository.isPublic) await kv.put(`pub:${repository.id}`, record);
      else await kv.delete(`pub:${repository.id}`);
    },

    async listPublicRepositories() {
      const listed = await kv.list({ prefix: "pub:", limit: 100 });
      const records = await Promise.all(listed.keys.map((entry) => readJson<RepositoryRecord>(entry.name)));
      return records.filter((record): record is RepositoryRecord => record !== null);
    },
  };
}

/** The store binding, if the deployment has one. Absent means `memoryStore()` and an honest empty UI. */
export function kvStoreFrom(env: Env): Store | null {
  return env.DATA === undefined ? null : createKvStore(env.DATA);
}

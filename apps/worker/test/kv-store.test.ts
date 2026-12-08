/**
 * The KV store has to answer the same contract as the memory store, because the dashboard cannot
 * tell which one it is talking to. These tests pin the parts where KV's flat keyspace could quietly
 * differ: newest-first listing, the push dedupe index, and the public directory.
 */

import { describe, expect, it } from "vitest";
import { createKvStore } from "../src/kv-store.js";
import type { StoredReview } from "../src/store.js";

function fakeKv() {
  const map = new Map<string, string>();
  const kv = {
    get: async (key: string) => map.get(key) ?? null,
    put: async (key: string, value: string) => void map.set(key, value),
    delete: async (key: string) => void map.delete(key),
    // Real KV lists in lexicographic key order; the store relies on that, so the fake must too.
    list: async ({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number } = {}) => ({
      keys: [...map.keys()]
        .filter((key) => key.startsWith(prefix))
        .sort()
        .slice(0, limit)
        .map((name) => ({ name })),
      list_complete: true,
      cacheStatus: null,
    }),
  } as unknown as KVNamespace;
  return { kv, map };
}

const repository = {
  id: 42,
  owner: "acme",
  name: "api",
  fullName: "acme/api",
  installationId: 7,
  isPrivate: false,
  isPublic: true,
};

function review(over: Partial<StoredReview> = {}): StoredReview {
  return {
    repositoryId: 42,
    installationId: 7,
    owner: "acme",
    repo: "api",
    pullNumber: null,
    headSha: "sha",
    pass: "scheduled",
    ref: "refs/heads/main",
    commitSha: "sha",
    agentAuthored: false,
    score: 90,
    conclusion: "success",
    counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    findings: [],
    createdAt: "2026-12-08T10:00:00.000Z",
    ...over,
  };
}

describe("kv store", () => {
  it("round-trips a repository and keeps it in the public directory", async () => {
    const { kv } = fakeKv();
    const store = createKvStore(kv);

    await store.upsertRepository(repository);
    expect((await store.findRepository("ACME/API"))?.id).toBe(42);
    expect((await store.listPublicRepositories()).map((entry) => entry.fullName)).toEqual(["acme/api"]);

    await store.upsertRepository({ ...repository, isPrivate: true, isPublic: false });
    expect(await store.listPublicRepositories()).toEqual([]);
    expect((await store.findRepository("acme/api"))?.isPrivate).toBe(true);
  });

  it("returns the newest review first, whatever order they were written in", async () => {
    const { kv } = fakeKv();
    const store = createKvStore(kv);

    await store.saveReview(review({ commitSha: "new", createdAt: "2026-12-08T12:00:00.000Z" }));
    await store.saveReview(review({ commitSha: "old", createdAt: "2026-12-01T12:00:00.000Z" }));
    await store.saveReview(review({ commitSha: "mid", pass: "pr", pullNumber: 5, createdAt: "2026-12-05T12:00:00.000Z" }));

    expect((await store.listReviews(42, 10)).map((entry) => entry.commitSha)).toEqual(["new", "mid", "old"]);
    expect((await store.getLatestReview(42))?.commitSha).toBe("new");
    expect((await store.getLatestScan(42))?.commitSha).toBe("new");
    expect((await store.getLatestReview(42, 5))?.commitSha).toBe("mid");
  });

  it("finds an existing commit for the push dedupe", async () => {
    const { kv } = fakeKv();
    const store = createKvStore(kv);

    await store.saveReview(review({ commitSha: "abc" }));
    expect((await store.findReview(42, "scheduled", "abc"))?.commitSha).toBe("abc");
    expect(await store.findReview(42, "commit", "abc")).toBeNull();
    expect(await store.findReview(42, "scheduled", "def")).toBeNull();
  });

  it("accumulates ignores without duplicating them", async () => {
    const { kv } = fakeKv();
    const store = createKvStore(kv);

    await store.addIgnore(42, "f1", "actor");
    await store.addIgnore(42, "f2", "actor");
    await store.addIgnore(42, "f1", "actor");
    expect(await store.listIgnores(42)).toEqual(["f1", "f2"]);
    expect(await store.listIgnores(99)).toEqual([]);
  });

  it("survives a value that is not JSON", async () => {
    const { kv, map } = fakeKv();
    const store = createKvStore(kv);

    map.set("repo:acme/api", "not json");
    expect(await store.findRepository("acme/api")).toBeNull();
  });
});

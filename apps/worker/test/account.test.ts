/**
 * What a signed-in person can read, and what the directory can list.
 *
 * Two defects motivated these tests, both invisible from the code and obvious from the dashboard:
 * a repository showed a score in the list and "not reviewed" when opened, because the report
 * endpoint was public-only; and the public directory was empty forever, because every pass stored
 * the repository as neither public nor private.
 */

import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";
import type { Env } from "../src/env.js";
import { memoryStore, repositoryRecord, type StoredReview } from "../src/store.js";
import { SESSION_COOKIE, signSessionId } from "../src/auth.js";
import type { InstallationRepo } from "../src/auth-routes.js";

const SECRET = "test-session-secret";
const SHA = "b".repeat(40);

const INSTALLATIONS = [
  { id: 11, account: "acme", type: "User" },
];

const REPOS: Record<number, InstallationRepo[]> = {
  11: [
    { owner: "acme", name: "api", fullName: "acme/api", isPrivate: true },
    { owner: "acme", name: "site", fullName: "acme/site", isPrivate: false },
  ],
};

function fakeKv() {
  const map = new Map<string, string>();
  return {
    map,
    kv: {
      get: async (key: string) => map.get(key) ?? null,
      put: async (key: string, value: string) => void map.set(key, value),
      delete: async (key: string) => void map.delete(key),
      list: async ({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number } = {}) => ({
        keys: [...map.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
        cacheStatus: null,
      }),
    } as unknown as KVNamespace,
  };
}

function reviewOf(repositoryId: number, owner: string, repo: string): StoredReview {
  return {
    repositoryId,
    installationId: 11,
    owner,
    repo,
    pullNumber: null,
    headSha: SHA,
    pass: "manual",
    ref: "refs/heads/main",
    commitSha: SHA,
    agentAuthored: false,
    score: 91,
    conclusion: "success",
    counts: { critical: 0, high: 1, medium: 2, low: 0, info: 0 },
    findings: [{ id: "f1", rule: "DEP-001", severity: "high", path: "package.json", line: 12, title: "Vulnerable dependency" }],
    createdAt: "2026-12-08T09:00:00.000Z",
  };
}

async function harness(
  input: { store?: ReturnType<typeof memoryStore>; now?: () => number; listFails?: () => boolean } = {},
) {
  const { kv: authKv, map } = fakeKv();
  const { kv: dataKv } = fakeKv();
  const { kv: dedupe } = fakeKv();
  const store = input.store ?? memoryStore();

  const env = {
    GITHUB_APP_ID: "1",
    GITHUB_PRIVATE_KEY: "key",
    GITHUB_WEBHOOK_SECRET: "whsec",
    DEDUPE: dedupe,
    AUTH: authKv,
    DATA: dataKv,
    SESSION_SECRET: SECRET,
    GITHUB_APP_SLUG: "repo-doctor-app",
    PUBLIC_ORIGIN: "https://rd.test",
    REVIEW_QUEUE: { send: async () => ({}) } as unknown as Queue<never>,
  } as unknown as Env;

  const lookups: string[] = [];
  const listings: number[] = [];
  const pending: Promise<unknown>[] = [];
  const app = createApp({
    getStore: () => store,
    auth: {
      getStore: () => store,
      listInstallationRepositories: async (_env, id) => {
        listings.push(id);
        if (input.listFails?.() === true) throw new Error("github is down");
        return REPOS[id] ?? [];
      },
      lookupRepository: async (_env, _installationId, owner, repo) => {
        lookups.push(`${owner}/${repo}`);
        return { id: owner === "acme" && repo === "api" ? 4242 : 4343, private: repo === "api", defaultBranch: "main" };
      },
      now: input.now ?? (() => Date.parse("2026-12-08T10:00:00Z")),
      // The production path hands the stale refresh to `waitUntil`; a test awaits it through
      // `settle()` so the write has happened by the time the assertion runs.
      background: (work) => {
        pending.push(work);
      },
    },
  });

  const sessionId = "sess_reports";
  map.set(
    `auth:session:${sessionId}`,
    JSON.stringify({
      login: "acme",
      githubId: 7,
      name: "Acme",
      avatarUrl: "",
      installations: INSTALLATIONS,
      createdAt: Date.parse("2026-12-08T09:00:00Z"),
    }),
  );
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(await signSessionId(SECRET, sessionId))}`;

  return {
    app,
    env,
    store,
    cookie,
    lookups,
    listings,
    authKv,
    /** Wait for the background refreshes the routes floated. */
    settle: () => Promise.all(pending),
  };
}

describe("account report", () => {
  it("answers for a private repository the caller's installation covers", async () => {
    const store = memoryStore();
    await store.upsertRepository({ id: 4242, owner: "acme", name: "api", fullName: "acme/api", installationId: 11, isPrivate: true, isPublic: false });
    await store.saveReview(reviewOf(4242, "acme", "api"));

    const { app, env, cookie } = await harness({ store });
    const response = await app.request("/api/me/repos/acme/api/report", { headers: { cookie } }, env);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { reviews: Array<{ score: number; pass: string }> };
    expect(body.reviews).toHaveLength(1);
    expect(body.reviews[0]!.score).toBe(91);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("creates the record on first read, so a fresh installation has somewhere to write", async () => {
    const { app, env, cookie, store, lookups } = await harness();
    const response = await app.request("/api/me/repos/acme/api", { headers: { cookie } }, env);

    expect(response.status).toBe(200);
    expect(lookups).toContain("acme/api");
    const record = await store.findRepository("acme/api");
    expect(record).toEqual({
      id: 4242,
      owner: "acme",
      name: "api",
      fullName: "acme/api",
      installationId: 11,
      isPrivate: true,
      isPublic: false,
    });
  });

  it("refuses a repository the caller's installation does not cover", async () => {
    const { app, env, cookie } = await harness();
    const response = await app.request("/api/me/repos/someone/else/report", { headers: { cookie } }, env);
    expect(response.status).toBe(404);
  });

  it("refuses a caller with no session", async () => {
    const { app, env } = await harness();
    expect((await app.request("/api/me/repos/acme/api/report", {}, env)).status).toBe(401);
  });
});

describe("visibility", () => {
  it("keeps a public repository public and a private one private when the payload says so", () => {
    const record = repositoryRecord(
      { id: 1, owner: "acme", name: "site", installationId: 11, repositoryPrivate: false },
      null,
    );
    expect(record).toMatchObject({ isPrivate: false, isPublic: true });

    const priv = repositoryRecord(
      { id: 2, owner: "acme", name: "api", installationId: 11, repositoryPrivate: true },
      null,
    );
    expect(priv).toMatchObject({ isPrivate: true, isPublic: false });
  });

  it("never makes a repository public by omission", () => {
    const unknown = repositoryRecord({ id: 1, owner: "acme", name: "x", installationId: 11 }, null);
    expect(unknown.isPublic).toBe(false);

    const existing = repositoryRecord(
      { id: 1, owner: "acme", name: "x", installationId: 11, repositoryPrivate: false },
      null,
    );
    const again = repositoryRecord({ id: 1, owner: "acme", name: "x", installationId: 11 }, existing);
    expect(again.isPublic).toBe(true);
    expect(again.isPrivate).toBe(false);
  });

  it("repairs a record an older pass stored as neither public nor private, on the next dashboard read", async () => {
    const store = memoryStore();
    // Exactly what the webhook passes used to write.
    await store.upsertRepository({
      id: 4343,
      owner: "acme",
      name: "site",
      fullName: "acme/site",
      installationId: 11,
      isPrivate: false,
      isPublic: false,
    });

    const { app, env, cookie } = await harness({ store });
    const response = await app.request("/api/me", { headers: { cookie } }, env);
    expect(response.status).toBe(200);

    const repaired = await store.findRepository("acme/site");
    expect(repaired?.isPublic).toBe(true);
    expect((await store.listPublicRepositories()).map((entry) => entry.fullName)).toContain("acme/site");
  });

  it("does not list a private repository even after the repair pass", async () => {
    const store = memoryStore();
    await store.upsertRepository({
      id: 4242,
      owner: "acme",
      name: "api",
      fullName: "acme/api",
      installationId: 11,
      isPrivate: false,
      isPublic: false,
    });
    const { app, env, cookie } = await harness({ store });
    await app.request("/api/me", { headers: { cookie } }, env);

    const privateRecord = await store.findRepository("acme/api");
    expect(privateRecord?.isPrivate).toBe(true);
    expect(privateRecord?.isPublic).toBe(false);
    expect((await store.listPublicRepositories()).map((entry) => entry.fullName)).not.toContain("acme/api");
  });
});

/**
 * The listing cache. `GET /installation/repositories` costs 0.4–1.0 s and used to sit in front of
 * every dashboard load, every report and every poll while a scan ran; these tests hold the two
 * promises that replaced it — one GitHub call per window, and never a blank page because GitHub
 * would not answer.
 */
describe("the cached installation listing", () => {
  it("asks GitHub once and answers the next request from KV", async () => {
    const { app, env, cookie, listings } = await harness();

    const first = await app.request("/api/me", { headers: { cookie } }, env);
    expect(first.status).toBe(200);
    expect(listings).toHaveLength(1);

    const second = await app.request("/api/me", { headers: { cookie } }, env);
    expect(second.status).toBe(200);
    expect(listings).toHaveLength(1);

    const body = (await second.json()) as { installations: Array<{ repositories: Array<{ fullName: string }> }> };
    expect(
      body.installations.flatMap((installation) => installation.repositories).map((repo) => repo.fullName),
    ).toEqual(["acme/api", "acme/site"]);
  });

  it("re-reads GitHub only when the caller says the installation changed", async () => {
    const { app, env, cookie, listings } = await harness();
    await app.request("/api/me", { headers: { cookie } }, env);

    const refreshed = await app.request("/api/me?refresh=1", { headers: { cookie } }, env);
    expect(refreshed.status).toBe(200);
    expect(listings).toHaveLength(2);
    // A forced read is not something a proxy may answer from its own cache.
    expect(refreshed.headers.get("cache-control")).toBe("private, no-store");
  });

  it("serves the stored listing, and refills it after the response, once the copy is stale", async () => {
    let clock = Date.parse("2026-12-08T10:00:00Z");
    const { app, env, cookie, listings, authKv, settle } = await harness({ now: () => clock });
    await app.request("/api/me", { headers: { cookie } }, env);

    clock += 11 * 60_000; // past the fresh window
    const stale = await app.request("/api/me", { headers: { cookie } }, env);
    expect(stale.status).toBe(200);
    // Answered from KV, then refilled: the caller did not wait for GitHub, but the copy is new.
    expect(listings).toHaveLength(2);
    await settle();
    const stored = JSON.parse((await authKv.get("repos:11")) ?? "null") as { at: number } | null;
    expect(stored?.at).toBe(clock);
  });

  it("keeps working when GitHub stops answering", async () => {
    let down = false;
    const { app, env, cookie } = await harness({ listFails: () => down });
    await app.request("/api/me", { headers: { cookie } }, env);

    down = true;
    const response = await app.request("/api/me?refresh=1", { headers: { cookie } }, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { installations: Array<{ repositories: unknown[] }> };
    expect(body.installations[0]!.repositories).toHaveLength(2);
  });

  it("does not spend a GitHub call on a scan poll", async () => {
    const store = memoryStore();
    await store.upsertRepository({
      id: 4242,
      owner: "acme",
      name: "api",
      fullName: "acme/api",
      installationId: 11,
      isPrivate: true,
      isPublic: false,
    });
    await store.saveReview(reviewOf(4242, "acme", "api"));

    const { app, env, cookie, listings } = await harness({ store });
    await app.request("/api/me", { headers: { cookie } }, env);

    for (let poll = 0; poll < 3; poll += 1) {
      const response = await app.request("/api/me/repos/acme/api/latest", { headers: { cookie } }, env);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { score: number; fullName: string };
      expect(body.score).toBe(91);
      expect(body.fullName).toBe("acme/api");
    }
    expect(listings).toHaveLength(1);
  });

  it("answers only for a repository the caller's installation covers", async () => {
    const { app, env, cookie } = await harness();
    const response = await app.request("/api/me/repos/acme/other/latest", { headers: { cookie } }, env);
    expect(response.status).toBe(404);
  });
});

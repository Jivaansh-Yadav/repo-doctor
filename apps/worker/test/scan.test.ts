/**
 * The whole-repository scan: the one path that gives an installed repository its first metrics.
 *
 * Three contracts matter and each is asserted here rather than assumed:
 *   - the view reads GitHub's tree and nothing else, and says so when it has to stop early;
 *   - the pass stores a `manual` review the dashboard's `latestScan` can find;
 *   - the route only lets a caller scan what their own installation covers.
 */

import { describe, expect, it } from "vitest";
import { githubRepoView } from "../src/repo-view.js";
import { meteredOsv, meteredRegistry, scanBudgetFrom, SubrequestBudgetSpent } from "../src/budget.js";
import { scanRepository } from "../src/repo-scan.js";
import { createApp } from "../src/index.js";
import type { Env } from "../src/env.js";
import { memoryStore } from "../src/store.js";
import type { ScanJob } from "../src/jobs.js";
import type { GhClient } from "@repo-doctor/github";
import type { InstallationRepo } from "../src/auth-routes.js";
import { SESSION_COOKIE, signSessionId } from "../src/auth.js";

const SHA = "a".repeat(40);

function fakeClient(files: Record<string, string>, options: { truncated?: boolean } = {}) {
  const reads: string[] = [];
  const client: GhClient = {
    async request<T>(route: string, params?: Record<string, unknown>): Promise<{ status: number; data: T; headers: Record<string, string> }> {
      const raw = (data: unknown) => ({ status: 200, data: data as T, headers: {} });

      if (route === "GET /repos/{owner}/{repo}/git/trees/{tree_sha}") {
        return raw({
          truncated: options.truncated ?? false,
          tree: Object.entries(files).map(([path, content]) => ({
            path,
            type: "blob",
            sha: "b".repeat(40),
            size: content.length,
          })),
        });
      }
      if (route === "GET /repos/{owner}/{repo}") {
        return raw({ id: 4242, default_branch: "main", private: true });
      }
      if (route === "GET /repos/{owner}/{repo}/git/ref/{ref}") {
        return raw({ object: { sha: SHA } });
      }
      if (route === "GET /repos/{owner}/{repo}/contents/{path}") {
        const path = String(params?.path ?? "");
        reads.push(path);
        if (!(path in files)) return { status: 404, data: {} as T, headers: {} };
        return raw({
          type: "file",
          path,
          encoding: "base64",
          content: Buffer.from(files[path]!, "utf8").toString("base64"),
        });
      }
      return { status: 404, data: {} as T, headers: {} };
    },
  };
  return { client, reads };
}

const TREE = {
  "package.json": JSON.stringify({ name: "demo", dependencies: { left: "1.0.0" } }),
  "src/index.ts": "export const x = 1;\n",
  "README.md": "# demo\n",
  "logo.png": "\u0000\u0001binary",
  "node_modules/left/index.js": "module.exports = 1;",
};

describe("githubRepoView", () => {
  it("lists the files a rule should see, and leaves binaries and dependencies out", async () => {
    const { client } = fakeClient(TREE);
    const built = await githubRepoView(client, { owner: "o", repo: "r", ref: SHA });

    const paths = (await built.view.files()).map((file) => file.path);
    expect(paths).toContain("src/index.ts");
    expect(paths).toContain("package.json");
    expect(paths).not.toContain("logo.png");
    expect(paths).not.toContain("node_modules/left/index.js");
    expect(built.view.kind).toBe("fs");
  });

  it("treats every line of a file as the change, which is what a full scan means", async () => {
    const { client } = fakeClient(TREE);
    const built = await githubRepoView(client, { owner: "o", repo: "r", ref: SHA });

    const added = await built.view.added("src/index.ts");
    expect(added).toEqual([{ line: 1, text: "export const x = 1;" }]);
    expect(built.view.isChanged("src/index.ts")).toBe(true);
    expect(await built.view.patch("src/index.ts")).toBeNull();
  });

  it("reads a file once, and answers null for a path it was not given", async () => {
    const { client, reads } = fakeClient(TREE);
    const built = await githubRepoView(client, { owner: "o", repo: "r", ref: SHA });

    expect(await built.view.read("README.md")).toBe("# demo\n");
    expect(await built.view.read("README.md")).toBe("# demo\n");
    expect(reads.filter((path) => path === "README.md")).toHaveLength(1);
    expect(await built.view.read("absent.ts")).toBeNull();
  });

  it("says so when GitHub truncated the tree instead of pretending it saw everything", async () => {
    const { client } = fakeClient(TREE, { truncated: true });
    const built = await githubRepoView(client, { owner: "o", repo: "r", ref: SHA });
    expect(built.notes.join(" ")).toMatch(/truncated/i);
  });

  it("stops at the read budget, reads each file at most once, and says what it skipped", async () => {
    const many: Record<string, string> = {};
    for (let index = 0; index < 20; index += 1) many[`src/f${index}.ts`] = "export const x = 1;\n";
    const { client, reads } = fakeClient(many);

    const built = await githubRepoView(client, {
      owner: "o",
      repo: "r",
      ref: SHA,
      readBudget: 5,
    });

    const contents = await Promise.all(
      Array.from({ length: 20 }, (_, index) => built.view.read(`src/f${index}.ts`)),
    );
    expect(contents.filter((text) => text !== null)).toHaveLength(5);
    expect(new Set(reads).size).toBeLessThanOrEqual(5);
    expect(built.reads.count).toBeLessThanOrEqual(5);
    expect(built.notes.join(" ")).toMatch(/Only 5 of the 20 files/);
  });

  it("reports a subrequest limit as a partial scan instead of failing the pass", async () => {
    const { client } = fakeClient(TREE);
    const limited: GhClient = {
      async request(route, params) {
        if (route === "GET /repos/{owner}/{repo}/contents/{path}") {
          throw new Error("Too many subrequests by single Worker invocation.");
        }
        return client.request(route, params);
      },
    };

    const built = await githubRepoView(limited, { owner: "o", repo: "r", ref: SHA });
    expect(await built.view.read("src/index.ts")).toBeNull();
    expect(built.notes.join(" ")).toMatch(/out of subrequests/);
  });

  /*
   * The budget is spent by two kinds of work — file reads and package lookups — and both come out of
   * one allowance, so the split is asserted here: it must add up to less than the allowance, and a
   * nonsense variable must not produce a scan that asks for nothing.
   */
  it("splits one subrequest allowance between reads and lookups, and never overbooks it", () => {
    const free = scanBudgetFrom(undefined);
    expect(free.total).toBe(32);
    expect(free.reads + free.lookups).toBeLessThan(free.total);
    expect(free.reads).toBeGreaterThan(0);
    expect(free.lookups).toBeGreaterThan(0);

    const paid = scanBudgetFrom("600");
    expect(paid.total).toBe(600);
    expect(paid.reads + paid.lookups).toBeLessThan(paid.total);
    expect(paid.reads).toBeGreaterThan(free.reads);

    // A typo, a zero and a ridiculous number all land somewhere sane.
    expect(scanBudgetFrom("0").total).toBe(32);
    expect(scanBudgetFrom("nonsense").total).toBe(32);
    expect(scanBudgetFrom("999999").total).toBe(950);
    expect(scanBudgetFrom("6").reads).toBeGreaterThan(0);
    expect(scanBudgetFrom("6").lookups).toBeGreaterThan(0);
  });

  it("stops asking OSV once the lookup allowance is spent, and says why", async () => {
    let asked = 0;
    const osv = meteredOsv(
      {
        query: async () => {
          asked += 1;
          return [];
        },
      },
      scanBudgetFrom("20"),
    );

    const allowed = scanBudgetFrom("20").lookups;
    for (let index = 0; index < allowed; index += 1) {
      await osv.query({ name: `pkg-${index}`, version: "1.0.0", ecosystem: "npm" });
    }
    expect(asked).toBe(allowed);

    const failure = await osv
      .query({ name: "one-too-many", version: "1.0.0", ecosystem: "npm" })
      .then(() => null)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SubrequestBudgetSpent);
    expect((failure as Error).message).toMatch(/SCAN_SUBREQUEST_BUDGET/);
    // The one that was refused never reached the network.
    expect(asked).toBe(allowed);
  });

  /*
   * OSV and the registry draw from the same allowance: two independent counters would let a scan
   * spend the split twice, which is how the budget is exceeded in the first place.
   */
  it("shares one allowance between OSV and the registry", async () => {
    const budget = scanBudgetFrom("20");
    let asked = 0;
    const osv = meteredOsv(
      {
        query: async () => {
          asked += 1;
          return [];
        },
      },
      budget,
    );
    const registry = meteredRegistry(
      {
        getPackage: async () => {
          asked += 1;
          return null;
        },
      },
      budget,
    );

    const allowed = budget.lookups;
    for (let index = 0; index < allowed; index += 1) {
      if (index % 2 === 0) await osv.query({ name: `pkg-${index}`, version: "1.0.0", ecosystem: "npm" });
      else await registry.getPackage(`pkg-${index}`);
    }
    expect(asked).toBe(allowed);

    await expect(registry.getPackage("one-too-many")).rejects.toBeInstanceOf(SubrequestBudgetSpent);
    expect(asked).toBe(allowed);
  });
});

describe("scanRepository", () => {
  function deps(files: Record<string, string> = TREE) {
    const { client } = fakeClient(files);
    const store = memoryStore();
    return { store, reviewDeps: { client, store, now: () => Date.parse("2026-12-08T10:00:00Z") } };
  }

  it("stores a manual pass the dashboard's latestScan can find", async () => {
    const { store, reviewDeps } = deps();
    const outcome = await scanRepository(reviewDeps, {
      owner: "o",
      repo: "r",
      installationId: 11,
      repositoryId: 4242,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.branch).toBe("main");
    expect(outcome.sha).toBe(SHA);
    expect(outcome.filesReviewed).toBe(3);

    const stored = await store.getLatestScan(4242);
    expect(stored).not.toBeNull();
    expect(stored!.pass).toBe("manual");
    expect(stored!.pullNumber).toBeNull();
    expect(stored!.ref).toBe("refs/heads/main");
    expect(stored!.commitSha).toBe(SHA);
    expect(stored!.score).toBe(outcome.score);
    expect(stored!.counts).toHaveProperty("critical");
  });

  it("keeps the score the engine computed rather than inventing one", async () => {
    const { reviewDeps } = deps({ "package.json": JSON.stringify({ name: "x" }) });
    const clean = await scanRepository(reviewDeps, {
      owner: "o",
      repo: "r",
      installationId: 11,
      repositoryId: 1,
    });

    const { reviewDeps: worse } = deps({
      "package.json": JSON.stringify({ name: "x", dependencies: { left: "1.0.0" } }),
      ".github/workflows/ci.yml": "on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm i left\n",
    });
    const flagged = await scanRepository(worse, {
      owner: "o",
      repo: "r",
      installationId: 11,
      repositoryId: 1,
    });

    expect(clean.score).toBeGreaterThanOrEqual(flagged.score);
    expect(clean.conclusion).toBeDefined();
  });
});

// ── the route ───────────────────────────────────────────────────────────────────────────────────

const SECRET = "test-session-secret";

const REPOS: Record<number, InstallationRepo[]> = {
  11: [
    { owner: "Jivaansh-Yadav", name: "r", fullName: "Jivaansh-Yadav/r", isPrivate: true },
    { owner: "other-org", name: "secret", fullName: "other-org/secret", isPrivate: true },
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

async function harness() {
  const { kv: authKv, map } = fakeKv();
  const { kv: dataKv } = fakeKv();
  const { kv: dedupe } = fakeKv();
  const store = memoryStore();
  const jobs: ScanJob[] = [];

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

  const app = createApp({
    getStore: () => store,
    auth: {
      getStore: () => store,
      listInstallationRepositories: async (_env, id) => REPOS[id] ?? [],
      lookupRepository: async (_env, _installationId, owner, repo) => ({
        id: 4242,
        private: true,
        defaultBranch: `${owner}-${repo}-main`,
      }),
      enqueue: async (_env, job) => void jobs.push(job),
      now: () => Date.parse("2026-12-08T10:00:00Z"),
    },
  });

  // A session cookie the routes will accept, without a GitHub round trip.
  const sessionId = "sess_scan";
  map.set(
    `auth:session:${sessionId}`,
    JSON.stringify({
      login: "jivaansh",
      githubId: 7,
      name: "Jivaansh",
      avatarUrl: "https://x/a.png",
      installations: [{ id: 11, account: "Jivaansh-Yadav", type: "User" }],
      createdAt: Date.parse("2026-12-08T09:00:00Z"),
    }),
  );
  const signed = await signSessionId(SECRET, sessionId);
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(signed)}`;

  return { app, env, store, jobs, cookie };
}

function postScan(
  app: ReturnType<typeof createApp>,
  env: Env,
  cookie: string,
  path = "/api/repos/Jivaansh-Yadav/r/scan",
) {
  return app.request(path, { method: "POST", headers: { cookie } }, env);
}

describe("POST /api/repos/:owner/:repo/scan", () => {
  it("queues a scan for a repository the caller's installation covers", async () => {
    const { app, env, jobs, cookie } = await harness();
    const response = await postScan(app, env, cookie);

    expect(response.status).toBe(202);
    const body = (await response.json()) as { queued: boolean; branch: string };
    expect(body.queued).toBe(true);
    expect(body.branch).toBe("Jivaansh-Yadav-r-main");
    expect(jobs).toEqual([
      {
        kind: "scan",
        installationId: 11,
        repositoryId: 4242,
        owner: "Jivaansh-Yadav",
        repo: "r",
        requestedBy: "jivaansh",
      },
    ]);
  });

  it("refuses a repository the App is not installed on", async () => {
    const { app, env, jobs, cookie } = await harness();
    const response = await postScan(app, env, cookie, "/api/repos/someone/else/scan");

    expect(response.status).toBe(404);
    expect(jobs).toHaveLength(0);
  });

  it("refuses to scan a private repository owned by a different GitHub account", async () => {
    const { app, env, jobs, cookie } = await harness();
    const response = await postScan(app, env, cookie, "/api/repos/other-org/secret/scan");

    expect(response.status).toBe(404);
    expect(jobs).toHaveLength(0);
  });

  it("stores and queues the repository the way the account spells it, not the way the URL does", async () => {
    const { app, env, store, jobs, cookie } = await harness();
    // GitHub's own listing is the authority on case; a scan posted with a different one must not
    // repaint the repository lowercase in every report and PDF that reads the record back.
    const response = await postScan(app, env, cookie, "/api/repos/jivaansh-yadav/R/scan");

    expect(response.status).toBe(202);
    const record = await store.findRepository("jivaansh-yadav/r");
    expect(record?.fullName).toBe("Jivaansh-Yadav/r");
    expect(record?.owner).toBe("Jivaansh-Yadav");
    expect(jobs[0]?.owner).toBe("Jivaansh-Yadav");
    expect(jobs[0]?.repo).toBe("r");
  });

  it("refuses a caller with no session", async () => {
    const { app, env } = await harness();
    const response = await app.request("/api/repos/Jivaansh-Yadav/r/scan", { method: "POST" }, env);
    expect(response.status).toBe(401);
  });

  it("does not queue a second scan of a repository it scanned a moment ago", async () => {
    const { app, env, jobs, cookie, store } = await harness();
    await store.saveReview({
      repositoryId: 4242,
      installationId: 11,
      owner: "Jivaansh-Yadav",
      repo: "r",
      pullNumber: null,
      headSha: SHA,
      pass: "manual",
      ref: "refs/heads/main",
      commitSha: SHA,
      agentAuthored: false,
      score: 97,
      conclusion: "success",
      counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      findings: [],
      createdAt: "2026-12-08T09:59:30Z",
    });

    const response = await postScan(app, env, cookie);
    expect(response.status).toBe(202);
    const body = (await response.json()) as { queued: boolean; score: number };
    expect(body.queued).toBe(false);
    expect(body.score).toBe(97);
    expect(jobs).toHaveLength(0);
  });
});

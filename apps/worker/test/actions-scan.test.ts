/**
 * Tests for the migrated GitHub Actions whole-repository scan flow:
 *   1. Worker `workflow_dispatch` into `repo-doctor` Actions
 *   2. Queue consumer offloading `kind: "scan"` to Actions (and recording dispatch failures)
 *   3. Authenticated `POST /api/ingest/scan` endpoint (auth, validation, storage, `runUrl` surfacing)
 *   4. Pure scan-runner helpers (env validation, metadata-only log, step summary, secret redaction)
 */

import { describe, expect, it } from "vitest";
import { dispatchScanWorkflow, parseRunnerRepo } from "../src/actions-dispatch.js";
import type { Env } from "../src/env.js";
import { createApp } from "../src/index.js";
import { ingestScanSchema, isSafeRunUrl, verifyBearerSecret } from "../src/ingest.js";
import type { QueueJob, ScanJob } from "../src/jobs.js";
import { handleQueue } from "../src/queue.js";
import { readScanStatus, recordScanFailure } from "../src/scan-status.js";
import { memoryStore } from "../src/store.js";
import {
  buildCompletedIngestPayload,
  buildCompletedLog,
  buildFailedIngestPayload,
  buildFailedLog,
  buildSafeRunUrl,
  gitAuthHeader,
  parseScanEnv,
  redactSecrets,
  renderStepSummary,
  sanitizeArtifactName,
} from "../../../scripts/scan-runner-lib.js";

const SHA = "b".repeat(40);
const RUN_URL = "https://github.com/Jivaansh-Yadav/repo-doctor/actions/runs/123456789";

function fakeKv(): KVNamespace {
  const data = new Map<string, string>();
  return {
    get: async (key: string) => data.get(key) ?? null,
    put: async (key: string, value: string) => {
      data.set(key, value);
    },
    delete: async (key: string) => {
      data.delete(key);
    },
  } as unknown as KVNamespace;
}

function fakeEnv(overrides: Partial<Env> = {}): Env {
  return {
    GITHUB_APP_ID: "1",
    GITHUB_PRIVATE_KEY: "test-key",
    GITHUB_WEBHOOK_SECRET: "test-whsec",
    DEDUPE: fakeKv(),
    REVIEW_QUEUE: {
      send: async () => undefined,
    } as unknown as Queue,
    ACTIONS_DISPATCH_TOKEN: "ghp_test_dispatch_token_123456",
    INGEST_SECRET: "super-secret-ingest-token-123456",
    SCAN_RUNNER_REPO: "Jivaansh-Yadav/repo-doctor",
    SCAN_RUNNER_WORKFLOW: "scan-runner.yml",
    SCAN_RUNNER_REF: "main",
    ...overrides,
  } as Env;
}

const SAMPLE_JOB: ScanJob = {
  kind: "scan",
  installationId: 77,
  repositoryId: 9001,
  owner: "acme",
  repo: "api",
  requestedBy: "octocat",
};

describe("dispatchScanWorkflow", () => {
  it("dispatches workflow_dispatch with validated inputs and Bearer token", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;

    const fakeFetch: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(null, { status: 204 });
    };

    const result = await dispatchScanWorkflow(fakeEnv(), SAMPLE_JOB, { fetch: fakeFetch });
    expect(result).toEqual({
      runnerRepo: "Jivaansh-Yadav/repo-doctor",
      workflow: "scan-runner.yml",
      ref: "main",
    });
    expect(seenUrl).toBe(
      "https://api.github.com/repos/Jivaansh-Yadav/repo-doctor/actions/workflows/scan-runner.yml/dispatches",
    );
    expect(seenInit?.method).toBe("POST");
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer ghp_test_dispatch_token_123456");

    const body = JSON.parse(String(seenInit?.body));
    expect(body).toEqual({
      ref: "main",
      inputs: {
        owner: "acme",
        repo: "api",
        repository_id: "9001",
        installation_id: "77",
        pass: "manual",
        requested_by: "octocat",
      },
    });
  });

  it("rejects missing ACTIONS_DISPATCH_TOKEN", async () => {
    await expect(
      dispatchScanWorkflow(fakeEnv({ ACTIONS_DISPATCH_TOKEN: "" }), SAMPLE_JOB),
    ).rejects.toThrow(/ACTIONS_DISPATCH_TOKEN/i);
  });

  it("rejects unsafe repository names and invalid runner repo strings", async () => {
    expect(() => parseRunnerRepo("not-a-repo")).toThrow();
    expect(() => parseRunnerRepo("../evil")).toThrow();
    await expect(
      dispatchScanWorkflow(fakeEnv(), { ...SAMPLE_JOB, owner: "../bad" }),
    ).rejects.toThrow(/unsafe/i);
  });

  it("surfaces GitHub HTTP failures clearly", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response("workflow not found", { status: 404 });
    await expect(
      dispatchScanWorkflow(fakeEnv(), SAMPLE_JOB, { fetch: fakeFetch }),
    ).rejects.toThrow(/HTTP 404/);
  });
});

describe("handleQueue (scan offload to GitHub Actions)", () => {
  it("dispatches scan jobs to Actions and acks without executing in-Worker scanning", async () => {
    const dispatched: ScanJob[] = [];
    let acked = 0;
    let retried = 0;

    const batch = {
      queue: "repo-doctor-review",
      messages: [
        {
          id: "m1",
          timestamp: new Date(),
          attempts: 1,
          body: SAMPLE_JOB as QueueJob,
          ack: () => {
            acked += 1;
          },
          retry: () => {
            retried += 1;
          },
        },
      ],
      ackAll: () => undefined,
      retryAll: () => undefined,
    } as unknown as MessageBatch<QueueJob>;

    await handleQueue(batch, fakeEnv(), {
      dispatchScan: async (_env, job) => {
        dispatched.push(job);
        return { runnerRepo: "Jivaansh-Yadav/repo-doctor", workflow: "scan-runner.yml", ref: "main" };
      },
    });

    expect(dispatched).toEqual([SAMPLE_JOB]);
    expect(acked).toBe(1);
    expect(retried).toBe(0);
  });

  it("records scan failure on dispatch error and acks on the second attempt", async () => {
    const env = fakeEnv();
    let acked = 0;
    let retried = 0;

    const makeBatch = (attempts: number) =>
      ({
        queue: "repo-doctor-review",
        messages: [
          {
            id: `m-${attempts}`,
            timestamp: new Date(),
            attempts,
            body: SAMPLE_JOB as QueueJob,
            ack: () => {
              acked += 1;
            },
            retry: () => {
              retried += 1;
            },
          },
        ],
        ackAll: () => undefined,
        retryAll: () => undefined,
      }) as unknown as MessageBatch<QueueJob>;

    const failing = async () => {
      throw new Error("GitHub Actions workflow_dispatch failed (HTTP 503)");
    };

    await handleQueue(makeBatch(1), env, { dispatchScan: failing });
    expect(retried).toBe(1);
    expect(acked).toBe(0);

    await handleQueue(makeBatch(2), env, { dispatchScan: failing });
    expect(acked).toBe(1);

    const status = await readScanStatus(env, SAMPLE_JOB.repositoryId);
    expect(status?.state).toBe("failed");
    expect(status?.message).toContain("HTTP 503");
  });
});

describe("POST /api/ingest/scan", () => {
  it("verifies bearer secrets in constant time and validates runUrl strictly", async () => {
    expect(await verifyBearerSecret("secret-123", "Bearer secret-123")).toBe(true);
    expect(await verifyBearerSecret("secret-123", "Bearer wrong")).toBe(false);
    expect(await verifyBearerSecret("secret-123", undefined)).toBe(false);
    expect(isSafeRunUrl(RUN_URL)).toBe(true);
    expect(isSafeRunUrl("https://evil.example/Jivaansh-Yadav/repo-doctor/actions/runs/1")).toBe(
      false,
    );
    expect(isSafeRunUrl("javascript:alert(1)")).toBe(false);
  });

  it("returns 501 when INGEST_SECRET is not configured", async () => {
    const store = memoryStore();
    const app = createApp({ getStore: () => store });
    const res = await app.request(
      "/api/ingest/scan",
      { method: "POST", body: "{}" },
      fakeEnv({ INGEST_SECRET: "" }),
    );
    expect(res.status).toBe(501);
  });

  it("rejects unauthorized requests with 401 before parsing JSON", async () => {
    const store = memoryStore();
    const app = createApp({ getStore: () => store });
    const res = await app.request(
      "/api/ingest/scan",
      {
        method: "POST",
        headers: { authorization: "Bearer wrong-secret" },
        body: "not even json",
      },
      fakeEnv(),
    );
    expect(res.status).toBe(401);
  });

  it("rejects invalid runUrl or unexpected fields (e.g. raw source code) with 400", async () => {
    const store = memoryStore();
    const app = createApp({ getStore: () => store });
    const env = fakeEnv();

    const badUrl = await app.request(
      "/api/ingest/scan",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.INGEST_SECRET}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          status: "failed",
          owner: "acme",
          repo: "api",
          repositoryId: 9001,
          installationId: 77,
          message: "boom",
          runUrl: "https://evil.example/actions/runs/1",
        }),
      },
      env,
    );
    expect(badUrl.status).toBe(400);

    const extraField = await app.request(
      "/api/ingest/scan",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.INGEST_SECRET}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          status: "completed",
          owner: "acme",
          repo: "api",
          repositoryId: 9001,
          installationId: 77,
          isPrivate: false,
          pass: "manual",
          ref: "refs/heads/main",
          commitSha: SHA,
          score: 95,
          conclusion: "success",
          counts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
          findings: [
            {
              id: "abc123",
              rule: "WEB-001",
              severity: "medium",
              path: "src/app.ts",
              line: 10,
              title: "Unsafe header",
              sourceCode: "NEVER_STORE_THIS",
            },
          ],
          runUrl: RUN_URL,
        }),
      },
      env,
    );
    expect(extraField.status).toBe(400);
  });

  it("stores completed scan metadata with runUrl, clears prior failure status, and exposes it on reports", async () => {
    const store = memoryStore();
    const app = createApp({ getStore: () => store });
    const env = fakeEnv();

    await recordScanFailure(env, 9001, "previous failure", 2);

    const ingestRes = await app.request(
      "/api/ingest/scan",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.INGEST_SECRET}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          status: "completed",
          owner: "acme",
          repo: "api",
          repositoryId: 9001,
          installationId: 77,
          isPrivate: false,
          pass: "manual",
          ref: "refs/heads/main",
          commitSha: SHA,
          score: 92,
          conclusion: "success",
          counts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
          findings: [
            {
              id: "f1",
              rule: "SEC-001",
              severity: "high",
              path: "src/config.ts",
              line: 14,
              title: "Possible secret detected",
            },
          ],
          runUrl: RUN_URL,
          createdAt: "2026-12-12T10:00:00.000Z",
          partial: null,
        }),
      },
      env,
    );
    expect(ingestRes.status).toBe(200);
    expect(await ingestRes.json()).toEqual({
      ok: true,
      status: "completed",
      score: 92,
      findings: 1,
    });

    // Previous failed scan status should have been cleared.
    expect(await readScanStatus(env, 9001)).toBeNull();

    // Public report should include the GitHub Actions runUrl.
    const reportRes = await app.request("/api/public/repos/acme/api/report", {}, env);
    expect(reportRes.status).toBe(200);
    const report = (await reportRes.json()) as { reviews: Array<{ runUrl?: string; score: number }> };
    expect(report.reviews[0]?.score).toBe(92);
    expect(report.reviews[0]?.runUrl).toBe(RUN_URL);

    // Public list should expose runUrl on latest and latestScan.
    const listRes = await app.request("/api/public/repos", {}, env);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as {
      repositories: Array<{ fullName: string; latest?: { runUrl?: string }; latestScan?: { runUrl?: string } }>;
    };
    expect(list.repositories[0]?.fullName).toBe("acme/api");
    expect(list.repositories[0]?.latestScan?.runUrl).toBe(RUN_URL);
  });

  it("records failed scan status with runUrl", async () => {
    const store = memoryStore();
    const app = createApp({ getStore: () => store });
    const env = fakeEnv();

    const res = await app.request(
      "/api/ingest/scan",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.INGEST_SECRET}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          status: "failed",
          owner: "acme",
          repo: "api",
          repositoryId: 9001,
          installationId: 77,
          message: "git clone timed out",
          runUrl: RUN_URL,
        }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const status = await readScanStatus(env, 9001);
    expect(status?.state).toBe("failed");
    expect(status?.message).toBe("git clone timed out");
    expect(status?.runUrl).toBe(RUN_URL);
  });
});

describe("scan-runner-lib helpers", () => {
  it("validates scan env and constructs safe run URLs and git auth headers", () => {
    const parsed = parseScanEnv({
      SCAN_OWNER: "acme",
      SCAN_REPO: "api",
      SCAN_REPOSITORY_ID: "9001",
      SCAN_INSTALLATION_ID: "77",
      SCAN_PASS: "manual",
      SCAN_REQUESTED_BY: "octocat",
      GITHUB_APP_ID: "123",
      GITHUB_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
      SCAN_INGEST_URL: "https://repo-doctor.example.workers.dev/",
      INGEST_SECRET: "secret-abc",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "Jivaansh-Yadav/repo-doctor",
      GITHUB_RUN_ID: "123456789",
    });

    expect(parsed.owner).toBe("acme");
    expect(parsed.repo).toBe("api");
    expect(parsed.ingestUrl).toBe("https://repo-doctor.example.workers.dev");
    expect(parsed.runUrl).toBe(RUN_URL);
    expect(gitAuthHeader("tok")).toBe(
      `Authorization: Basic ${Buffer.from("x-access-token:tok").toString("base64")}`,
    );
    expect(sanitizeArtifactName("Jivaansh-Yadav", "repo-doctor")).toBe(
      "scan-log-Jivaansh-Yadav-repo-doctor",
    );
    expect(
      buildSafeRunUrl({
        GITHUB_SERVER_URL: "https://evil.example",
        GITHUB_REPOSITORY: "a/b",
        GITHUB_RUN_ID: "1",
      }),
    ).toBeNull();
  });

  it("builds metadata-only logs, valid ingest payloads, Markdown summaries, and scrubs secrets", () => {
    const log = buildCompletedLog({
      owner: "acme",
      repo: "api",
      repositoryId: 9001,
      installationId: 77,
      isPrivate: true,
      pass: "scheduled",
      requestedBy: "schedule",
      ref: "refs/heads/main",
      commitSha: SHA,
      score: 88,
      conclusion: "success",
      counts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
      findings: [
        {
          id: "abc123",
          ruleId: "SEC-001",
          category: "secrets",
          severity: "high",
          confidence: "high",
          file: "src/secret.ts",
          line: 4,
          title: "Hardcoded token",
          why: "Tokens must not live in source",
          fixHint: "Move to env",
          pass: "scheduled",
        },
      ],
      filesScanned: 42,
      rulesRun: 97,
      durationMs: 4200,
      notes: ["All checks completed"],
      runUrl: RUN_URL,
      reportUrl: "https://repo-doctor.example.workers.dev/r/acme/api",
      scannedAt: "2026-12-12T10:00:00.000Z",
    });

    // Only minimal finding metadata (id, rule, severity, path, line, title) is stored in logs.
    expect(JSON.stringify(log)).not.toContain("Tokens must not live in source");
    expect(log.findings).toEqual([
      {
        id: "abc123",
        rule: "SEC-001",
        severity: "high",
        path: "src/secret.ts",
        line: 4,
        title: "Hardcoded token",
      },
    ]);

    const ingestPayload = buildCompletedIngestPayload(log);
    expect(ingestScanSchema.safeParse(ingestPayload).success).toBe(true);

    const summary = renderStepSummary(log);
    expect(summary).toContain("`acme/api` — **88/100**");
    expect(summary).toContain("`SEC-001`");
    expect(summary).toContain("`src/secret.ts:4`");

    const failed = buildFailedLog({
      owner: "acme",
      repo: "api",
      repositoryId: 9001,
      installationId: 77,
      isPrivate: true,
      pass: "manual",
      requestedBy: "octocat",
      durationMs: 1200,
      error: redactSecrets("clone failed with ghs_supersecrettoken1234", [
        "ghs_supersecrettoken1234",
      ]),
      runUrl: RUN_URL,
      reportUrl: null,
      scannedAt: "2026-12-12T10:00:00.000Z",
    });
    expect(failed.error).not.toContain("ghs_supersecrettoken1234");
    expect(failed.error).toContain("[REDACTED]");
    expect(ingestScanSchema.safeParse(buildFailedIngestPayload(failed)).success).toBe(true);
    expect(renderStepSummary(failed)).toContain("scan failed");
  });
});

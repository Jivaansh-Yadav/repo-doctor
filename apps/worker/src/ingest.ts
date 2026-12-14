/**
 * Authenticated scan ingest endpoint (`POST /api/ingest/scan`).
 *
 * The GitHub Actions scan runner in `repo-doctor` executes whole-repository scans and posts only
 * metadata (scores, counts, finding locations, and the GitHub Actions run URL) back here so the
 * Worker can store them and surface them in the dashboard and CLI. Source code is never accepted
 * or stored.
 */

import type { Hono } from "hono";
import { z } from "zod";
import { isSafeName } from "./api.js";
import type { Env } from "./env.js";
import { log } from "./log.js";
import type { ScanStatusStore } from "./neon-kv.js";
import { clearScanStatus, recordPartialScan, recordScanFailure } from "./scan-status.js";
import type { Store, StoredReview } from "./store.js";

const MAX_INGEST_BYTES = 2 * 1024 * 1024;
const SAFE_RUN_URL = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/actions\/runs\/\d+$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/i;

const encoder = new TextEncoder();

export function isSafeRunUrl(value: string): boolean {
  return SAFE_RUN_URL.test(value);
}

/** Constant-time bearer verification using SHA-256 digests so secret length cannot leak via timing. */
export async function verifyBearerSecret(expected: string, authorization: string | undefined): Promise<boolean> {
  if (!expected || !authorization) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  const provided = match?.[1]?.trim() ?? "";
  if (provided === "") return false;

  const [leftBuf, rightBuf] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
  ]);
  const left = new Uint8Array(leftBuf);
  const right = new Uint8Array(rightBuf);
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

const safeNameSchema = z.string().min(1).max(100).refine(isSafeName, "invalid repository name");
const runUrlSchema = z.string().max(300).refine(isSafeRunUrl, "invalid GitHub Actions run URL");

const findingSchema = z
  .object({
    id: z.string().min(1).max(64),
    rule: z.string().min(1).max(64),
    severity: z.enum(["critical", "high", "medium", "low", "info"]),
    path: z.string().min(1).max(500),
    line: z.number().int().min(0).max(1_000_000),
    title: z.string().min(1).max(500),
  })
  .strict();

const countsSchema = z
  .object({
    critical: z.number().int().min(0),
    high: z.number().int().min(0),
    medium: z.number().int().min(0),
    low: z.number().int().min(0),
    info: z.number().int().min(0),
  })
  .strict();

const baseSchema = {
  owner: safeNameSchema,
  repo: safeNameSchema,
  repositoryId: z.number().int().positive(),
  installationId: z.number().int().positive(),
  isPrivate: z.boolean().optional(),
  runUrl: runUrlSchema.optional(),
};

const completedSchema = z
  .object({
    ...baseSchema,
    status: z.literal("completed"),
    pass: z.enum(["scheduled", "manual", "local"]),
    ref: z.string().min(1).max(256),
    commitSha: z.string().regex(COMMIT_SHA, "commitSha must be a 40-character hex SHA"),
    score: z.number().min(0).max(100),
    conclusion: z.enum(["success", "failure", "neutral"]),
    counts: countsSchema,
    findings: z.array(findingSchema).max(500),
    createdAt: z.string().datetime().optional(),
    partial: z.string().min(1).max(300).nullable().optional(),
  })
  .strict();

const failedSchema = z
  .object({
    ...baseSchema,
    status: z.literal("failed"),
    message: z.string().min(1).max(300),
  })
  .strict();

export const ingestScanSchema = z.discriminatedUnion("status", [completedSchema, failedSchema]);

export type IngestScanPayload = z.infer<typeof ingestScanSchema>;

export interface IngestDeps {
  getStore: (env: Env) => Store;
  getScanStatus?: (env: Env) => ScanStatusStore | null;
}

export function registerIngestRoutes(app: Hono<{ Bindings: Env }>, deps: IngestDeps): void {
  app.post("/api/ingest/scan", async (c) => {
    const secret = c.env.INGEST_SECRET?.trim() ?? "";
    if (secret === "") {
      return c.json({ error: "scan ingest is not configured" }, 501);
    }

    const declared = Number(c.req.header("content-length") ?? Number.NaN);
    if (Number.isFinite(declared) && declared > MAX_INGEST_BYTES) {
      return c.json({ error: "payload too large" }, 413);
    }

    const authorized = await verifyBearerSecret(secret, c.req.header("authorization"));
    if (!authorized) {
      log("warn", "rejected scan ingest", { reason: "unauthorized" });
      return c.json({ error: "unauthorized" }, 401);
    }

    const raw = await c.req.text();
    if (raw.length > MAX_INGEST_BYTES) {
      return c.json({ error: "payload too large" }, 413);
    }

    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: "payload is not valid JSON" }, 400);
    }

    const parsed = ingestScanSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: "invalid scan ingest payload",
          issues: parsed.error.issues.slice(0, 5).map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        400,
      );
    }

    const data = parsed.data;
    const fullName = `${data.owner}/${data.repo}`;

    const statusStore = deps.getScanStatus?.(c.env) ?? null;

    if (data.status === "failed") {
      await recordScanFailure(c.env, data.repositoryId, data.message, 1, data.runUrl);
      await statusStore
        ?.record({
          repositoryId: data.repositoryId,
          owner: data.owner,
          repo: data.repo,
          status: "failed",
          message: data.message,
          requestedBy: "github-actions",
          ...(data.runUrl ? { runUrl: data.runUrl } : {}),
        })
        .catch(() => undefined);
      log("warn", "scan failed in github actions", {
        repo: fullName,
        runUrl: data.runUrl,
        error: data.message,
      });
      return c.json({ ok: true, status: "failed" });
    }

    const store = deps.getStore(c.env);
    const existing = await store.findRepository(fullName).catch(() => null);
    const isPrivate = data.isPrivate ?? existing?.isPrivate ?? false;

    await store.upsertRepository({
      id: data.repositoryId,
      owner: data.owner,
      name: data.repo,
      fullName,
      installationId: data.installationId,
      isPrivate,
      isPublic: !isPrivate,
    });

    const review: StoredReview = {
      repositoryId: data.repositoryId,
      installationId: data.installationId,
      owner: data.owner,
      repo: data.repo,
      pullNumber: null,
      headSha: data.commitSha,
      pass: data.pass,
      ref: data.ref,
      commitSha: data.commitSha,
      agentAuthored: false,
      score: Math.round(data.score),
      conclusion: data.conclusion,
      counts: data.counts,
      findings: data.findings,
      createdAt: data.createdAt ?? new Date().toISOString(),
      ...(data.runUrl === undefined ? {} : { runUrl: data.runUrl }),
    };

    await store.saveReview(review);

    if (typeof data.partial === "string" && data.partial.length > 0) {
      await recordPartialScan(c.env, data.repositoryId, data.partial, data.runUrl);
      await statusStore
        ?.record({
          repositoryId: data.repositoryId,
          owner: data.owner,
          repo: data.repo,
          status: "partial",
          message: data.partial,
          requestedBy: "github-actions",
          ...(data.runUrl ? { runUrl: data.runUrl } : {}),
        })
        .catch(() => undefined);
    } else {
      await clearScanStatus(c.env, data.repositoryId);
      await statusStore
        ?.record({
          repositoryId: data.repositoryId,
          owner: data.owner,
          repo: data.repo,
          status: "completed",
          message: `Completed scan (${review.score}/100, ${data.findings.length} findings).`,
          requestedBy: "github-actions",
          ...(data.runUrl ? { runUrl: data.runUrl } : {}),
        })
        .catch(() => undefined);
    }

    log("info", "scan ingested from github actions", {
      repo: fullName,
      pass: data.pass,
      sha: data.commitSha.slice(0, 7),
      score: review.score,
      findings: data.findings.length,
      runUrl: data.runUrl,
    });

    return c.json({
      ok: true,
      status: "completed",
      score: review.score,
      findings: data.findings.length,
    });
  });
}

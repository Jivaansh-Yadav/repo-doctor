/**
 * Migrate live scanned repository metadata and review history from the existing deployed
 * repo-doctor public API (or a custom SOURCE_API_URL) into Neon Postgres tables via standard `pg`.
 *
 * Idempotent: safe to re-run at any time (`ON CONFLICT DO UPDATE`).
 */

import { config as loadEnv } from "dotenv";
import { createHash } from "node:crypto";
import { createNeonStore, createPgPool } from "../apps/worker/src/neon-store.js";
import type { Conclusion, StoredFinding, StoredPass } from "../apps/worker/src/store.js";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

const SOURCE_API_URL = (
  process.env.SOURCE_API_URL ?? "https://repo-doctor.jivaanshyadav.workers.dev"
).replace(/\/+$/, "");

interface PublicListResponse {
  repositories: Array<{
    owner: string;
    name: string;
    fullName: string;
    isPrivate: boolean;
  }>;
}

interface PublicReportResponse {
  repository: {
    owner: string;
    name: string;
    fullName: string;
    isPrivate: boolean;
  };
  reviews: Array<{
    pullNumber: number | null;
    headSha: string;
    commitSha: string;
    pass: StoredPass;
    ref: string;
    agentAuthored: boolean;
    score: number;
    conclusion: Conclusion;
    counts: Record<"critical" | "high" | "medium" | "low" | "info", number>;
    createdAt: string;
    findings: StoredFinding[];
    runUrl?: string;
  }>;
}

function deterministicRepoId(fullName: string): number {
  const digest = createHash("sha256").update(fullName.toLowerCase()).digest();
  // Positive 50-bit integer that fits cleanly in JS safe integer & Postgres BIGINT.
  return Number(digest.readBigUInt64BE(0) & BigInt("0x3ffffffffffff")) + 1;
}

async function resolveGithubRepoId(owner: string, name: string): Promise<number> {
  try {
    const res = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
      {
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "repo-doctor-pg-migrator",
        },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (res.ok) {
      const data = (await res.json()) as { id?: number };
      if (typeof data.id === "number" && data.id > 0) return data.id;
    }
  } catch {
    // Fall back to deterministic ID if GitHub API is rate-limited or unreachable.
  }
  return deterministicRepoId(`${owner}/${name}`);
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required in .env.local or .env");
  }

  const pool = createPgPool(connectionString, { max: 4 });
  const store = createNeonStore({ connectionString, db: pool });

  try {
    console.log(`[migrate-repo-data] fetching scanned repositories from ${SOURCE_API_URL}`);
    const listRes = await fetch(`${SOURCE_API_URL}/api/public/repos`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!listRes.ok) {
      throw new Error(`Failed to fetch public repos from ${SOURCE_API_URL} (HTTP ${listRes.status})`);
    }

    const { repositories } = (await listRes.json()) as PublicListResponse;
    console.log(`[migrate-repo-data] discovered ${repositories.length} repository record(s)`);

    let totalReviews = 0;

    for (const repo of repositories) {
      const existing = await store.findRepository(repo.fullName);
      const repositoryId = existing?.id ?? (await resolveGithubRepoId(repo.owner, repo.name));
      const installationId = existing?.installationId ?? 0;

      await store.upsertRepository({
        id: repositoryId,
        owner: repo.owner,
        name: repo.name,
        fullName: repo.fullName,
        installationId,
        isPrivate: repo.isPrivate,
        isPublic: !repo.isPrivate,
      });

      const reportRes = await fetch(
        `${SOURCE_API_URL}/api/public/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/report`,
        {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!reportRes.ok) {
        console.warn(`[migrate-repo-data] skipped report for ${repo.fullName} (HTTP ${reportRes.status})`);
        continue;
      }

      const report = (await reportRes.json()) as PublicReportResponse;
      for (const review of report.reviews) {
        await store.saveReview({
          repositoryId,
          installationId,
          owner: report.repository.owner,
          repo: report.repository.name,
          pullNumber: review.pullNumber,
          headSha: review.headSha,
          pass: review.pass,
          ref: review.ref ?? "",
          commitSha: review.commitSha || review.headSha,
          agentAuthored: review.agentAuthored === true,
          score: review.score,
          conclusion: review.conclusion,
          counts: review.counts,
          findings: review.findings,
          createdAt: review.createdAt,
          ...(review.runUrl ? { runUrl: review.runUrl } : {}),
        });
        totalReviews += 1;
      }

      console.log(
        `[migrate-repo-data] migrated ${repo.fullName} (id=${repositoryId}): ${report.reviews.length} review(s)`,
      );
    }

    const { rows: repoCountRows } = await pool.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM repositories",
    );
    const { rows: reviewCountRows } = await pool.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM reviews",
    );

    console.log(
      `[migrate-repo-data] complete — migrated ${repositories.length} repos & ${totalReviews} reviews; Neon totals: repositories=${repoCountRows[0]?.count ?? 0}, reviews=${reviewCountRows[0]?.count ?? 0}`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(
    "[migrate-repo-data] failed:",
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
});

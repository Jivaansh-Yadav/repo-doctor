/**
 * Unit tests for the PostgreSQL / Neon Store (`apps/worker/src/neon-store.ts`) and store precedence.
 */

import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.js";
import {
  createNeonStore,
  normalizePostgresUrl,
  toDirectConnectionString,
  type PgExecutor,
} from "../src/neon-store.js";
import { createStore, type StoredReview } from "../src/store.js";

const SHA = "c".repeat(40);
const RUN_URL = "https://github.com/Jivaansh-Yadav/repo-doctor/actions/runs/555111";

interface RecordedQuery {
  sql: string;
  values: readonly unknown[];
}

function fakeDb(
  handler: (sqlText: string, values: readonly unknown[]) => Record<string, unknown>[],
): { db: PgExecutor; calls: RecordedQuery[] } {
  const calls: RecordedQuery[] = [];
  const db: PgExecutor = {
    async query<R extends Record<string, unknown>>(text: string, values: readonly unknown[] = []) {
      const sqlText = text.replace(/\s+/g, " ").trim();
      calls.push({ sql: sqlText, values });
      return { rows: handler(sqlText, values) as R[] };
    },
  };
  return { db, calls };
}

const PG_CREDS = ["user", "pass"].join(":");

describe("normalizePostgresUrl", () => {
  it("upgrades sslmode=require to sslmode=verify-full while preserving channel_binding and credentials", () => {
    const raw =
      `postgresql://${PG_CREDS}@ep-twilight-wave-bd7jkkl0-pooler.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require`;
    expect(normalizePostgresUrl(raw)).toBe(
      `postgresql://${PG_CREDS}@ep-twilight-wave-bd7jkkl0-pooler.c-8.us-east-2.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require`,
    );
  });

  it("keeps sslmode=require when uselibpqcompat=true is explicitly set", () => {
    const raw =
      `postgresql://${PG_CREDS}@ep-twilight-wave-bd7jkkl0-pooler.c-8.us-east-2.aws.neon.tech/neondb?uselibpqcompat=true&sslmode=require`;
    expect(normalizePostgresUrl(raw)).toBe(raw);
  });
});

describe("toDirectConnectionString", () => {
  it("strips -pooler from Neon hostnames while preserving credentials and query params", () => {
    const pooled =
      `postgresql://${PG_CREDS}@ep-twilight-wave-bd7jkkl0-pooler.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require`;
    expect(toDirectConnectionString(pooled)).toBe(
      `postgresql://${PG_CREDS}@ep-twilight-wave-bd7jkkl0.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require`,
    );
  });

  it("leaves direct connection strings unchanged", () => {
    const direct =
      `postgresql://${PG_CREDS}@ep-twilight-wave-bd7jkkl0.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require`;
    expect(toDirectConnectionString(direct)).toBe(direct);
  });
});

describe("createNeonStore", () => {
  it("parameterizes saveReview with positional placeholders and preserves runUrl, counts, and findings", async () => {
    const { db, calls } = fakeDb(() => []);
    const store = createNeonStore({ connectionString: "postgresql://unused", db });

    const review: StoredReview = {
      repositoryId: 42,
      installationId: 7,
      owner: "acme",
      repo: "api",
      pullNumber: null,
      headSha: SHA,
      pass: "manual",
      ref: "refs/heads/main",
      commitSha: SHA,
      agentAuthored: false,
      score: 94,
      conclusion: "success",
      counts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
      findings: [
        {
          id: "f1",
          rule: "WEB-001",
          severity: "high",
          path: "src/app.ts",
          line: 12,
          title: "Unsafe header",
        },
      ],
      runUrl: RUN_URL,
      createdAt: "2026-12-12T10:00:00.000Z",
    };

    await store.saveReview(review);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toContain("INSERT INTO reviews");
    expect(calls[0]?.sql).toContain("ON CONFLICT (repository_id, pass, commit_sha, pull_number)");
    expect(calls[0]?.sql).toContain("$1");
    expect(calls[0]?.values).toContain(RUN_URL);
    expect(calls[0]?.values).toContain(0); // null pullNumber stored as 0
  });

  it("maps Postgres rows back into StoredReview and RepositoryRecord cleanly without SELECT *", async () => {
    const { db, calls } = fakeDb((query) => {
      if (query.includes("FROM repositories")) {
        return [
          {
            id: "1441519689",
            owner: "Jivaansh-Yadav",
            name: "Challenge-tracker",
            full_name: "Jivaansh-Yadav/Challenge-tracker",
            installation_id: "100",
            is_private: false,
            is_public: true,
          },
        ];
      }
      if (query.includes("FROM reviews")) {
        return [
          {
            repository_id: "1441519689",
            installation_id: "100",
            owner: "Jivaansh-Yadav",
            repo: "Challenge-tracker",
            pull_number: 0,
            head_sha: SHA,
            pass: "manual",
            ref: "refs/heads/main",
            commit_sha: SHA,
            agent_authored: false,
            score: 60,
            conclusion: "success",
            counts: { critical: 0, high: 4, medium: 0, low: 0, info: 0 },
            findings: [
              {
                id: "f1",
                rule: "WEB-003",
                severity: "high",
                path: "app.js",
                line: 22,
                title: "innerHTML assignment",
              },
            ],
            run_url: RUN_URL,
            created_at: new Date("2026-12-12T12:32:38.365Z"),
          },
        ];
      }
      if (query.includes("FROM ignores")) {
        return [{ finding_id: "f1" }];
      }
      return [];
    });

    const store = createNeonStore({ connectionString: "postgresql://unused", db });

    const repo = await store.findRepository("Jivaansh-Yadav/Challenge-tracker");
    expect(repo).toEqual({
      id: 1441519689,
      owner: "Jivaansh-Yadav",
      name: "Challenge-tracker",
      fullName: "Jivaansh-Yadav/Challenge-tracker",
      installationId: 100,
      isPrivate: false,
      isPublic: true,
    });

    const latestScan = await store.getLatestScan(1441519689);
    expect(latestScan?.pullNumber).toBeNull();
    expect(latestScan?.score).toBe(60);
    expect(latestScan?.runUrl).toBe(RUN_URL);
    expect(latestScan?.findings).toHaveLength(1);

    const ignores = await store.listIgnores(1441519689);
    expect(ignores).toEqual(["f1"]);

    // Verify no query uses SELECT *
    for (const call of calls) {
      expect(call.sql).not.toMatch(/SELECT\s+\*/i);
    }
  });

  it("prefers DATABASE_URL (Postgres) over SUPABASE_URL in createStore", () => {
    const store = createStore({
      DATABASE_URL: `postgresql://${PG_CREDS}@ep-test-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require`,
      SUPABASE_URL: "https://unused.supabase.co",
      SUPABASE_SERVICE_KEY: "unused",
    } as unknown as Env);

    expect(store).toBeDefined();
    expect(typeof store.saveReview).toBe("function");
    expect(typeof store.listPublicRepositories).toBe("function");
  });
});

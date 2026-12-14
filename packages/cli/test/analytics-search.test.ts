import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/index.js";
import type { Io } from "../src/io.js";
import { VERSION } from "../src/version.js";

function makeIo(env: Record<string, string> = {}): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (line: string) => out.push(line),
      err: (line: string) => err.push(line),
      colour: false,
      env: { REPO_DOCTOR_API: "https://api.example.test", REPO_DOCTOR_CONFIG: "/tmp/nonexistent-rd-creds.json", ...env },
      now: () => new Date("2026-04-05T12:00:00.000Z"),
    },
  };
}

describe("CLI search & analytics commands (v0.7.0)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports version 0.7.0", async () => {
    const { io, out } = makeIo();
    const code = await run(["--version"], io, process.cwd());
    expect(code).toBe(0);
    expect(out.join("\n").trim()).toBe("0.7.0");
    expect(VERSION).toBe("0.7.0");
  });

  it("searches public repositories via /api/public/repos/search", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        expect(String(url)).toContain("/api/public/repos/search?q=doctor");
        return new Response(
          JSON.stringify({
            query: "doctor",
            repositories: [
              {
                owner: "acme",
                name: "repo-doctor",
                fullName: "acme/repo-doctor",
                isPrivate: false,
                latestScan: {
                  score: 96,
                  findings: 0,
                  counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
                  createdAt: "2026-04-05T00:00:00.000Z",
                },
                latest: null,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const { io, out } = makeIo();
    const code = await run(["search", "doctor", "--format", "json"], io, process.cwd());
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join("\n")) as { count: number; repositories: Array<{ fullName: string }> };
    expect(parsed.count).toBe(1);
    expect(parsed.repositories[0]?.fullName).toBe("acme/repo-doctor");
  });

  it("computes composite main, commit, PR, and branchwise analytics via `analytics`", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        expect(String(url)).toContain("/api/public/repos/acme/web/report");
        return new Response(
          JSON.stringify({
            repository: { owner: "acme", name: "web", fullName: "acme/web", isPrivate: false },
            reviews: [
              {
                pullNumber: null,
                headSha: "aaaaaaa111111111111111111111111111111111",
                commitSha: "aaaaaaa111111111111111111111111111111111",
                pass: "manual",
                ref: "refs/heads/main",
                score: 94,
                conclusion: "success",
                counts: { critical: 0, high: 0, medium: 2, low: 0, info: 0 },
                findings: [{ id: "1" }, { id: "2" }],
                createdAt: "2026-04-05T10:00:00.000Z",
              },
              {
                pullNumber: 14,
                headSha: "bbbbbbb222222222222222222222222222222222",
                commitSha: "bbbbbbb222222222222222222222222222222222",
                pass: "pr",
                ref: "refs/heads/feat/login",
                score: 82,
                conclusion: "neutral",
                counts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
                findings: [{ id: "3" }],
                createdAt: "2026-04-04T10:00:00.000Z",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const { io, out } = makeIo();
    const code = await run(["analytics", "acme/web", "--view", "all"], io, process.cwd());
    expect(code).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("Main Analytics (main)");
    expect(text).toContain("Summation Math");
    expect(text).toContain("PR Analytics (1 PRs / 1 runs)");
    expect(text).toContain("Branchwise Analytics (2 branches)");
  });
});

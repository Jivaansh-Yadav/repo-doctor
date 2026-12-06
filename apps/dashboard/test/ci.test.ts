import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, fetchChecks, fetchWorkflows } from "../src/api.js";

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response;
}

function run(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: "CI",
    event: "push",
    head_branch: "main",
    status: "completed",
    conclusion: "success",
    run_started_at: "2026-12-05T10:00:00Z",
    updated_at: "2026-12-05T10:03:34Z",
    created_at: "2026-12-05T10:00:00Z",
    html_url: "https://github.com/acme/api/actions/runs/1",
    run_number: 412,
    ...over,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchWorkflows", () => {
  it("keeps one row per workflow: the newest run", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        return jsonResponse({
          workflow_runs: [
            run({
              id: 3,
              name: "CI",
              conclusion: "failure",
              run_started_at: "2026-12-05T12:00:00Z",
              updated_at: "2026-12-05T12:03:34Z",
            }),
            run({ id: 2, name: "deploy", conclusion: "success", run_started_at: "2026-12-05T11:00:00Z" }),
            run({ id: 1, name: "CI", conclusion: "success", run_started_at: "2026-12-05T09:00:00Z" }),
          ],
        });
      }),
    );

    const rows = await fetchWorkflows("token", "acme/api");
    expect(rows.map((row) => row.name)).toEqual(["CI", "deploy"]);
    expect(rows[0]?.conclusion).toBe("failure");
    expect(rows[0]?.seconds).toBe(214);
    expect(calls[0]).toContain("https://api.github.com/repos/acme/api/actions/runs");
  });

  it("does not report a workflow as broken because a bot's pull request is waiting for approval", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          workflow_runs: [
            run({ id: 9, conclusion: "action_required", run_started_at: "2026-12-05T13:00:00Z" }),
            run({ id: 8, conclusion: "success", run_started_at: "2026-12-05T12:00:00Z" }),
          ],
        }),
      ),
    );

    const [row] = await fetchWorkflows("token", "acme/api");
    expect(row?.conclusion).toBe("success");
  });

  it("still shows a workflow whose only runs are waiting for approval", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ workflow_runs: [run({ conclusion: "action_required" })] })),
    );
    const [row] = await fetchWorkflows("token", "acme/api");
    expect(row?.conclusion).toBe("action_required");
  });
});

describe("fetchChecks", () => {
  it("reads the checks on the commit, with the time each one took", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        return jsonResponse({
          check_runs: [
            {
              id: 5,
              name: "lint · typecheck · test · bench · build",
              status: "completed",
              conclusion: "success",
              started_at: "2026-12-05T10:00:00Z",
              completed_at: "2026-12-05T10:03:07Z",
              html_url: "https://github.com/acme/api/actions/runs/1/job/2",
              details_url: "https://github.com/acme/api/actions/runs/1/job/2",
              app: { name: "GitHub Actions" },
              output: { title: "899 tests passed", summary: null },
            },
            {
              id: 6,
              name: "smoke test",
              status: "completed",
              conclusion: "skipped",
              started_at: "2026-12-05T10:03:10Z",
              completed_at: "2026-12-05T10:03:09Z",
              html_url: null,
              details_url: null,
              app: null,
              output: null,
            },
          ],
        });
      }),
    );

    const checks = await fetchChecks("token", "acme/api", "abc123");
    expect(calls[0]).toContain("/repos/acme/api/commits/abc123/check-runs");
    expect(checks[0]).toMatchObject({ name: "lint · typecheck · test · bench · build", seconds: 187, detail: "899 tests passed" });
    // A skipped check has no duration to report, and the row should not claim it took 0 seconds.
    expect(checks[1]?.seconds).toBeNull();
    expect(checks[1]?.url).toBeNull();
  });

  it("turns a refusal into a message that says what to do", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ message: "Resource not accessible by integration" }, 403)));
    await expect(fetchChecks("token", "acme/api", "abc123")).rejects.toBeInstanceOf(ApiError);
    await expect(fetchChecks("token", "acme/api", "abc123")).rejects.toMatchObject({ status: 403 });
  });
});

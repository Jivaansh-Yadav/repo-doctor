import { describe, expect, it } from "vitest";
import { HEALTH_MARKER, parseHealthSnapshot, snapshotOf, type Finding } from "@repo-doctor/core";
import type { GhClient, GhResponse } from "@repo-doctor/github";
import { isClean, publishHealthIssue, recordHealthIssue, type HealthIssueTarget } from "../src/health-issue.js";

type Handler = (params: Record<string, unknown>) => { status?: number; data: unknown };

function fakeClient(handlers: Record<string, Handler>) {
  const calls: Array<{ route: string; params: Record<string, unknown> }> = [];
  const client: GhClient = {
    async request<T>(route: string, params: Record<string, unknown> = {}): Promise<GhResponse<T>> {
      calls.push({ route, params });
      const handler = handlers[route];
      if (handler === undefined) throw new Error(`unexpected request: ${route}`);
      const result = handler(params);
      return { status: result.status ?? 200, data: result.data as T, headers: {} };
    },
  };
  return { client, calls };
}

function finding(over: Partial<Finding> = {}): Finding {
  return {
    id: "a770169fbdd33a23",
    ruleId: "SEC-009",
    category: "secrets",
    severity: "high",
    confidence: "high",
    file: ".env",
    line: 9,
    title: "Database URL with a password committed",
    why: "Anyone with the repository can read the database.",
    fixHint: "Rotate the password and load it from the environment.",
    pass: "manual",
    ...over,
  };
}

function target(over: Partial<HealthIssueTarget> = {}): HealthIssueTarget {
  return {
    owner: "acme",
    repo: "exam-timer",
    branch: "main",
    sha: "1df486aa8b5ff7a046ae9bffd2ba9c4b625445e0",
    score: 80,
    conclusion: "success",
    findings: [finding()],
    notes: [],
    openIssue: true,
    now: () => Date.UTC(2026, 4, 20, 12),
    ...over,
  };
}

/** An issue body as the previous scan would have left it, for the trend and the duplicate rules. */
function existingBody(score: number, ids: string[]): string {
  const snapshot = snapshotOf({
    score,
    conclusion: "success",
    findings: ids.map((id, index) => finding({ id, line: index + 1 })),
    headSha: "0".repeat(40),
    at: new Date(Date.UTC(2026, 4, 13, 12)),
  });
  return [
    `## Repo health: ${score}/100`,
    "",
    `${HEALTH_MARKER} ${JSON.stringify(snapshot)} -->`,
  ].join("\n");
}

function issue(number: number, body: string, over: Record<string, unknown> = {}) {
  return { number, title: "Repo health", body, state: "open", ...over };
}

const LIST = "GET /repos/{owner}/{repo}/issues";
const CREATE = "POST /repos/{owner}/{repo}/issues";
const PATCH = "PATCH /repos/{owner}/{repo}/issues/{issue_number}";

describe("a hosted scan leaves an issue behind", () => {
  it("opens one when the repository is not clean", async () => {
    const { client, calls } = fakeClient({
      [LIST]: () => ({ data: [] }),
      [CREATE]: () => ({ data: { number: 7 } }),
    });

    const outcome = await publishHealthIssue(client, target());

    expect(outcome).toMatchObject({ state: "opened", number: 7 });
    const created = calls.find((call) => call.route === CREATE);
    expect(created?.params).toMatchObject({ owner: "acme", repo: "exam-timer", labels: ["repo-doctor"] });
    expect(String(created?.params.title)).toMatch(/^Repo health: 80\/100/);
    // The body is the same artefact the Action writes, marker included: one format, two surfaces.
    expect(String(created?.params.body)).toContain(HEALTH_MARKER);
    expect(String(created?.params.body)).toContain("Database URL with a password committed");
    // And it says which scanner keeps it current, so a reader knows what touched their issue.
    expect(String(created?.params.body)).toContain("the repo-doctor app");
  });

  it("rewrites the issue it already has instead of opening a second one", async () => {
    const { client, calls } = fakeClient({
      [LIST]: () => ({ data: [issue(12, existingBody(72, ["0ld0ld0ld0ld0ld0"]))] }),
      [PATCH]: () => ({ data: { number: 12 } }),
    });

    const outcome = await publishHealthIssue(client, target());

    expect(outcome).toMatchObject({ state: "updated", number: 12 });
    const patched = calls.find((call) => call.route === PATCH);
    expect(patched?.params.issue_number).toBe(12);
    expect(patched?.params.state).toBeUndefined();
    // Read back the previous score from the marker, so the title can carry the trend.
    expect(String(patched?.params.title)).toContain("▲");
  });

  it("closes the issue when the repository comes back clean", async () => {
    const { client, calls } = fakeClient({
      [LIST]: () => ({ data: [issue(12, existingBody(80, ["a770169fbdd33a23"]))] }),
      [PATCH]: () => ({ data: { number: 12 } }),
    });

    const outcome = await publishHealthIssue(
      client,
      target({ score: 100, conclusion: "success", findings: [] }),
    );

    expect(outcome).toMatchObject({ state: "resolved", number: 12 });
    const patched = calls.find((call) => call.route === PATCH);
    expect(patched?.params.state).toBe("closed");
    expect(calls.some((call) => call.route === CREATE)).toBe(false);
  });

  it("reports a partial pass without letting it close anything", async () => {
    const { client, calls } = fakeClient({
      [LIST]: () => ({ data: [issue(12, existingBody(80, ["a770169fbdd33a23"]))] }),
      [PATCH]: () => ({ data: { number: 12 } }),
    });

    const outcome = await publishHealthIssue(
      client,
      target({ score: 100, findings: [], partial: true }),
    );

    // Nothing found in the part of the tree it read is not proof that the tree is clean.
    expect(outcome.state).toBe("updated");
    expect(calls.find((call) => call.route === PATCH)?.params.state).toBeUndefined();
  });

  it("does not open one for a clean repository that never had one", async () => {
    const { client, calls } = fakeClient({ [LIST]: () => ({ data: [] }) });

    const outcome = await publishHealthIssue(client, target({ score: 100, findings: [] }));

    expect(outcome).toMatchObject({ state: "skipped", reason: "nothing to report" });
    expect(calls).toHaveLength(1);
  });

  it("closes duplicates so two reports cannot diverge", async () => {
    const { client, calls } = fakeClient({
      [LIST]: () => ({
        data: [issue(12, existingBody(72, ["aaa"])), issue(15, existingBody(70, ["bbb"]))],
      }),
      [PATCH]: (params) => ({ data: { number: params.issue_number } }),
    });

    await publishHealthIssue(client, target());

    const closed = calls.filter((call) => call.route === PATCH && call.params.state === "closed");
    expect(closed.map((call) => call.params.issue_number)).toEqual([15]);
  });

  it("is off when the repository turned it off", async () => {
    const { client, calls } = fakeClient({});

    const outcome = await publishHealthIssue(client, target({ openIssue: false }));

    expect(outcome.state).toBe("skipped");
    expect(calls).toHaveLength(0);
  });

  it("never fails the scan that produced it", async () => {
    const { client, calls } = fakeClient({
      [LIST]: () => ({ status: 403, data: { message: "Resource not accessible by integration" } }),
    });

    const { outcome, note } = await recordHealthIssue(client, target());

    // A read failure on the issue list is reported, not thrown: the scan already succeeded.
    expect(outcome).toBeNull();
    expect(note).toContain("issues: write");
    // And it does not guess: a list it cannot read is not a reason to open a second report.
    expect(calls.some((call) => call.route === CREATE)).toBe(false);
  });

  it("counts a repository as clean only when both the score and the findings agree", () => {
    expect(isClean(100, [])).toBe(true);
    expect(isClean(100, [finding()])).toBe(false);
    expect(isClean(99, [])).toBe(false);
  });

  it("writes a snapshot the next scan can read back", async () => {
    let written = "";
    const { client } = fakeClient({
      [LIST]: () => ({ data: [] }),
      [CREATE]: (params) => {
        written = String(params.body);
        return { data: { number: 3 } };
      },
    });

    await publishHealthIssue(client, target());

    const snapshot = parseHealthSnapshot(written);
    expect(snapshot?.score).toBe(80);
    expect(snapshot?.ids).toEqual(["a770169fbdd33a23"]);
  });
});

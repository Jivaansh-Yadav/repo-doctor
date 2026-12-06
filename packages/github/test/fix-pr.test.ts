/**
 * The fix pull request. What matters here is what the module does *not* do: no merge endpoint, no
 * commit on the base branch, and no second pull request on a day that already has one.
 */

import { describe, expect, it } from "vitest";
import { fixBranchName, openFixPullRequest } from "../src/fix-pr.js";
import { callsTo, fakeGh, type FakeGh } from "./fake.js";

const BASE_SHA = "a".repeat(40);
const TREE_SHA = "b".repeat(40);
const BLOB_SHA = "c".repeat(40);
const COMMIT_SHA = "d".repeat(40);

const args = {
  owner: "acme",
  repo: "api",
  base: "main",
  baseSha: BASE_SHA,
  title: "chore: apply the safe dependency upgrades",
  body: "Mechanical fixes only.",
  files: [{ path: "package.json", content: "{}" }],
  label: "repo-doctor:fix",
  now: new Date("2026-12-06T09:00:00Z"),
};

/** A client that answers the whole happy path. */
function happyGh(
  overrides: (route: string) => Partial<{ status: number; data: unknown }> | undefined = () =>
    undefined,
): FakeGh {
  return fakeGh((route) => {
    const override = overrides(route);
    if (override) return override;
    if (route.includes("/git/commits/")) {
      return { status: 200, data: { sha: BASE_SHA, tree: { sha: TREE_SHA } } };
    }
    if (route.includes("/git/blobs")) return { status: 201, data: { sha: BLOB_SHA } };
    if (route.includes("/git/trees")) return { status: 201, data: { sha: TREE_SHA } };
    if (route.includes("/git/commits")) return { status: 201, data: { sha: COMMIT_SHA } };
    if (route.includes("/git/refs")) return { status: 201, data: {} };
    if (route.includes("/pulls") && route.startsWith("POST")) {
      return { status: 201, data: { number: 42, html_url: "https://github.com/acme/api/pull/42" } };
    }
    return undefined;
  });
}

describe("fixBranchName", () => {
  it("names the branch after the day, so a second run cannot propose the same fixes twice", () => {
    expect(fixBranchName(new Date("2026-12-06T23:59:00Z"))).toBe("repo-doctor/fix-2026-12-06");
  });
});

describe("openFixPullRequest", () => {
  it("commits onto the scanned commit and opens the pull request", async () => {
    const client = happyGh();
    const result = await openFixPullRequest(client, args);

    expect(result).toEqual({
      kind: "opened",
      number: 42,
      url: "https://github.com/acme/api/pull/42",
      branch: "repo-doctor/fix-2026-12-06",
      commitSha: COMMIT_SHA,
    });

    const commit = callsTo(client, "/git/commits").find((call) => call.route.startsWith("POST"));
    expect(commit?.params?.parents).toEqual([BASE_SHA]);
    expect(commit?.params?.tree).toBe(TREE_SHA);

    const tree = callsTo(client, "/git/trees")[0];
    expect(tree?.params?.base_tree).toBe(TREE_SHA);
    expect(tree?.params?.tree).toEqual([
      { path: "package.json", mode: "100644", type: "blob", sha: BLOB_SHA },
    ]);

    const ref = callsTo(client, "/git/refs")[0];
    expect(ref?.params).toMatchObject({
      ref: "refs/heads/repo-doctor/fix-2026-12-06",
      sha: COMMIT_SHA,
    });

    const pull = callsTo(client, "/pulls")[0];
    expect(pull?.route).toBe("POST /repos/{owner}/{repo}/pulls");
    expect(pull?.params).toMatchObject({
      head: "repo-doctor/fix-2026-12-06",
      base: "main",
      draft: false,
    });
  });

  it("labels the pull request", async () => {
    const client = happyGh();
    await openFixPullRequest(client, args);
    const label = callsTo(client, "/labels")[0];
    expect(label?.params).toMatchObject({ issue_number: 42, labels: ["repo-doctor:fix"] });
  });

  it("never touches a merge, an approval, or the base branch", async () => {
    const client = happyGh();
    await openFixPullRequest(client, args);

    const routes = client.calls.map((call) => call.route);
    expect(routes.some((route) => /merge|approv|reviews/i.test(route))).toBe(false);
    expect(routes.some((route) => route.startsWith("PATCH"))).toBe(false);

    // The only ref written is the fix branch, and the only pull request is a create.
    const refs = client.calls.filter((call) => call.route.includes("/git/refs"));
    expect(refs).toHaveLength(1);
    expect(String(refs[0]?.params?.ref)).toBe("refs/heads/repo-doctor/fix-2026-12-06");
  });

  it("skips when today's branch already exists instead of opening a second pull request", async () => {
    const client = happyGh((route) =>
      route.includes("/git/refs")
        ? { status: 422, data: { message: "Reference already exists" } }
        : undefined,
    );
    const result = await openFixPullRequest(client, args);

    expect(result.kind).toBe("skipped");
    expect(result.kind === "skipped" ? result.reason : "").toContain("already exists");
    expect(callsTo(client, "/pulls")).toHaveLength(0);
  });

  it("does nothing when there is nothing to fix", async () => {
    const client = happyGh();
    const result = await openFixPullRequest(client, { ...args, files: [] });
    expect(result).toEqual({
      kind: "skipped",
      reason: "there was nothing to fix",
      branch: "repo-doctor/fix-2026-12-06",
    });
    expect(client.calls).toHaveLength(0);
  });

  it("refuses to build on a commit it cannot read", async () => {
    const client = happyGh((route) =>
      route.includes("/git/commits/") ? { status: 404, data: {} } : undefined,
    );
    const result = await openFixPullRequest(client, args);
    expect(result.kind).toBe("skipped");
    expect(result.kind === "skipped" ? result.reason : "").toBe(
      "the base commit could not be read",
    );
    expect(callsTo(client, "/pulls")).toHaveLength(0);
  });

  it("stops when a blob is rejected, before any branch exists", async () => {
    const client = happyGh((route) =>
      route.includes("/git/blobs") ? { status: 422, data: {} } : undefined,
    );
    const result = await openFixPullRequest(client, args);
    expect(result.kind).toBe("skipped");
    expect(callsTo(client, "/git/refs")).toHaveLength(0);
  });
});

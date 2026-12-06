/**
 * The Action half of the auto-fix pull request: a real temporary checkout, the real engine, a fake
 * GitHub client. The cases that matter are the ones where nothing is opened.
 */

import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig, runPass, type Finding, type RuleClients } from "@repo-doctor/core";
import { fsView, scanFiles } from "@repo-doctor/node";
import { RULES } from "@repo-doctor/rules";
import { fakeGh, callsTo, type FakeGh } from "../../github/test/fake.js";
import { publishFixPullRequest, wholeFilePatch } from "../src/autofix.js";

const BASE_SHA = "a".repeat(40);
const TREE_SHA = "b".repeat(40);
const BLOB_SHA = "c".repeat(40);
const COMMIT_SHA = "d".repeat(40);

const roots: string[] = [];
afterEach(() => {
  roots.length = 0;
});

/** A checkout with one manifest. */
function workspace(manifest: string): string {
  const root = mkdtempSync(join(tmpdir(), "repo-doctor-fixpr-"));
  roots.push(root);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "package.json"), manifest);
  writeFileSync(join(root, "src", "app.ts"), "export const x = 1;\n");
  return root;
}

/** Answers like OSV: the pinned version is vulnerable, the fixed one is not. */
const vulnerable = (): RuleClients => ({
  osv: {
    async query(pkg) {
      return pkg.version === "1.6.0"
        ? [{ id: "GHSA-test", severity: "high" as const, fixedIn: "1.7.4" }]
        : [];
    },
  },
});

function github(): FakeGh {
  return fakeGh((route) => {
    if (route.includes("/git/commits/")) {
      return { status: 200, data: { sha: BASE_SHA, tree: { sha: TREE_SHA } } };
    }
    if (route.includes("/git/blobs")) return { status: 201, data: { sha: BLOB_SHA } };
    if (route.includes("/git/trees")) return { status: 201, data: { sha: TREE_SHA } };
    if (route.includes("/git/commits")) return { status: 201, data: { sha: COMMIT_SHA } };
    if (route.includes("/git/refs")) return { status: 201, data: {} };
    if (route.includes("/pulls") && route.startsWith("POST")) {
      return { status: 201, data: { number: 7, html_url: "https://github.com/acme/api/pull/7" } };
    }
    return undefined;
  });
}

const config = () => {
  const value = defaultConfig();
  // The scan runs every rule; the test's fake OSV would otherwise be asked about every dependency.
  value.rules = { "AIR-001": "off" };
  return value;
};

describe("wholeFilePatch", () => {
  it("makes every line of the file an addition, which is what a scan sees", () => {
    expect(wholeFilePatch("a\nb\n")).toBe("@@ -0,0 +1,2 @@\n+a\n+b");
  });
});

describe("publishFixPullRequest", () => {
  it("opens one pull request when the re-check agrees, and never merges it", async () => {
    const manifest = ["{", '  "dependencies": {', '    "axios": "1.6.0"', "  }", "}", ""].join(
      "\n",
    );
    const root = workspace(manifest);
    const client = github();
    const clients = vulnerable();

    // Find the problem the way the Action does: a scan of the checkout on disk.
    const scan = await scanFiles(root);
    const view = await fsView({ root, files: scan, allowExec: false });
    const first = await runPass({
      pass: "scheduled",
      view: view.view,
      config: config(),
      rules: RULES,
      clients,
      baseline: null,
    });
    const dependency = first.findings.filter((finding) => finding.ruleId === "DEP-001");
    expect(dependency).toHaveLength(1);
    expect(dependency[0]?.fix?.safety).toBe("safe");

    const outcome = await publishFixPullRequest({
      client,
      owner: "acme",
      repo: "api",
      workspace: root,
      headSha: BASE_SHA,
      base: "main",
      pass: "scheduled",
      config: config(),
      clients,
      findings: first.findings,
      now: new Date("2026-12-06T09:00:00Z"),
    });

    expect(outcome.url).toBe("https://github.com/acme/api/pull/7");
    expect(outcome.notes.join(" ")).toContain("opened a fix pull request");

    const pull = callsTo(client, "/pulls")[0];
    expect(pull?.params).toMatchObject({
      head: "repo-doctor/fix-2026-12-06",
      base: "main",
      title: expect.stringContaining("mechanical fixes"),
    });
    expect(String(pull?.params?.body)).toContain("never merged automatically");

    // The commit is a child of the scanned commit, and the patch is the upgraded manifest.
    const commit = callsTo(client, "/git/commits").find((call) => call.route.startsWith("POST"));
    expect(commit?.params?.parents).toEqual([BASE_SHA]);
    const tree = callsTo(client, "/git/trees")[0];
    expect(tree?.params?.base_tree).toBe(TREE_SHA);
    expect(String(JSON.stringify(tree?.params?.tree))).toContain("package.json");

    // No merge, no approval, no write to the base branch.
    expect(client.calls.some((call) => /merge|approv/i.test(call.route))).toBe(false);
    expect(client.calls.some((call) => call.route.startsWith("PATCH"))).toBe(false);
  });

  it("opens nothing when the re-check still reports the finding", async () => {
    const manifest = ["{", '  "dependencies": {', '    "axios": "1.6.0"', "  }", "}", ""].join(
      "\n",
    );
    const root = workspace(manifest);
    const client = github();

    // An OSV that reports the advisory for every version: the fix cannot be proven, so it is dropped.
    const blind: RuleClients = {
      osv: {
        async query() {
          return [{ id: "GHSA-test", severity: "high" as const, fixedIn: "1.7.4" }];
        },
      },
    };

    const scan = await scanFiles(root);
    const view = await fsView({ root, files: scan, allowExec: false });
    const first = await runPass({
      pass: "scheduled",
      view: view.view,
      config: config(),
      rules: RULES,
      clients: blind,
      baseline: null,
    });

    const outcome = await publishFixPullRequest({
      client,
      owner: "acme",
      repo: "api",
      workspace: root,
      headSha: BASE_SHA,
      base: "main",
      pass: "scheduled",
      config: config(),
      clients: blind,
      findings: first.findings,
    });

    expect(outcome.url).toBeNull();
    expect(outcome.notes[0]).toContain("no fix survived the re-check");
    expect(client.calls).toHaveLength(0);
  });

  it("reports a finding nobody may fix mechanically without writing anything", async () => {
    const root = workspace('{"name":"app"}\n');
    const client = github();
    const review: Finding = {
      id: "f1",
      ruleId: "SEC-001",
      category: "secrets",
      severity: "critical",
      confidence: "high",
      file: "src/app.ts",
      line: 1,
      title: "AWS access key committed",
      why: "",
      fixHint: "",
      pass: "scheduled",
    };

    const outcome = await publishFixPullRequest({
      client,
      owner: "acme",
      repo: "api",
      workspace: root,
      headSha: BASE_SHA,
      base: "main",
      pass: "scheduled",
      config: config(),
      clients: vulnerable(),
      findings: [review],
    });

    expect(outcome.url).toBeNull();
    expect(outcome.notes[0]).toContain("no finding offered a mechanical fix");
    expect(client.calls).toHaveLength(0);
  });

  it("opens nothing when the branch for today already exists", async () => {
    const root = workspace(
      ["{", '  "dependencies": {', '    "axios": "1.6.0"', "  }", "}", ""].join("\n"),
    );
    const client = fakeGh((route) => {
      if (route.includes("/git/commits/")) {
        return { status: 200, data: { sha: BASE_SHA, tree: { sha: TREE_SHA } } };
      }
      if (route.includes("/git/blobs")) return { status: 201, data: { sha: BLOB_SHA } };
      if (route.includes("/git/trees")) return { status: 201, data: { sha: TREE_SHA } };
      if (route.includes("/git/commits")) return { status: 201, data: { sha: COMMIT_SHA } };
      if (route.includes("/git/refs")) return { status: 422, data: {} };
      return undefined;
    });

    // A finding that core will refuse, so this test stays about the branch and not about the patch.
    const outcome = await publishFixPullRequest({
      client,
      owner: "acme",
      repo: "api",
      workspace: root,
      headSha: BASE_SHA,
      base: "main",
      pass: "scheduled",
      config: config(),
      clients: vulnerable(),
      findings: [],
    });

    expect(outcome.url).toBeNull();
    expect(callsTo(client, "/pulls")).toHaveLength(0);
  });
});

/**
 * A pull request made of blobs, and nothing else.
 *
 * The sequence is the same one the data branch uses — blob → tree → commit → ref — because the
 * contents API cannot create a branch whose parent is not `main`. What it adds is a pull request, a
 * label, and one rule the module enforces by not having the endpoint: there is no request here that
 * merges, approves, or pushes to the base branch. A person is the only thing that can land it.
 *
 * The branch name carries the date, so a repository that ignores the pull request does not get a new
 * one every hour: today's branch exists, the ref creation fails, and the caller is told why.
 */

import { z } from "zod";
import type { GhClient, RepoRef } from "./types.js";

export const FIX_BRANCH_PREFIX = "repo-doctor/fix-";

const createdSchema = z.object({ sha: z.string() }).passthrough();
const commitSchema = z
  .object({ sha: z.string(), tree: z.object({ sha: z.string() }).passthrough() })
  .passthrough();
const pullSchema = z
  .object({
    number: z.number(),
    html_url: z.string().optional(),
    head: z.object({ sha: z.string() }).passthrough().optional(),
  })
  .passthrough();

export interface FixPrFile {
  path: string;
  /** The whole new content of the file. */
  content: string;
}

export interface OpenFixPullRequestArgs extends RepoRef {
  /** The branch to build on, usually the default branch. */
  base: string;
  /** Head of the base branch, so the commit is a child of exactly what was scanned. */
  baseSha: string;
  /** Defaults to `repo-doctor/fix-<date>`. */
  branch?: string;
  title: string;
  body: string;
  files: readonly FixPrFile[];
  label?: string;
  /** Injected so a test is not a clock. */
  now?: Date;
}

export type OpenFixPullRequestResult =
  | { kind: "opened"; number: number; url: string; branch: string; commitSha: string }
  | { kind: "skipped"; reason: string; branch: string };

/** `repo-doctor/fix-2026-12-06`, deterministic within a day. */
export function fixBranchName(now: Date = new Date()): string {
  return FIX_BRANCH_PREFIX + now.toISOString().slice(0, 10);
}

export async function openFixPullRequest(
  client: GhClient,
  args: OpenFixPullRequestArgs,
): Promise<OpenFixPullRequestResult> {
  const branch = args.branch ?? fixBranchName(args.now);
  if (args.files.length === 0)
    return { kind: "skipped", reason: "there was nothing to fix", branch };

  // The parent commit is the one that was scanned, not whatever the branch points at now: a patch
  // built on a commit the scan never saw is a patch nobody checked.
  const parent = await client.request<unknown>(
    "GET /repos/{owner}/{repo}/git/commits/{commit_sha}",
    { owner: args.owner, repo: args.repo, commit_sha: args.baseSha },
  );
  if (parent.status !== 200) {
    return { kind: "skipped", reason: "the base commit could not be read", branch };
  }
  const parsedParent = commitSchema.safeParse(parent.data);
  if (!parsedParent.success) {
    return { kind: "skipped", reason: "the base commit could not be read", branch };
  }

  const tree: Array<{ path: string; mode: string; type: string; sha: string }> = [];
  for (const file of args.files) {
    const blob = await client.request<unknown>("POST /repos/{owner}/{repo}/git/blobs", {
      owner: args.owner,
      repo: args.repo,
      content: file.content,
      encoding: "utf-8",
    });
    const parsedBlob = createdSchema.safeParse(blob.data);
    if (blob.status !== 201 || !parsedBlob.success) {
      return { kind: "skipped", reason: `the blob for ${file.path} was rejected`, branch };
    }
    tree.push({ path: file.path, mode: "100644", type: "blob", sha: parsedBlob.data.sha });
  }

  const createdTree = await client.request<unknown>("POST /repos/{owner}/{repo}/git/trees", {
    owner: args.owner,
    repo: args.repo,
    base_tree: parsedParent.data.tree.sha,
    tree,
  });
  const parsedTree = createdSchema.safeParse(createdTree.data);
  if (createdTree.status !== 201 || !parsedTree.success) {
    return { kind: "skipped", reason: "the tree was rejected", branch };
  }

  const commit = await client.request<unknown>("POST /repos/{owner}/{repo}/git/commits", {
    owner: args.owner,
    repo: args.repo,
    message: args.title,
    tree: parsedTree.data.sha,
    parents: [args.baseSha],
  });
  const parsedCommit = createdSchema.safeParse(commit.data);
  if (commit.status !== 201 || !parsedCommit.success) {
    return { kind: "skipped", reason: "the commit was rejected", branch };
  }

  const ref = await client.request<unknown>("POST /repos/{owner}/{repo}/git/refs", {
    owner: args.owner,
    repo: args.repo,
    ref: "refs/heads/" + branch,
    sha: parsedCommit.data.sha,
  });
  if (ref.status === 422) {
    return {
      kind: "skipped",
      reason: `a ${branch} branch already exists, so today's fixes are already proposed`,
      branch,
    };
  }
  if (ref.status !== 201) return { kind: "skipped", reason: "the branch was rejected", branch };

  const pull = await client.request<unknown>("POST /repos/{owner}/{repo}/pulls", {
    owner: args.owner,
    repo: args.repo,
    title: args.title,
    body: args.body,
    head: branch,
    base: args.base,
    draft: false,
  });
  const parsedPull = pullSchema.safeParse(pull.data);
  if (pull.status !== 201 || !parsedPull.success) {
    return { kind: "skipped", reason: "the pull request was rejected", branch };
  }

  // A label that already exists is the failure mode of this call; the pull request is the point.
  if (args.label !== undefined) {
    await client.request<unknown>("POST /repos/{owner}/{repo}/issues/{issue_number}/labels", {
      owner: args.owner,
      repo: args.repo,
      issue_number: parsedPull.data.number,
      labels: [args.label],
    });
  }

  return {
    kind: "opened",
    number: parsedPull.data.number,
    url: parsedPull.data.html_url ?? "",
    branch,
    commitSha: parsedCommit.data.sha,
  };
}

/** Whether the branch carried by a previous run is still open, for the report to say so. */
export async function findOpenFixPullRequest(
  client: GhClient,
  args: RepoRef & { branch: string },
): Promise<{ number: number; url: string } | null> {
  const response = await client.request<unknown[]>("GET /repos/{owner}/{repo}/pulls", {
    owner: args.owner,
    repo: args.repo,
    state: "open",
    head: `${args.owner}:${args.branch}`,
    per_page: 1,
  });
  if (response.status !== 200 || !Array.isArray(response.data)) return null;
  const first = pullSchema
    .extend({ html_url: z.string() })
    .safeParse((response.data as unknown[])[0]);

  return first.success ? { number: first.data.number, url: first.data.html_url } : null;
}

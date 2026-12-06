/**
 * The auto-fix pull request, in the Action.
 *
 * Three things make this safe enough to switch on, and one makes it safe to ignore:
 *
 *  1. Only rules on core's `AUTO_FIX_RULES` list are applied — rules a person reviewed for being a
 *     fact rather than a judgement. Everything else is reported as "left for a person", in the body.
 *  2. The patch is re-checked by running the same engine again over the patched content. A finding
 *     that survives, or a rule that starts firing, discards the patch.
 *  3. The commit is built on the commit that was scanned, not on whatever the branch holds now.
 *
 *  ... and the pull request is never merged, by this module or anything else. There is no merge
 *  request in the code path, and the branch is named after the day so a repository that ignores the
 *  pull request is not handed a new one every hour.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as core from "@actions/core";
import {
  describePlan,
  memoryView,
  planAutoFix,
  runPass,
  wholeFilePatch as wholeFileAsPatch,
  type Config,
  type Finding,
  type Pass,
  type RuleClients,
} from "@repo-doctor/core";
import { openFixPullRequest, type GhClient } from "@repo-doctor/github";
import { RULES } from "@repo-doctor/rules";

export const FIX_PR_LABEL = "repo-doctor:fix";

/**
 * The patched file as a scan would have presented it: every line an addition, so the re-check sees
 * exactly what the original scan saw and nothing else.
 */
export function wholeFilePatch(content: string): string {
  const lines = content.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return (
    wholeFileAsPatch(lines.map((text, index) => ({ line: index + 1, text }))) ?? "@@ -0,0 +1,0 @@"
  );
}

export interface FixPrTarget {
  client: GhClient;
  owner: string;
  repo: string;
  workspace: string;
  /** Head of the scanned commit: the parent of the fix commit. */
  headSha: string;
  /** Branch the pull request targets. */
  base: string;
  pass: Pass;
  config: Config;
  clients: RuleClients;
  findings: readonly Finding[];
  /** Injected so a test is not a clock. */
  now?: Date;
}

export interface FixPrOutcome {
  url: string | null;
  notes: string[];
}

export async function publishFixPullRequest(target: FixPrTarget): Promise<FixPrOutcome> {
  const notes: string[] = [];

  const read = (path: string): string | null => {
    try {
      return readFileSync(join(target.workspace, path), "utf8");
    } catch {
      return null;
    }
  };

  const plan = await planAutoFix({
    findings: target.findings,
    read,
    recheck: async (patched) => {
      const view = memoryView(
        [...patched].map(([path, content]) => ({
          path,
          status: "modified" as const,
          patch: wholeFilePatch(content),
          content,
        })),
      );
      const again = await runPass({
        pass: target.pass,
        view,
        config: target.config,
        rules: RULES,
        clients: target.clients,
        baseline: null,
      });
      return again.findings;
    },
  });

  if (plan.changes.length === 0) {
    notes.push(`no fix pull request: ${plan.refused ?? "nothing to apply"}`);
    return { url: null, notes };
  }

  const opened = await openFixPullRequest(target.client, {
    owner: target.owner,
    repo: target.repo,
    base: target.base,
    baseSha: target.headSha,
    title: "chore: apply the mechanical fixes repo-doctor could prove",
    body: bodyFor(plan, target.pass),
    files: plan.changes.map((change) => ({ path: change.path, content: change.after })),
    label: FIX_PR_LABEL,
    ...(target.now === undefined ? {} : { now: target.now }),
  });

  if (opened.kind === "skipped") {
    notes.push(`no fix pull request: ${opened.reason}`);
    return { url: null, notes };
  }

  core.info(`repo-doctor: opened ${opened.url} with ${plan.changes.length} fixed file(s)`);
  notes.push(`opened a fix pull request: ${opened.url}`);
  return { url: opened.url, notes };
}

function bodyFor(plan: Awaited<ReturnType<typeof planAutoFix>>, pass: Pass): string {
  const header = [
    `repo-doctor applied ${plan.applied.length} mechanical fix${plan.applied.length === 1 ? "" : "es"} found by the ${pass} scan.`,
    "",
    "This pull request will not be merged automatically. Close it and fix the finding by hand if",
    "the patch is not what you want — nothing depends on it.",
    "",
  ].join("\n");
  return header + describePlan(plan);
}

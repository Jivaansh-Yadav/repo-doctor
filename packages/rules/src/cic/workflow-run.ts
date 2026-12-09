/**
 * CIC-013 — `workflow_run` with a write token.
 *
 * `workflow_run` exists so a workflow can act on the result of another one, which is exactly why it
 * runs with the base repository's token even when the run it observes came from a fork. The trigger
 * on its own is the documented way to do this and not a bug; the trigger plus a `write` permission is
 * the bug, because the workflow then has the standing to change code, tags or releases on the
 * strength of a run whose inputs the contributor chose.
 *
 * `pull_request_target` has its own rule (CIC-004) for the checkout half of this. This one is the
 * permissions half, and it fires on workflows that never touch a checkout.
 */

import type { DraftFinding, Rule } from "@repo-doctor/core";
import { filesToScan, wholeFileFromAdditions } from "../files.js";
import { WORKFLOW_PATH } from "./workflow-files.js";

const WORKFLOW_RUN = /^\s*workflow_run\s*:/m;
const WRITE_PERMISSION = /^\s*permissions\s*:[\s\S]{0,500}?:\s*write(?:-all)?\b/m;

export const workflowRunWrite: Rule = {
  id: "CIC-013",
  slug: "ci/workflow-run-write",
  title: "`workflow_run` workflow holds a write token",
  category: "cicd",
  severity: "high",
  confidence: "medium",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 2,
  docs: {
    catches: "A `workflow_run` trigger in a workflow that grants itself a `write` permission",
    fix: "Give the workflow `contents: read` and pass the result to a human-approved workflow, or check the triggering run's conclusion and actor before doing anything privileged",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await filesToScan(ctx, (path) => WORKFLOW_PATH.test(path))) {
      const text = (await ctx.view.read(file.path)) ?? wholeFileFromAdditions(file.lines);
      if (text === null) continue;
      if (!WORKFLOW_RUN.test(text)) continue;
      if (!WRITE_PERMISSION.test(text)) continue;

      const added = file.lines.find((line) => WORKFLOW_RUN.test(line.text));
      if (added === undefined) continue;

      findings.push({
        ruleId: workflowRunWrite.id,
        legacyId: workflowRunWrite.slug,
        category: "cicd",
        severity: workflowRunWrite.severity,
        confidence: "medium",
        file: file.path,
        line: added.line,
        title: workflowRunWrite.title,
        why: "The workflow runs with a write token and is triggered by another run, whose inputs and branch a contributor to a fork can choose.",
        fixHint: workflowRunWrite.docs.fix,
        lineText: added.text,
      });
    }

    return findings;
  },
};

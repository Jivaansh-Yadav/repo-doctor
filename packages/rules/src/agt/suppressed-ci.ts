/**
 * AGT-005 — a job that cannot fail.
 *
 * `continue-on-error: true`, `if: false` on a step, `|| true` after the test command: each one keeps
 * the workflow green while the check underneath stops being a check. Nobody writes these on a good
 * day; they appear when a red workflow is in the way, which is exactly the moment a person is least
 * likely to notice that the signal went out.
 *
 * Scoped to `.github/workflows`: that is where a step can be told to fail quietly. A `|| true` in a
 * Makefile is a judgement call the repository is allowed to make.
 */

import type { DraftFinding, Rule, WorkflowStep } from "@repo-doctor/core";
import { workflowsToScan, type WorkflowFile } from "../cic/workflow-files.js";

interface Suppression {
  pattern: RegExp;
  title: string;
  why: string;
}

const SUPPRESSIONS: readonly Suppression[] = [
  {
    pattern: /^\s*continue-on-error:\s*(true|\$\{\{\s*true\s*\}\})\s*$/i,
    title: "Step is allowed to fail",
    why:
      "A step with `continue-on-error: true` can fail without failing the job, so the check run stays " +
      "green and the failure exists only in a log nobody opens. The reader of the pull request sees a pass.",
  },
  {
    pattern: /^\s*if:\s*(false|\$\{\{\s*false\s*\}\})\s*$/i,
    title: "Step is disabled",
    why:
      "`if: false` is how a step is turned off without being deleted: the workflow still lists the test, " +
      "the lint and the audit, and none of them run. Whoever reads the file next will assume they do.",
  },
  {
    pattern: /--passWithNoTests\b/,
    title: "Test command passes with no tests",
    why:
      "`--passWithNoTests` turns 'the suite did not run' into success. It is the flag that makes a " +
      "deleted or renamed test file invisible to CI.",
  },
  {
    pattern: /\bset\s+\+e\b/,
    title: "Shell stops failing on error",
    why:
      "`set +e` makes the rest of the step ignore non-zero exits, so every command after it succeeds " +
      "whatever it did. A failing test in that block reports nothing.",
  },
];

/** A failing check that has been made non-failing on the same line: `pnpm test || true`. */
const OR_TRUE = /\|\|\s*true\s*(#.*)?$/;
const CHECK_COMMAND =
  /\b(test|tests|vitest|jest|pytest|tsc|typecheck|type-check|lint|eslint|ruff|mypy|cargo\s+test|go\s+test|npm\s+run|pnpm|yarn|codeql|audit|scan|analy[sz]e|check)\b/i;
/**
 * The opposite of a check: a step that reports something and is allowed to fail because the report
 * is worth more than the failure isn't. `continue-on-error: true` on a coverage upload is the
 * standard way to write it, and reporting it would be reporting good practice.
 */
const NOT_A_CHECK =
  /\b(coverage|codecov|coveralls|artifact|upload|deploy|publish|release|notify|notification|slack|comment|label|telemetry|benchmark|preview|pages|docs)\b/i;

/** The step a line belongs to, or `undefined` when the workflow does not say. */
function stepAt(file: WorkflowFile, line: number): WorkflowStep | undefined {
  const jobs = file.workflow.jobs;

  for (const [index, job] of jobs.entries()) {
    const next = jobs[index + 1];
    // A step owns its own lines and stops where the next step starts; the last step of a job stops
    // where the next job starts. Letting it run to the end of the file is how a step in `build`
    // answered for a line in `test-fast`.
    const jobEnd = next ? next.line - 1 : file.workflow.lines.length;
    for (const [position, step] of job.steps.entries()) {
      const following = job.steps[position + 1];
      const end = following ? following.line - 1 : jobEnd;
      if (line >= step.line && line <= end) return step;
    }
  }
  return undefined;
}

/**
 * Whether this step runs something a failure has to be visible from.
 *
 * The step's own words decide: `run: pnpm test` and `uses: …/codeql-action` are checks; `Upload
 * coverage` and `Slack notify` are not, and both are fine to mark `continue-on-error`. A step the
 * parser could not place is treated as a check, because a missing verdict is not an acquittal.
 */
function isCheckStep(step: WorkflowStep | undefined): boolean {
  if (!step) return true;
  const words = [step.name?.text, step.uses?.text, step.run?.text].filter(Boolean).join(" ");
  if (NOT_A_CHECK.test(words)) return false;
  return CHECK_COMMAND.test(words);
}

export const AGT_005: Rule = {
  id: "AGT-005",
  slug: "agent/suppressed-failure",
  title: "CI step cannot fail",
  category: "agent-safety",
  severity: "high",
  confidence: "high",
  passes: ["commit", "pr", "manual", "scheduled", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  agentSensitive: true,
  docs: {
    catches: "A workflow change that lets a failing check report success",
    fix: "Remove the suppression and fix the check, or delete the step: a check nobody enforces is worse than no check.",
  },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const file of await workflowsToScan(ctx)) {
      for (const line of file.added) {
        const text = file.workflow.lines[line - 1] ?? "";
        const match = SUPPRESSIONS.find((suppression) => suppression.pattern.test(text));
        const orTrue = OR_TRUE.test(text) && CHECK_COMMAND.test(text);

        if (!match && !orTrue) continue;
        // A suppression only removes a signal if there was one: `continue-on-error` on the coverage
        // upload is how a repository says the report matters and the upload may not.
        if (!isCheckStep(stepAt(file, line))) continue;

        const title = match?.title ?? "Failing check is made non-failing";
        const why =
          match?.why ??
          "Appending `|| true` to a command makes its exit code zero: the test, lint or typecheck still " +
            "runs, still fails, and still reports success to the workflow.";

        findings.push({
          ruleId: "AGT-005",
          legacyId: "agent/suppressed-failure",
          category: "agent-safety",
          severity: "high",
          confidence: "high",
          file: file.path,
          line,
          title,
          why,
          fixHint:
            "Remove the suppression and fix the check. If the check is not worth enforcing, delete the step in its own " +
            "change so the workflow says what it actually verifies.",
          lineText: text.trim(),
        });
      }
    }

    return findings;
  },
};

/**
 * Mechanical fixes, and only mechanical fixes.
 *
 * The rules already say which of their fixes are `safe`: a replacement for exactly one line, with
 * nothing to decide. What they cannot say is whether applying that line still makes sense on the
 * file as it is now, or whether the fix clears the finding it was written for. So a plan is only
 * returned when a second pass over the patched content agrees: the finding is gone, and nothing new
 * appeared in its place.
 *
 * A rule lands in `AUTO_FIX_RULES` by being reviewed once, by a person, for three properties: the
 * edit is a fact rather than a judgement, the edit is local to one line, and a re-run of the engine
 * can tell whether it worked. Nothing else is ever applied, and no patch is ever merged — a pull
 * request is the output, and a person is the input to merging it.
 */

import type { Finding, FixEdit } from "./types.js";

/**
 * The rules whose `safe` fixes may be applied without a person reading them first. Membership is an
 * edit to this list, in review, with the rule's own fixture proving the recheck catches a failure.
 */
export const AUTO_FIX_RULES: ReadonlySet<string> = new Set(["DEP-001"]);

/** A plan touching more files than this is refused: a wide patch is not a mechanical fix. */
export const MAX_FIX_FILES = 10;

export interface AutoFixChange {
  path: string;
  before: string;
  after: string;
  /** One line per edited line number, for the pull request body. */
  lines: number[];
}

export interface AutoFixSkip {
  finding: Finding;
  reason: string;
}

export interface AutoFixPlan {
  changes: AutoFixChange[];
  applied: Finding[];
  skipped: AutoFixSkip[];
  /** Why the plan is empty, when it is: one sentence, written for a pull request body. */
  refused?: string;
  notes: string[];
}

export interface AutoFixInput {
  findings: readonly Finding[];
  /** Current content of a path, or null when it cannot be read. */
  read(path: string): string | null;
  /**
   * Run the engine over the patched content of the touched files and return what it reports. The
   * plan is discarded unless the targeted findings are gone and no new rule fires.
   */
  recheck(patched: ReadonlyMap<string, string>): Promise<readonly Finding[]>;
}

/**
 * Applies line-anchored edits to one file. Bottom-up, so replacing line 3 cannot move line 7 out
 * from under the next edit. A line that does not exist is skipped, never guessed at.
 */
export function applyLineEdits(
  content: string,
  edits: ReadonlyArray<Pick<FixEdit, "line" | "replacement">>,
): { text: string; applied: Array<Pick<FixEdit, "line" | "replacement">>; skipped: typeof edits } {
  const lines = content.split("\n");
  const applied: Array<Pick<FixEdit, "line" | "replacement">> = [];
  const skipped: Array<Pick<FixEdit, "line" | "replacement">> = [];

  for (const edit of [...edits].sort((a, b) => b.line - a.line)) {
    if (!Number.isInteger(edit.line) || edit.line < 1 || edit.line > lines.length) {
      skipped.push(edit);
      continue;
    }
    lines.splice(edit.line - 1, 1, ...edit.replacement.split("\n"));
    applied.push(edit);
  }

  return { text: lines.join("\n"), applied, skipped };
}

/** Why this finding cannot be applied mechanically, or null when it can. */
export function refuseReason(finding: Finding): string | null {
  if (!AUTO_FIX_RULES.has(finding.ruleId)) {
    return "the fix needs a person to read it";
  }
  if (finding.fix === undefined) return "the rule offered no fix";
  if (finding.fix.safety !== "safe") return "the rule marked the fix as needing review";
  if (finding.fix.edits.length === 0) return "the fix is empty";
  if (finding.fix.edits.length > 3) return "the fix touches more than three lines";

  const paths = new Set(finding.fix.edits.map((edit) => edit.file));
  if (paths.size > 1) return "the fix spans more than one file";
  return null;
}

/**
 * Builds the plan. Never throws on a bad edit: a fix that cannot be proven is skipped, and the
 * reason is reported where a person will read it.
 */
export async function planAutoFix(input: AutoFixInput): Promise<AutoFixPlan> {
  const applied: Finding[] = [];
  const skipped: AutoFixSkip[] = [];
  const notes: string[] = [];
  const editsByPath = new Map<string, Array<{ finding: Finding; edit: FixEdit }>>();

  for (const finding of input.findings) {
    const reason = refuseReason(finding);
    if (reason !== null) {
      skipped.push({ finding, reason });
      continue;
    }
    for (const edit of finding.fix?.edits ?? []) {
      const list = editsByPath.get(edit.file) ?? [];
      list.push({ finding, edit });
      editsByPath.set(edit.file, list);
    }
  }

  if (editsByPath.size === 0) {
    return { changes: [], applied, skipped, refused: "no finding offered a mechanical fix", notes };
  }
  if (editsByPath.size > MAX_FIX_FILES) {
    return {
      changes: [],
      applied,
      skipped,
      refused: `${editsByPath.size} files would change, more than the ${MAX_FIX_FILES} a mechanical fix may touch`,
      notes,
    };
  }

  const candidates: AutoFixChange[] = [];
  for (const [path, entries] of editsByPath) {
    const before = input.read(path);
    if (before === null) {
      for (const entry of entries) {
        skipped.push({ finding: entry.finding, reason: `${path} could not be read` });
      }
      continue;
    }

    const result = applyLineEdits(
      before,
      entries.map((entry) => entry.edit),
    );
    if (result.skipped.length > 0) {
      notes.push(`${path}: ${result.skipped.length} line(s) the fix pointed at no longer exist`);
    }
    const landed = result.applied.map((edit) => edit.line);
    const landedFindings = entries
      .filter((entry) => landed.includes(entry.edit.line))
      .map((entry) => entry.finding);
    const missed = entries.filter((entry) => !landed.includes(entry.edit.line));
    for (const entry of missed) {
      skipped.push({ finding: entry.finding, reason: `line ${entry.edit.line} is not in ${path}` });
    }
    if (landedFindings.length === 0) continue;
    if (result.text === before) {
      for (const finding of landedFindings) {
        skipped.push({ finding, reason: "the replacement is identical to the current line" });
      }
      continue;
    }

    candidates.push({ path, before, after: result.text, lines: landed });
    applied.push(...landedFindings);
  }

  if (candidates.length === 0) {
    return {
      changes: [],
      applied: [],
      skipped,
      refused: "no fix could be applied to the file as it is now",
      notes,
    };
  }

  // The proof. A patch that leaves the finding in place, or brings a new one, is not a fix.
  const patched = new Map(candidates.map((change) => [change.path, change.after]));
  let verified: readonly Finding[];
  try {
    verified = await input.recheck(patched);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      changes: [],
      applied: [],
      skipped: [
        ...skipped,
        ...applied.map((finding) => ({ finding, reason: "the recheck failed" })),
      ],
      refused: `the engine could not re-check the patched files: ${message}`,
      notes,
    };
  }

  const touched = new Set(candidates.map((change) => change.path));
  const beforeByRule = new Map<string, Set<string>>();
  for (const finding of input.findings) {
    const set = beforeByRule.get(finding.file) ?? new Set<string>();
    set.add(finding.ruleId);
    beforeByRule.set(finding.file, set);
  }

  const changes: AutoFixChange[] = [];
  for (const change of candidates) {
    const remaining = verified.filter(
      (finding) => finding.file === change.path && AUTO_FIX_RULES.has(finding.ruleId),
    );
    if (remaining.length > 0) {
      skipped.push({
        finding: applied.find((finding) => finding.file === change.path)!,
        reason: "the finding is still reported after the fix",
      });
      continue;
    }

    const introduced = verified.filter(
      (finding) =>
        touched.has(finding.file) &&
        !(beforeByRule.get(finding.file)?.has(finding.ruleId) ?? false),
    );
    if (introduced.length > 0) {
      skipped.push({
        finding: applied.find((finding) => finding.file === change.path)!,
        reason: `the fix introduced ${introduced[0]?.ruleId ?? "a finding"}`,
      });
      continue;
    }

    changes.push(change);
    notes.push(
      `${change.path}: re-checked, ${change.lines.length} finding${change.lines.length === 1 ? "" : "s"} gone, nothing new`,
    );
  }

  if (changes.length === 0) {
    return { changes, applied: [], skipped, refused: "no fix survived the re-check", notes };
  }

  const kept = new Set(changes.map((change) => change.path));
  return {
    changes,
    applied: applied.filter((finding) => kept.has(finding.file)),
    skipped,
    notes,
  };
}

/** The pull request body: what changed, why, and what was deliberately left alone. */
export function describePlan(plan: AutoFixPlan): string {
  const lines: string[] = [];
  lines.push(
    "Mechanical fixes only. Every patch below was re-checked by running repo-doctor again",
  );
  lines.push("over the patched files: the finding it targets is gone, and nothing new appeared.");
  lines.push("");
  lines.push("| File | Line | Rule | Fixed |");
  lines.push("| --- | --- | --- | --- |");
  for (const change of plan.changes) {
    for (const finding of plan.applied.filter((item) => item.file === change.path)) {
      lines.push(
        `| \`${change.path}\` | ${finding.line} | \`${finding.ruleId}\` | ${finding.title} |`,
      );
    }
  }

  if (plan.skipped.length > 0) {
    lines.push("");
    lines.push("Left for a person:");
    lines.push("");
    const seen = new Set<string>();
    for (const entry of plan.skipped) {
      const key = `${entry.finding.ruleId}:${entry.reason}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`- \`${entry.finding.ruleId}\` — ${entry.reason}`);
    }
  }

  lines.push("");
  lines.push("This pull request is never merged automatically. Review it like any other change.");
  return lines.join("\n");
}

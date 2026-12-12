/**
 * The dashboard's text output: Markdown a person can paste into a pull request, an issue or a chat,
 * and a brief an agent can be handed as a prompt.
 *
 * It follows the same house style as the Check Run summary the engine writes
 * (`packages/core/src/render.ts`): a `## repo-doctor — score/100 · grade` heading, a severity table,
 * numbered findings that name `file:line` and the rule id, and a `---` footer. Two surfaces that
 * describe the same scan should not read like two different products.
 *
 * Everything here is pure text: no React, no clipboard, no DOM. That is what makes it testable and
 * what lets the same string be copied, downloaded or posted later.
 */

import { chartSlot } from "./chart.js";
import { fullDate, relativeTime, shortSha } from "./format.js";
import {
  PANEL_STATUS_LABEL,
  PRIORITY_LABEL,
  SEVERITIES,
  SEVERITY_LABEL,
  VERDICT_LABEL,
  type Portfolio,
  type Report,
} from "./model.js";

/**
 * Table cells cannot hold a pipe or a newline: one ends the cell early, the other ends the row. Both
 * are replaced with the escaped/hard-break form rather than dropped, so the text still reads.
 */
function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

/**
 * Inline code. A backtick inside the value would close the span, so the fence grows past the longest
 * run of backticks in it — the same rule CommonMark uses.
 */
export function inlineCode(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** A blank line before a new block, without doubling one that is already there. */
function gap(lines: string[]): void {
  if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
}

function plural(count: number, word: string, pluralForm?: string): string {
  if (count === 1) return `1 ${word}`;
  return `${count} ${pluralForm ?? word + "s"}`;
}

/**
 * Severity first, because a pasted table is read top-down and the reader stops at the first row that
 * is not theirs. Order inside a severity is the page's order — a stable sort keeps the table the same
 * twice in a row.
 */
function bySeverity(findings: Report["ledger"]): Report["ledger"] {
  return [...findings].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
}

/** The one-line heading every artifact opens with, so a paste is identifiable at a glance. */
function titleLine(report: Report): string {
  return `## repo-doctor — ${report.score}/100 · ${report.grade} · ${VERDICT_LABEL[report.verdict]}`;
}

function severityTable(report: Report): string[] {
  const lines = ["| Severity | Count |", "| :-- | --: |"];
  for (const severity of SEVERITIES) {
    const count = report.counts[severity];
    if (count === 0 && severity === "info") continue;
    lines.push(`| ${SEVERITY_LABEL[severity]} | ${count} |`);
  }
  lines.push(`| **Open** | **${report.openFindings}** |`);
  return lines;
}

function scopeLine(report: Report): string {
  const scan = report.scan;
  if (scan === null) return "No full scan is stored yet.";
  const kind = report.scanIsFull ? "Full scan" : "Diff pass";
  return `${kind} ${relativeTime(scan.createdAt)} · ${inlineCode(shortSha(scan.commitSha))}`;
}

/**
 * The whole report as Markdown: what a reviewer would paste into a ticket or a pull request comment.
 * Long lists are kept — this is the copy that replaces transcribing the page by hand — but each
 * finding is one line, so a repository with hundreds of them still pastes as something readable.
 */
export function reportMarkdown(report: Report, options: { url?: string } = {}): string {
  const lines: string[] = [titleLine(report), ""];

  lines.push(`**${report.fullName}**${report.repository.isPrivate ? " (private)" : ""}`, "");
  lines.push(`${scopeLine(report)}${options.url ? ` · ${options.url}` : ""}`, "");

  gap(lines);
  lines.push(...severityTable(report), "");

  gap(lines);
  lines.push(`### ${chartSlot("dx").term}`, "", report.headline, "");
  for (const line of report.diagnosis) lines.push(`- ${line.text}`);
  if (report.nextAction !== null) {
    lines.push("", `**Start here** — ${report.nextAction}`);
  }

  if (report.prescriptions.length > 0) {
    gap(lines);
    lines.push(`### ${chartSlot("tx").term}`, "");
    report.prescriptions.forEach((item, index) => {
      const where = item.files[0] ? ` · ${inlineCode(`${item.files[0].path}:${item.files[0].line}`)}` : "";
      lines.push(
        `${index + 1}. **${PRIORITY_LABEL[item.priority]}** — ${SEVERITY_LABEL[item.severity]}` +
          `${where} · ${plural(item.count, "finding")}`,
        `   ${inlineCode(item.rule)} ${item.ruleTitle}`,
        `   ${item.fix}`,
      );
    });
  }

  const panels = report.panels.filter((panel) => panel.findings > 0);
  if (panels.length > 0) {
    gap(lines);
    lines.push("### Panels", "", "| Panel | Status | Score | Findings |", "| :-- | :-- | --: | --: |");
    for (const panel of panels) {
      lines.push(
        `| ${cell(panel.label)} | ${PANEL_STATUS_LABEL[panel.status]} | ${panel.score} | ${panel.findings} |`,
      );
    }
  }

  if (report.ledger.length > 0) {
    gap(lines);
    lines.push(...findingTable(report.ledger, "### Findings"));
  }

  if (report.files.length > 0) {
    gap(lines);
    lines.push("### Worst files", "");
    const worst = [...report.files].sort((a, b) => b.findings - a.findings).slice(0, 10);
    for (const file of worst) {
      lines.push(`- ${inlineCode(file.path)} — ${plural(file.findings, "finding")}`);
    }
  }

  gap(lines);
  lines.push("---", `Generated ${fullDate(report.generatedAt)} by repo-doctor.`);
  return lines.join("\n");
}

function findingTable(findings: Report["ledger"], heading: string): string[] {
  const lines = [heading, "", "| Severity | Rule | Where | Finding | First seen |", "| :-- | :-- | :-- | :-- | --: |"];
  for (const finding of bySeverity(findings)) {
    lines.push(
      `| ${SEVERITY_LABEL[finding.severity]} | ${inlineCode(finding.rule)} | ` +
        `${inlineCode(`${finding.path}:${finding.line}`)} | ${cell(finding.title)} | ` +
        `${relativeTime(finding.firstSeen)} |`,
    );
  }
  return lines;
}

/**
 * The table alone — no heading, no footer — for copying the rows a filter left on screen. Same cells
 * as the report's table, so the two never drift apart.
 */
export function findingsTableMarkdown(findings: Report["ledger"]): string {
  return findingTable(findings, "")
    .filter((line) => line.trim() !== "")
    .join("\n");
}

/** Just the ledger, for pasting one table into an issue. */
export function findingsMarkdown(report: Report): string {
  const lines: string[] = [
    `## repo-doctor — ${report.fullName}`,
    "",
    `${plural(report.openFindings, "open finding")} on the last full scan · score ${report.score}/100 (${report.grade})`,
    "",
  ];
  if (report.ledger.length === 0) {
    lines.push("Nothing open.");
  } else {
    lines.push(...findingTable(report.ledger, "### Findings"));
  }
  gap(lines);
  lines.push("---", `Generated ${fullDate(report.generatedAt)} by repo-doctor.`);
  return lines.join("\n");
}

/**
 * A prompt for a coding agent: the findings as a table, what each rule wants, and the order to fix
 * them in.
 *
 * It is deliberately a brief and not a data dump — an agent given a score and a severity table has
 * to guess what to change. The two tables carry the whole instruction: one row per finding (where it
 * is, which rule, which line on GitHub) and one row per rule (how bad, when, and the fix from the
 * rule's own docs). A prose list made a reader re-read the same sentence for every occurrence of a
 * rule; a table keeps one line per item and repeats nothing. Nothing here is invented: a rule with
 * no `fix` text falls back to what it catches rather than to a fix this file made up.
 */
export function agentBrief(report: Report, options: { url?: string } = {}): string {
  const targets = report.prescriptions;
  const lines: string[] = [
    `You are fixing findings from a repo-doctor scan of ${report.fullName}.`,
    "",
    `Current state: ${report.score}/100 (${report.grade}, ${VERDICT_LABEL[report.verdict].toLowerCase()}). ` +
      `${plural(report.openFindings, "open finding")} across ${plural(report.prescriptions.length, "rule")}.`,
    "",
    "Work top down. Fix one rule per commit, keep every change minimal, and do not refactor code " +
      "around a finding unless the fix requires it. After the last fix, run " +
      "`npx repo-doctor-cli scan` and confirm the score moved.",
  ];

  if (targets.length === 0) {
    lines.push("", "Nothing is open on the last full scan, so there is nothing to fix.");
    gap(lines);
    lines.push("---");
    if (options.url) lines.push(`Report: ${options.url}`);
    lines.push(`Generated ${fullDate(report.generatedAt)} by repo-doctor.`);
    return lines.join("\n");
  }

  // Findings are listed in the order the rules are ranked, so a reader can work down both tables at
  // once instead of matching one order against another.
  const rank = new Map<string, number>();
  targets.forEach((item, index) => rank.set(item.rule, index));
  const ordered = [...report.ledger].sort(
    (a, b) => (rank.get(a.rule) ?? targets.length) - (rank.get(b.rule) ?? targets.length),
  );

  gap(lines);
  lines.push("### Findings", "", "| Severity | Rule | Where | Finding |", "| :-- | :-- | :-- | :-- |");
  for (const finding of ordered) {
    const where = `${finding.path}:${finding.line}`;
    lines.push(
      `| ${SEVERITY_LABEL[finding.severity]} | ${inlineCode(finding.rule)} | ` +
        `${finding.fileUrl === "" ? inlineCode(where) : `[${inlineCode(where)}](${finding.fileUrl})`} | ` +
        `${cell(finding.title)} |`,
    );
  }

  gap(lines);
  lines.push(
    "### What each rule wants",
    "",
    "| # | Severity | Rule | Priority | Findings | Fix |",
    "| --: | :-- | :-- | :-- | --: | :-- |",
  );
  targets.forEach((item, index) => {
    const rule = `${inlineCode(item.rule)} — ${cell(item.ruleTitle)}`;
    const fix = item.fix === "" ? cell(item.catches) : cell(item.fix);
    lines.push(
      `| ${index + 1} | ${SEVERITY_LABEL[item.severity]} | ${rule} | ${PRIORITY_LABEL[item.priority]} | ` +
        `${item.count} | ${fix === "" ? "—" : fix} |`,
    );
  });

  gap(lines);
  lines.push("---");
  if (options.url) lines.push(`Report: ${options.url}`);
  lines.push(`Generated ${fullDate(report.generatedAt)} by repo-doctor.`);
  return lines.join("\n");
}

/**
 * The portfolio as one table: the answer to "what does the estate look like" that fits in a message,
 * in the order the register sorts — worst first, because that is what someone acts on.
 */
export function portfolioMarkdown(portfolio: Portfolio, options: { generatedAt?: string } = {}): string {
  const lines: string[] = ["## repo-doctor — portfolio", "", portfolio.headline, ""];

  lines.push(
    `${portfolio.scanned} of ${plural(portfolio.total, "repository", "repositories")} scanned` +
      (portfolio.unscanned > 0 ? ` · ${portfolio.unscanned} waiting` : "") +
      ` · average ${portfolio.averageScore}` +
      (portfolio.openFindings > 0 ? ` · ${plural(portfolio.openFindings, "open finding")}` : ""),
    "",
  );
  if (portfolio.watchlist.length > 0) {
    lines.push(
      "| Repository | Score | Critical | High | Open | Last seen |",
      "| :-- | --: | --: | --: | --: | --: |",
    );
    for (const item of portfolio.watchlist) {
      const latest = item.latestScan ?? item.latest;
      lines.push(
        `| ${inlineCode(item.fullName)}${item.isPrivate ? " (private)" : ""} | ` +
          `${latest === null ? "—" : latest.score} | ${latest?.counts.critical ?? 0} | ` +
          `${latest?.counts.high ?? 0} | ${latest?.findings ?? 0} | ` +
          `${latest === null ? "never scanned" : relativeTime(latest.createdAt)} |`,
      );
    }
  } else {
    lines.push("No repository has been scanned yet.");
  }

  gap(lines);
  lines.push("---", `Generated ${fullDate(options.generatedAt ?? new Date().toISOString())} by repo-doctor.`);
  return lines.join("\n");
}

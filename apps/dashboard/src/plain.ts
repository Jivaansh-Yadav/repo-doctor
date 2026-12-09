/**
 * Two audiences read the same scan. An engineer wants the rule, the line, the panel and the commit;
 * the person who built the thing with an AI wants to know what is wrong and what to paste back into
 * it. This module is the second reading: the same findings, said in consequences rather than rules.
 *
 * Nothing here invents a fact. The risk line is per category — what this *kind* of problem means —
 * because there are 79 rules and a vibecoder does not need 79 translations of "your users can read
 * each other's rows". The specific instruction is still the rule's own `fix`, which is the string the
 * docs and the Check Run already print.
 */

import type { Report } from "./model.js";
import type { Severity } from "./catalog.js";
import { categoryBlurb, categoryLabel } from "./catalog.js";

/**
 * What this category of problem means if it stays. One sentence, second person, no jargon: the reader
 * is the person who asked an agent to build the app, not the person who wrote the query.
 */
export const PLAIN_RISK: Readonly<Record<string, string>> = {
  secrets:
    "A key or password for something real is sitting in the repository. Anyone who can see the repository can use it, and a public one is visible to everyone.",
  "agent-safety":
    "An AI agent working in this repository could be told to do something you never asked for, and you would not see it in the diff.",
  "test-integrity":
    "Your tests can pass while the app is broken, so a green tick stops meaning what you think it means.",
  verify:
    "A change can reach your users without the build or the tests ever running. Nobody would notice until something is live and wrong.",
  supabase:
    "Your database can be read or changed by people who are not your users — often anyone who finds the URL, because the rules that protect rows are open.",
  dependencies:
    "A package you ship has a known hole in it. Someone else's bug becomes your outage, and you would never see it in your own code.",
  cicd:
    "A workflow can be bent into running someone else's code with your repository's permissions — the machine that deploys your app does what a stranger tells it.",
  containers:
    "The image you deploy carries more than it should and runs with more power than it needs, so one small hole becomes a whole machine.",
  web: "A browser can be made to run attacker input as if it were your code — the classic way a login form becomes a way in.",
  nextjs: "Server-side code can end up in the browser bundle. That includes the keys it was holding.",
  workers: "The edge runtime can be made to do work you did not ask for, or fall over exactly when traffic arrives.",
  android: "Someone with the phone can read what the app stored, or open a page inside the app's own permissions.",
  python: "Unpacking data or shelling out can run attacker input as your own process.",
  llm: "A crafted prompt, or the model's own reply, is treated as if it were code you wrote on purpose.",
  env: "Configuration leaks or drifts, so the app that works locally is not the app your users get.",
  hygiene: "Files that should never be committed are committed, and everything downstream copies them.",
  bugs: "It will break in production in a way your tests did not catch.",
};

export type SeverityWord = "Serious" | "Moderate" | "Minor" | "Note";

/** The vocabulary of the plain view. `critical` and `high` collapse: to a reader, both are "fix it". */
export function severityWord(severity: Severity): SeverityWord {
  if (severity === "critical" || severity === "high") return "Serious";
  if (severity === "medium") return "Moderate";
  if (severity === "low") return "Minor";
  return "Note";
}

export function plainRisk(category: string): string {
  // `||`, not `??`: the catalogue answers an unknown category with an empty string, and an empty
  // consequence is worse than a generic one.
  return PLAIN_RISK[category] || categoryBlurb(category) || "Something here can go wrong in a way this scan can see.";
}

export interface PlainVerdict {
  title: string;
  /** One sentence under the title: what was read, and what it means. */
  line: string;
  tone: "good" | "warn" | "bad" | "neutral";
}

function plural(count: number, one: string, many = `${one}s`): string {
  return count === 1 ? one : many;
}

/** The headline of the plain view: the answer, not the measurement. */
export function plainVerdict(report: Report): PlainVerdict {
  const serious = report.counts.critical + report.counts.high;
  const rest = report.counts.medium + report.counts.low + report.counts.info;

  if (report.stats.reviews === 0) {
    return {
      title: "This repository has not been scanned yet.",
      line: "repo-doctor has not read a full scan of this repository, so there is nothing to say about it yet. Run a scan from the Connect page and this report fills in.",
      tone: "neutral",
    };
  }

  if (serious > 0) {
    return {
      title: `${serious} serious ${plural(serious, "problem")} ${serious === 1 ? "is" : "are"} open here.`,
      line:
        rest > 0
          ? `Each one can go wrong for real users, not just for the linter. ${rest} smaller ${plural(rest, "thing")} came along with them and can wait.`
          : "Each one can go wrong for real users, not just for the linter. Nothing smaller is waiting behind them.",
      tone: report.counts.critical > 0 ? "bad" : "warn",
    };
  }

  if (rest > 0) {
    return {
      title: "Nothing serious is open. A few small things are.",
      line: `${rest} ${plural(rest, "thing")} worth tidying before they grow up. Fixing them now is an afternoon; fixing them after launch is a week.`,
      tone: "warn",
    };
  }

  return {
    title: "Nothing to fix. This repository is clean.",
    line: "Every check this scan runs came back within range on the last full pass. Keep it that way by scanning after each change.",
    tone: "good",
  };
}

/** "Fair — usable, with real gaps" — a score in words, because 64/100 is a measurement, not an answer. */
export function plainScoreWord(score: number): string {
  if (score >= 90) return "healthy";
  if (score >= 75) return "solid";
  if (score >= 60) return "usable, with real gaps";
  return "fragile";
}

/** Strip the Markdown the rules are authored in: a prompt is read by a model, not rendered. */
function plain(text: string): string {
  return text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1");
}

/**
 * The prompt a vibecoder pastes into whatever wrote the app. Deliberately one problem per paragraph,
 * plain language, and an instruction to explain the change afterwards — the loop only closes if the
 * person can tell what happened.
 */
export function plainFixPrompt(report: Report, item: Report["prescriptions"][number]): string {
  return [
    `I ran a security scan on my project ${report.fullName}. I am not a security engineer, so please fix it and explain it in plain language.`,
    "",
    `Problem: ${item.ruleTitle} (${item.count} ${plural(item.count, "place")}).`,
    `What it means: ${plainRisk(item.category)}`,
    `What the scan says to do: ${plain(item.fix)}`,
    item.files[0] ? `Start at: ${item.files[0].path}${item.files[0].line ? `, line ${item.files[0].line}` : ""}` : "",
    "",
    "Change as little as possible while fixing it, and do not touch anything else in the file.",
    "When you are done, tell me in one sentence what changed and how I can check it worked.",
  ]
    .filter((line, index, all) => line !== "" || all[index - 1] !== "")
    .join("\n");
}

export function plainPrompt(report: Report, options: { url?: string } = {}): string {
  const items = report.prescriptions;
  const header = [
    `I ran a security scan on my project ${report.fullName}. I am not a security engineer, so please explain everything in plain language.`,
    "",
    items.length === 0
      ? "The scan found nothing to fix. Re-read the app for the same problems anyway, then run the scan again to confirm."
      : `Fix these, most serious first, one commit each. Do not change anything the fix does not require.`,
    "",
  ];

  const body = items.map((item, index) =>
    [
      `${index + 1}. ${item.ruleTitle} (${item.count} ${plural(item.count, "place")}) — ${severityWord(item.severity).toLowerCase()}`,
      `   What it means: ${plainRisk(item.category)}`,
      `   What to do: ${plain(item.fix)}`,
      item.files[0] ? `   Start at: ${item.files[0].path}${item.files[0].line ? `, line ${item.files[0].line}` : ""}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const footer = [
    "",
    "After each fix, tell me in one sentence what changed and how I can check it worked.",
    "At the end, run: npx repo-doctor-cli scan",
    "Then tell me what is left, in plain words.",
    options.url ? `\nReport: ${options.url}` : "",
  ];

  return [...header, ...body, ...footer].filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n");
}

/** The panels that came back clean, for the "what is already fine" list. */
export function plainHealthy(report: Report): Array<{ label: string; blurb: string }> {
  return report.panels
    .filter((panel) => panel.status === "normal")
    .map((panel) => ({ label: panel.label, blurb: categoryBlurb(panel.category) }));
}

/** Panel label in the plain view: the category, said the way a person would say it. */
export function plainCategory(category: string): string {
  return categoryLabel(category);
}

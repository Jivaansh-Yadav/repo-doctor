import { describe, expect, it } from "vitest";
import type { Finding, ReportReview, RepositoryReport } from "../src/api.js";
import { buildPortfolio, buildReport, PRIORITY_LABEL } from "../src/model.js";
import { MOCK_REPOSITORIES, MOCK_NOW, mockReport } from "../src/mock.js";
import { agentBrief, findingsMarkdown, findingsTableMarkdown, inlineCode, portfolioMarkdown, reportMarkdown } from "../src/markdown.js";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

function finding(over: Partial<Finding> = {}): Finding {
  return {
    id: "fp1",
    rule: "SEC-001",
    severity: "critical",
    path: "src/config.ts",
    line: 12,
    title: "Secret committed in code",
    ...over,
  };
}

function review(over: Partial<ReportReview> = {}): ReportReview {
  return {
    pullNumber: null,
    headSha: "head0001",
    commitSha: "abcdef1234567890",
    pass: "scheduled",
    ref: "refs/heads/main",
    agentAuthored: false,
    score: 72,
    conclusion: "failure",
    counts: { critical: 1, high: 0, medium: 0, low: 0, info: 0 },
    createdAt: new Date(NOW - 2 * 86_400_000).toISOString(),
    findings: [finding()],
    ...over,
  };
}

function report(reviews: ReportReview[]): RepositoryReport {
  return {
    repository: { owner: "acme", name: "api", fullName: "acme/api", isPrivate: false },
    reviews,
    generatedAt: new Date(NOW).toISOString(),
  };
}

function model(reviews: ReportReview[] = [review()]) {
  return buildReport(report(reviews), NOW);
}

/**
 * The copied Markdown is the product's text output, so it has its own bar: the same shape as the
 * Check Run summary, a table that survives a paste, and no claim the scan did not make.
 */
describe("reportMarkdown", () => {
  it("opens with the house heading and names the repository and the link", () => {
    const text = reportMarkdown(model(), { url: "https://example.invalid/r/acme/api" });
    const lines = text.split("\n");

    expect(lines[0]).toBe(`## repo-doctor — 72/100 · ${model().grade} · Action needed`);
    expect(text).toContain("**acme/api**");
    expect(text).toContain("https://example.invalid/r/acme/api");
  });

  it("carries a severity table whose counts add up to the open findings", () => {
    const parsed = model();
    const text = reportMarkdown(parsed);

    expect(text).toContain("| Severity | Count |");
    expect(text).toContain("| Critical | 1 |");
    expect(text).toContain(`| **Open** | **${parsed.openFindings}** |`);
  });

  it("names each prescription by rule id, location and fix", () => {
    const parsed = model();
    const text = reportMarkdown(parsed);
    const item = parsed.prescriptions[0];

    expect(item).toBeDefined();
    expect(text).toContain("### Treatment");
    expect(text).toContain(item!.rule);
    expect(text).toContain(`\`${item!.files[0]!.path}:${item!.files[0]!.line}\``);
  });

  it("keeps a pipe or a newline in a finding title inside its cell", () => {
    const text = reportMarkdown(
      model([review({ findings: [finding({ title: "Uses `rm -rf` | and a\nnewline" })] })]),
    );
    const row = text.split("\n").find((line) => line.includes("rm -rf"));

    expect(row).toBeDefined();
    // One cell per column: the escaped pipe is text, not a column break, and the newline is gone.
    expect(row!.split(/(?<!\\)\|/).length).toBe(7);
    expect(row).toContain("\\|");
  });

  it("says so instead of inventing a scan when none is stored", () => {
    const text = reportMarkdown(buildReport(report([]), NOW));

    expect(text).toContain("No full scan is stored yet.");
    expect(text).toContain("has no reviews yet");
    expect(text).not.toContain("### Findings");
  });
});

describe("findingsMarkdown", () => {
  it("is the table on its own, so it can go into an issue", () => {
    const text = findingsMarkdown(model());

    expect(text).toContain("## repo-doctor — acme/api");
    expect(text).toContain("| Severity | Rule | Where | Finding | First seen |");
    expect(text).toContain("`src/config.ts:12`");
  });

  it("copies the filtered rows without a heading", () => {
    const text = findingsTableMarkdown(model().ledger);

    expect(text.startsWith("| Severity")).toBe(true);
    expect(text).not.toContain("###");
  });

  it("has something to say when nothing is open", () => {
    const text = findingsMarkdown(buildReport(report([review({ findings: [], counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } })]), NOW));

    expect(text).toContain("Nothing open.");
  });
});

describe("agentBrief", () => {
  it("tables the findings and the rules instead of listing them", () => {
    const text = agentBrief(model(), { url: "https://example.invalid/r/acme/api" });
    const parsed = model();
    const item = parsed.prescriptions[0]!;

    expect(text.startsWith("You are fixing findings from a repo-doctor scan of acme/api.")).toBe(true);

    // One row per finding, so an agent gets a location rather than a paragraph to parse.
    expect(text).toContain("| Severity | Rule | Where | Finding |");
    for (const finding of parsed.ledger) {
      expect(text).toContain(`${inlineCode(finding.rule)} |`);
      expect(text).toContain(`\`${finding.path}:${finding.line}\``);
    }

    // One row per rule: how bad, when, and what the rule's own docs say to do about it.
    expect(text).toContain("| # | Severity | Rule | Priority | Findings | Fix |");
    expect(text).toContain(`${inlineCode(item.rule)} — ${item.ruleTitle}`);
    expect(text).toContain(PRIORITY_LABEL[item.priority]);
    expect(text).toContain(item.fix);

    // The old prose shape is gone: no numbered sections, no "Where:"/"Do:" labels.
    expect(text).not.toContain(`## 1. ${item.rule}`);
    expect(text).not.toContain("Do:");

    expect(text).toContain("Report: https://example.invalid/r/acme/api");
  });

  it("does not send an agent to work on a clean repository", () => {
    const clean = buildReport(
      report([review({ score: 100, findings: [], counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } })]),
      NOW,
    );

    expect(agentBrief(clean)).toContain("there is nothing to fix");
  });
});

describe("portfolioMarkdown", () => {
  it("tables the estate, worst first, and marks the private repositories", () => {
    const portfolio = buildPortfolio(MOCK_REPOSITORIES, MOCK_NOW);
    const text = portfolioMarkdown(portfolio, { generatedAt: new Date(NOW).toISOString() });

    expect(text.startsWith("## repo-doctor — portfolio")).toBe(true);
    expect(text).toContain("| Repository | Score |");
    for (const item of portfolio.watchlist) {
      expect(text).toContain(item.fullName);
    }
    if (MOCK_REPOSITORIES.some((repo) => repo.isPrivate)) expect(text).toContain("(private)");
  });

  it("still produces a pasteable table for an empty estate", () => {
    const text = portfolioMarkdown(buildPortfolio([], MOCK_NOW), { generatedAt: new Date(NOW).toISOString() });

    expect(text).toContain("No repository has been scanned yet.");
  });
});

describe("inlineCode", () => {
  it("grows the fence past a backtick in the value", () => {
    expect(inlineCode("src/a.ts:12")).toBe("`src/a.ts:12`");
    expect(inlineCode("uses `rm` here")).toBe("``uses `rm` here``");
  });
});

describe("the sample report", () => {
  it("round-trips through every format without an undefined", () => {
    const parsed = buildReport(mockReport("northwind/payments-api"), MOCK_NOW);
    const texts = [reportMarkdown(parsed), findingsMarkdown(parsed), agentBrief(parsed)];

    for (const text of texts) {
      expect(text).not.toContain("undefined");
      expect(text).not.toContain("null");
    }
  });
});

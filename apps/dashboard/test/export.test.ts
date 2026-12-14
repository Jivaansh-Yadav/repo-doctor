import { describe, expect, it } from "vitest";
import { portfolioCsv, portfolioJson, reportCsv, reportJson, safeFileSlug } from "../src/export.js";
import { MOCK_REPOSITORIES, mockReport } from "../src/mock.js";
import { buildPortfolio, buildReport } from "../src/model.js";

describe("CSV & JSON exports", () => {
  it("exports portfolio CSV and JSON with headers and repository rows", () => {
    const portfolio = buildPortfolio(MOCK_REPOSITORIES);
    const csv = portfolioCsv(portfolio);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toContain("repository,visibility,score,critical,high");
    expect(lines.length).toBe(portfolio.watchlist.length + 1);

    const parsed = JSON.parse(portfolioJson(portfolio)) as {
      summary: { total: number };
      repositories: unknown[];
    };
    expect(parsed.summary.total).toBe(portfolio.total);
    expect(parsed.repositories).toHaveLength(portfolio.watchlist.length);
  });

  it("neutralizes spreadsheet formula prefixes in CSV cells and builds valid report JSON", () => {
    const raw = mockReport("acme/api");
    const fullScan = raw.reviews.find((r) => r.pass === "scheduled" || r.pass === "manual" || r.pass === "local");
    expect(fullScan).toBeDefined();
    fullScan!.findings.push({
      id: "formula-test",
      rule: "SEC-001",
      severity: "high",
      path: "src/app.ts",
      line: 10,
      title: "=HYPERLINK(\"https://evil.example\",\"click\")",
    });
    const report = buildReport(raw);
    const csv = reportCsv(report);
    expect(csv).toContain("\"'=HYPERLINK(\"\"https://evil.example\"\",\"\"click\"\")\"");

    const parsed = JSON.parse(reportJson(report)) as {
      repository: string;
      score: number;
      findings: unknown[];
    };
    expect(parsed.repository).toBe("acme/api");
    expect(parsed.findings.length).toBe(report.ledger.length);
  });

  it("produces clean file slugs", () => {
    expect(safeFileSlug("Jivaansh-Yadav/repo-doctor")).toBe("jivaansh-yadav-repo-doctor");
  });
});

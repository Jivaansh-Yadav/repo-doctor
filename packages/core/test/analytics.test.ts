import { describe, expect, it } from "vitest";
import {
  arithmeticMean,
  computeRepositoryAnalytics,
  exponentialWeightedMean,
  isDefaultBranch,
  medianOf,
  normalizeBranchName,
  stabilityIndexOf,
  stdDevOf,
  trendSlopeOf,
  type AnalyticsReviewInput,
} from "../src/analytics.js";

function makeReview(overrides: Partial<AnalyticsReviewInput> = {}): AnalyticsReviewInput {
  return {
    pullNumber: null,
    headSha: "1111111111111111111111111111111111111111",
    commitSha: "1111111111111111111111111111111111111111",
    pass: "commit",
    ref: "refs/heads/main",
    score: 90,
    conclusion: "success",
    counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    findings: [],
    createdAt: "2026-04-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("analytics math primitives", () => {
  it("normalizes branch refs cleanly", () => {
    expect(normalizeBranchName("refs/heads/main", "commit", null)).toBe("main");
    expect(normalizeBranchName("refs/heads/feat/auth", "commit", null)).toBe("feat/auth");
    expect(normalizeBranchName("refs/pull/42/head", "pr", 42)).toBe("pr-#42");
    expect(normalizeBranchName("", "pr", 7)).toBe("pr-#7");
    expect(normalizeBranchName("", "scheduled", null)).toBe("main");
    expect(isDefaultBranch("main")).toBe(true);
    expect(isDefaultBranch("MASTER")).toBe(true);
    expect(isDefaultBranch("feat/ui")).toBe(false);
  });

  it("computes mean, median, stdDev, stability, weighted mean, and OLS slope", () => {
    expect(arithmeticMean([80, 90, 100])).toBe(90);
    expect(medianOf([60, 90, 100])).toBe(90);
    expect(medianOf([60, 80, 90, 100])).toBe(85);
    expect(stdDevOf([100, 100, 100])).toBe(0);
    expect(stabilityIndexOf(0)).toBe(100);
    expect(stabilityIndexOf(10)).toBe(80);
    // Oldest-first [60, 70, 80, 90] has exact OLS slope +10 pts/review
    expect(trendSlopeOf([60, 70, 80, 90])).toBe(10);
    // Exponentially weighted mean emphasizes newest (first element)
    expect(exponentialWeightedMean([100, 50], 0.85)).toBeGreaterThan(75);
  });
});

describe("computeRepositoryAnalytics", () => {
  it("combines all four active dimensions with base weights 0.45 / 0.25 / 0.15 / 0.15", () => {
    const reviews: AnalyticsReviewInput[] = [
      makeReview({
        pass: "scheduled",
        ref: "refs/heads/main",
        score: 96,
        createdAt: "2026-04-04T12:00:00.000Z",
      }),
      makeReview({
        pass: "commit",
        ref: "refs/heads/main",
        score: 88,
        counts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
        findings: [{ id: "f1" }],
        createdAt: "2026-04-03T12:00:00.000Z",
      }),
      makeReview({
        pass: "pr",
        pullNumber: 12,
        ref: "refs/heads/feat/payments",
        score: 74,
        counts: { critical: 1, high: 0, medium: 0, low: 0, info: 0 },
        findings: [{ id: "f2" }],
        createdAt: "2026-04-02T12:00:00.000Z",
      }),
    ];

    const analytics = computeRepositoryAnalytics(reviews);
    expect(analytics.mainBranch.branchName).toBe("main");
    expect(analytics.mainBranch.score).toBe(96);
    expect(analytics.commits.count).toBe(1);
    expect(analytics.commits.score).toBe(88);
    expect(analytics.pullRequests.uniquePrs).toBe(1);
    expect(analytics.pullRequests.score).toBe(74);
    expect(analytics.branches.count).toBe(2);
    expect(analytics.branches.cleanestBranch).toBe("main");
    expect(analytics.branches.riskiestBranch).toBe("feat/payments");

    // All 4 terms active -> weights equal exact base weights
    expect(analytics.composite.terms.every((t) => t.active)).toBe(true);
    expect(analytics.composite.terms.map((t) => t.weight)).toEqual([0.45, 0.25, 0.15, 0.15]);
    const summed = Math.round(analytics.composite.terms.reduce((s, t) => s + t.contribution, 0));
    expect(analytics.composite.score).toBe(summed);
    expect(analytics.composite.totalScorePoints).toBe(96 + 88 + 74);
    expect(analytics.composite.maxScorePoints).toBe(300);
    expect(analytics.composite.formula).toContain(`= ${analytics.composite.score}`);
  });

  it("renormalizes composite weights across active dimensions when PR count is 0", () => {
    const reviews: AnalyticsReviewInput[] = [
      makeReview({ pass: "manual", ref: "refs/heads/main", score: 100, createdAt: "2026-04-02T00:00:00.000Z" }),
      makeReview({ pass: "commit", ref: "refs/heads/main", score: 100, createdAt: "2026-04-01T00:00:00.000Z" }),
    ];

    const analytics = computeRepositoryAnalytics(reviews);
    const prTerm = analytics.composite.terms.find((t) => t.key === "prs");
    expect(prTerm?.active).toBe(false);
    expect(prTerm?.weight).toBe(0);

    const activeWeightTotal = analytics.composite.terms
      .filter((t) => t.active)
      .reduce((sum, t) => sum + t.weight, 0);
    expect(activeWeightTotal).toBeCloseTo(1, 2);
    expect(analytics.composite.score).toBe(100);
  });
});

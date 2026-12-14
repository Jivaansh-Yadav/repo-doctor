/**
 * Deterministic multi-dimensional repository analytics and composite mathematical scoring.
 *
 * Pure functions over stored review metadata:
 * - Main branch analytics (default branch full scans + main commits)
 * - Commit analytics (exponentially recency-weighted mean, OLS trend slope, clean rate)
 * - PR analytics (per-PR aggregation, pass rate, exposure)
 * - Branchwise analytics (cross-branch mean, volatility, risk ranking)
 * - Composite main analytics (adaptive weighted summation of all active dimensions + global stats)
 */

import type { Severity } from "./types.js";

export type AnalyticsPass = "pr" | "commit" | "scheduled" | "manual" | "local";
export type AnalyticsConclusion = "success" | "failure" | "neutral";

export interface AnalyticsCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
}

export interface AnalyticsReviewInput {
  pullNumber: number | null;
  headSha: string;
  commitSha: string;
  pass: AnalyticsPass;
  ref: string;
  score: number;
  conclusion: AnalyticsConclusion;
  counts: AnalyticsCounts;
  findings: readonly unknown[];
  createdAt: string;
  runUrl?: string;
}

export interface CommitAnalyticsRow {
  sha: string;
  branch: string;
  score: number;
  findings: number;
  exposure: number;
  conclusion: AnalyticsConclusion;
  at: string;
  runUrl?: string;
}

export interface PrAnalyticsRow {
  pullNumber: number;
  sha: string;
  branch: string;
  score: number;
  findings: number;
  exposure: number;
  conclusion: AnalyticsConclusion;
  at: string;
  runUrl?: string;
}

export interface BranchAnalyticsRow {
  branch: string;
  isDefault: boolean;
  latestScore: number;
  weightedScore: number;
  meanScore: number;
  stdDev: number;
  minScore: number;
  maxScore: number;
  reviews: number;
  fullScans: number;
  commits: number;
  prs: number;
  cleanCount: number;
  passRate: number;
  openFindings: number;
  exposure: number;
  scoreSum: number;
  lastAt: string;
  latestSha: string;
}

export interface MainBranchAnalytics {
  branchName: string;
  score: number;
  mean: number;
  median: number;
  stdDev: number;
  min: number;
  max: number;
  reviews: number;
  fullScans: number;
  commits: number;
  passRate: number;
  openFindings: number;
  exposure: number;
  scoreSum: number;
  trendSlope: number;
  latestAt: string | null;
  latestSha: string | null;
}

export interface CommitAnalyticsSummary {
  count: number;
  score: number;
  mean: number;
  median: number;
  stdDev: number;
  min: number;
  max: number;
  cleanCount: number;
  cleanRate: number;
  totalFindings: number;
  exposureSum: number;
  scoreSum: number;
  trendSlope: number;
  items: CommitAnalyticsRow[];
}

export interface PrAnalyticsSummary {
  count: number;
  uniquePrs: number;
  score: number;
  mean: number;
  median: number;
  stdDev: number;
  min: number;
  max: number;
  passedCount: number;
  passRate: number;
  totalFindings: number;
  exposureSum: number;
  scoreSum: number;
  trendSlope: number;
  items: PrAnalyticsRow[];
}

export interface BranchwiseAnalyticsSummary {
  count: number;
  score: number;
  mean: number;
  stdDev: number;
  cleanestBranch: string | null;
  riskiestBranch: string | null;
  items: BranchAnalyticsRow[];
}

export type CompositeDimensionKey = "main" | "commits" | "prs" | "branches";

export interface CompositeScoreTerm {
  key: CompositeDimensionKey;
  label: string;
  score: number;
  baseWeight: number;
  weight: number;
  contribution: number;
  active: boolean;
  samples: number;
}

export interface CompositeAnalytics {
  score: number;
  totalReviews: number;
  totalScorePoints: number;
  maxScorePoints: number;
  cumulativeEfficiency: number;
  mean: number;
  median: number;
  stdDev: number;
  stabilityIndex: number;
  trendSlope: number;
  totalFindings: number;
  totalExposure: number;
  terms: CompositeScoreTerm[];
  formula: string;
}

export interface RepositoryAnalytics {
  composite: CompositeAnalytics;
  mainBranch: MainBranchAnalytics;
  commits: CommitAnalyticsSummary;
  pullRequests: PrAnalyticsSummary;
  branches: BranchwiseAnalyticsSummary;
}

const DEFAULT_BRANCHES = new Set(["main", "master", "trunk", "default"]);

const WEIGHT_MAP: Readonly<Record<Severity, number>> = {
  critical: 25,
  high: 10,
  medium: 3,
  low: 1,
  info: 0,
};

const BASE_WEIGHTS: Readonly<Record<CompositeDimensionKey, number>> = {
  main: 0.45,
  commits: 0.25,
  prs: 0.15,
  branches: 0.15,
};

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function isFullPass(pass: AnalyticsPass): boolean {
  return pass === "scheduled" || pass === "manual" || pass === "local";
}

export function exposureOfCounts(counts: AnalyticsCounts): number {
  return (
    counts.critical * WEIGHT_MAP.critical +
    counts.high * WEIGHT_MAP.high +
    counts.medium * WEIGHT_MAP.medium +
    counts.low * WEIGHT_MAP.low
  );
}

/** Normalize raw git refs (`refs/heads/main`, `refs/pull/42/head`, empty) into clean branch labels. */
export function normalizeBranchName(
  ref: string,
  pass: AnalyticsPass,
  pullNumber: number | null,
): string {
  const trimmed = ref.trim();
  if (trimmed.startsWith("refs/heads/")) {
    const branch = trimmed.slice("refs/heads/".length).trim();
    if (branch.length > 0) return branch;
  }
  const prMatch = /^refs\/pull\/(\d+)\//.exec(trimmed);
  if (prMatch?.[1]) return `pr-#${prMatch[1]}`;
  if (trimmed.length > 0 && !trimmed.startsWith("refs/")) return trimmed;
  if (pullNumber !== null && pullNumber > 0) return `pr-#${pullNumber}`;
  if (pass === "pr") return "pr-unnumbered";
  return "main";
}

export function isDefaultBranch(branch: string): boolean {
  return DEFAULT_BRANCHES.has(branch.toLowerCase());
}

export function arithmeticMean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return round1(values.reduce((sum, v) => sum + v, 0) / values.length);
}

export function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return round1(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

export function stdDevOf(values: readonly number[]): number {
  if (values.length <= 1) return 0;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return round1(Math.sqrt(variance));
}

/** Exponentially recency-weighted mean over newest-first scores (decay lambda = 0.85). */
export function exponentialWeightedMean(newestFirstScores: readonly number[], decay = 0.85): number {
  if (newestFirstScores.length === 0) return 0;
  let weightedSum = 0;
  let weightTotal = 0;
  for (let index = 0; index < newestFirstScores.length; index += 1) {
    const w = decay ** index;
    weightedSum += (newestFirstScores[index] ?? 0) * w;
    weightTotal += w;
  }
  return weightTotal === 0 ? 0 : clampScore(weightedSum / weightTotal);
}

/** Ordinary least-squares regression slope (pts/review) over oldest-first scores. */
export function trendSlopeOf(oldestFirstScores: readonly number[]): number {
  const n = oldestFirstScores.length;
  if (n < 2) return 0;
  const meanX = (n - 1) / 2;
  const meanY = oldestFirstScores.reduce((sum, y) => sum + y, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = i - meanX;
    num += dx * ((oldestFirstScores[i] ?? 0) - meanY);
    den += dx * dx;
  }
  return den === 0 ? 0 : round2(num / den);
}

export function stabilityIndexOf(stdDev: number): number {
  return clampScore(100 - 2 * stdDev);
}

export function computeRepositoryAnalytics(reviews: readonly AnalyticsReviewInput[]): RepositoryAnalytics {
  const newestFirst = [...reviews].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const oldestFirst = [...newestFirst].reverse();

  const annotated = newestFirst.map((review) => ({
    review,
    branch: normalizeBranchName(review.ref, review.pass, review.pullNumber),
    exposure: exposureOfCounts(review.counts),
    findingsCount: review.findings.length,
    sha: review.commitSha || review.headSha,
  }));

  // 1. Main branch analytics
  const mainAnnotated = annotated.filter((entry) => isDefaultBranch(entry.branch));
  const detectedMainBranch =
    mainAnnotated.find((entry) => entry.branch.length > 0)?.branch ?? "main";
  const mainScores = mainAnnotated.map((entry) => entry.review.score);
  const mainOldestScores = [...mainScores].reverse();
  const mainFullScans = mainAnnotated.filter((entry) => isFullPass(entry.review.pass));
  const mainCommits = mainAnnotated.filter((entry) => entry.review.pass === "commit");
  const mainPrimary = mainFullScans[0] ?? mainAnnotated[0] ?? null;
  const mainScore =
    mainFullScans[0] !== undefined
      ? mainFullScans[0].review.score
      : exponentialWeightedMean(mainScores);

  const mainBranch: MainBranchAnalytics = {
    branchName: detectedMainBranch,
    score: mainScore,
    mean: arithmeticMean(mainScores),
    median: medianOf(mainScores),
    stdDev: stdDevOf(mainScores),
    min: mainScores.length === 0 ? 0 : Math.min(...mainScores),
    max: mainScores.length === 0 ? 0 : Math.max(...mainScores),
    reviews: mainAnnotated.length,
    fullScans: mainFullScans.length,
    commits: mainCommits.length,
    passRate:
      mainAnnotated.length === 0
        ? 0
        : Math.round(
            (mainAnnotated.filter((entry) => entry.review.score >= 90).length / mainAnnotated.length) *
              100,
          ),
    openFindings: mainPrimary?.findingsCount ?? 0,
    exposure: mainPrimary?.exposure ?? 0,
    scoreSum: mainScores.reduce((sum, s) => sum + s, 0),
    trendSlope: trendSlopeOf(mainOldestScores),
    latestAt: mainPrimary?.review.createdAt ?? null,
    latestSha: mainPrimary?.sha ?? null,
  };

  // 2. Commit analytics
  const commitAnnotated = annotated.filter((entry) => entry.review.pass === "commit");
  const commitScores = commitAnnotated.map((entry) => entry.review.score);
  const commitCleanCount = commitAnnotated.filter((entry) => entry.findingsCount === 0).length;
  const commits: CommitAnalyticsSummary = {
    count: commitAnnotated.length,
    score: exponentialWeightedMean(commitScores),
    mean: arithmeticMean(commitScores),
    median: medianOf(commitScores),
    stdDev: stdDevOf(commitScores),
    min: commitScores.length === 0 ? 0 : Math.min(...commitScores),
    max: commitScores.length === 0 ? 0 : Math.max(...commitScores),
    cleanCount: commitCleanCount,
    cleanRate:
      commitAnnotated.length === 0
        ? 0
        : Math.round((commitCleanCount / commitAnnotated.length) * 100),
    totalFindings: commitAnnotated.reduce((sum, entry) => sum + entry.findingsCount, 0),
    exposureSum: commitAnnotated.reduce((sum, entry) => sum + entry.exposure, 0),
    scoreSum: commitScores.reduce((sum, s) => sum + s, 0),
    trendSlope: trendSlopeOf([...commitScores].reverse()),
    items: commitAnnotated.map((entry) => ({
      sha: entry.sha,
      branch: entry.branch,
      score: entry.review.score,
      findings: entry.findingsCount,
      exposure: entry.exposure,
      conclusion: entry.review.conclusion,
      at: entry.review.createdAt,
      ...(entry.review.runUrl ? { runUrl: entry.review.runUrl } : {}),
    })),
  };

  // 3. PR analytics
  const prAnnotated = annotated.filter(
    (entry) => entry.review.pass === "pr" || (entry.review.pullNumber !== null && entry.review.pullNumber > 0),
  );
  const prLatestByKey = new Map<string, (typeof prAnnotated)[number]>();
  for (const entry of prAnnotated) {
    const key =
      entry.review.pullNumber !== null && entry.review.pullNumber > 0
        ? `pr:${entry.review.pullNumber}`
        : `sha:${entry.sha || entry.review.createdAt}`;
    if (!prLatestByKey.has(key)) prLatestByKey.set(key, entry);
  }
  const prLatestScores = [...prLatestByKey.values()].map((entry) => entry.review.score);
  const prAllScores = prAnnotated.map((entry) => entry.review.score);
  const prPassedCount = [...prLatestByKey.values()].filter((entry) => entry.review.score >= 90).length;
  const pullRequests: PrAnalyticsSummary = {
    count: prAnnotated.length,
    uniquePrs: prLatestByKey.size,
    score: exponentialWeightedMean(prLatestScores),
    mean: arithmeticMean(prAllScores),
    median: medianOf(prAllScores),
    stdDev: stdDevOf(prAllScores),
    min: prAllScores.length === 0 ? 0 : Math.min(...prAllScores),
    max: prAllScores.length === 0 ? 0 : Math.max(...prAllScores),
    passedCount: prPassedCount,
    passRate:
      prLatestByKey.size === 0
        ? 0
        : Math.round((prPassedCount / prLatestByKey.size) * 100),
    totalFindings: prAnnotated.reduce((sum, entry) => sum + entry.findingsCount, 0),
    exposureSum: prAnnotated.reduce((sum, entry) => sum + entry.exposure, 0),
    scoreSum: prAllScores.reduce((sum, s) => sum + s, 0),
    trendSlope: trendSlopeOf([...prAllScores].reverse()),
    items: prAnnotated.map((entry) => ({
      pullNumber: entry.review.pullNumber ?? 0,
      sha: entry.sha,
      branch: entry.branch,
      score: entry.review.score,
      findings: entry.findingsCount,
      exposure: entry.exposure,
      conclusion: entry.review.conclusion,
      at: entry.review.createdAt,
      ...(entry.review.runUrl ? { runUrl: entry.review.runUrl } : {}),
    })),
  };

  // 4. Branchwise analytics
  const branchGroups = new Map<string, typeof annotated>();
  for (const entry of annotated) {
    const group = branchGroups.get(entry.branch) ?? [];
    group.push(entry);
    branchGroups.set(entry.branch, group);
  }

  const branchRows: BranchAnalyticsRow[] = [...branchGroups.entries()].map(([branch, group]) => {
    const scores = group.map((entry) => entry.review.score);
    const fullScan = group.find((entry) => isFullPass(entry.review.pass));
    const latest = fullScan ?? group[0]!;
    const cleanCount = group.filter((entry) => entry.findingsCount === 0).length;
    return {
      branch,
      isDefault: isDefaultBranch(branch),
      latestScore: latest.review.score,
      weightedScore: exponentialWeightedMean(scores),
      meanScore: arithmeticMean(scores),
      stdDev: stdDevOf(scores),
      minScore: Math.min(...scores),
      maxScore: Math.max(...scores),
      reviews: group.length,
      fullScans: group.filter((entry) => isFullPass(entry.review.pass)).length,
      commits: group.filter((entry) => entry.review.pass === "commit").length,
      prs: group.filter((entry) => entry.review.pass === "pr").length,
      cleanCount,
      passRate: Math.round((group.filter((entry) => entry.review.score >= 90).length / group.length) * 100),
      openFindings: latest.findingsCount,
      exposure: latest.exposure,
      scoreSum: scores.reduce((sum, s) => sum + s, 0),
      lastAt: group[0]!.review.createdAt,
      latestSha: group[0]!.sha,
    };
  });

  branchRows.sort(
    (a, b) =>
      Number(b.isDefault) - Number(a.isDefault) ||
      b.exposure - a.exposure ||
      a.latestScore - b.latestScore ||
      b.lastAt.localeCompare(a.lastAt),
  );

  let branchWeightedNum = 0;
  let branchWeightedDen = 0;
  for (const row of branchRows) {
    const w = row.isDefault ? 2 : 1;
    branchWeightedNum += row.latestScore * w;
    branchWeightedDen += w;
  }
  const branchLatestScores = branchRows.map((row) => row.latestScore);
  const cleanest = [...branchRows].sort((a, b) => b.latestScore - a.latestScore || a.exposure - b.exposure)[0];
  const riskiest = [...branchRows].sort((a, b) => b.exposure - a.exposure || a.latestScore - b.latestScore)[0];

  const branches: BranchwiseAnalyticsSummary = {
    count: branchRows.length,
    score: branchWeightedDen === 0 ? 0 : clampScore(branchWeightedNum / branchWeightedDen),
    mean: arithmeticMean(branchLatestScores),
    stdDev: stdDevOf(branchLatestScores),
    cleanestBranch: cleanest?.branch ?? null,
    riskiestBranch: riskiest?.branch ?? null,
    items: branchRows,
  };

  // 5. Composite summation across all active dimensions
  const rawTerms: Array<{
    key: CompositeDimensionKey;
    label: string;
    score: number;
    baseWeight: number;
    samples: number;
  }> = [
    { key: "main", label: "Main branch", score: mainBranch.score, baseWeight: BASE_WEIGHTS.main, samples: mainBranch.reviews },
    { key: "commits", label: "Commits", score: commits.score, baseWeight: BASE_WEIGHTS.commits, samples: commits.count },
    { key: "prs", label: "Pull requests", score: pullRequests.score, baseWeight: BASE_WEIGHTS.prs, samples: pullRequests.count },
    { key: "branches", label: "Branches", score: branches.score, baseWeight: BASE_WEIGHTS.branches, samples: branches.count },
  ];

  const activeWeightSum = rawTerms
    .filter((term) => term.samples > 0)
    .reduce((sum, term) => sum + term.baseWeight, 0);

  const terms: CompositeScoreTerm[] = rawTerms.map((term) => {
    const active = term.samples > 0 && activeWeightSum > 0;
    const weight = active ? round2(term.baseWeight / activeWeightSum) : 0;
    const contribution = active ? round2((term.baseWeight / activeWeightSum) * term.score) : 0;
    return {
      key: term.key,
      label: term.label,
      score: term.score,
      baseWeight: term.baseWeight,
      weight,
      contribution,
      active,
      samples: term.samples,
    };
  });

  const compositeScore =
    activeWeightSum === 0
      ? 0
      : clampScore(terms.reduce((sum, term) => sum + term.contribution, 0));

  const allScores = newestFirst.map((review) => review.score);
  const allOldestScores = oldestFirst.map((review) => review.score);
  const totalScorePoints = allScores.reduce((sum, s) => sum + s, 0);
  const maxScorePoints = allScores.length * 100;
  const globalStdDev = stdDevOf(allScores);

  const activeFormulaParts = terms
    .filter((term) => term.active)
    .map((term) => `${term.weight.toFixed(2)}×${term.score}`);
  const formula =
    activeFormulaParts.length === 0
      ? "No reviews stored yet"
      : `${activeFormulaParts.join(" + ")} = ${compositeScore}`;

  const composite: CompositeAnalytics = {
    score: compositeScore,
    totalReviews: newestFirst.length,
    totalScorePoints,
    maxScorePoints,
    cumulativeEfficiency:
      maxScorePoints === 0 ? 0 : round1((totalScorePoints / maxScorePoints) * 100),
    mean: arithmeticMean(allScores),
    median: medianOf(allScores),
    stdDev: globalStdDev,
    stabilityIndex: stabilityIndexOf(globalStdDev),
    trendSlope: trendSlopeOf(allOldestScores),
    totalFindings: annotated.reduce((sum, entry) => sum + entry.findingsCount, 0),
    totalExposure: annotated.reduce((sum, entry) => sum + entry.exposure, 0),
    terms,
    formula,
  };

  return {
    composite,
    mainBranch,
    commits,
    pullRequests,
    branches,
  };
}

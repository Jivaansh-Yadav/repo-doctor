/**
 * The auto-fix planner. The interesting cases are all refusals: the point of the feature is that it
 * does almost nothing, and can prove even that.
 */

import { describe, expect, it } from "vitest";
import {
  applyLineEdits,
  AUTO_FIX_RULES,
  describePlan,
  MAX_FIX_FILES,
  planAutoFix,
  refuseReason,
  type Finding,
} from "../src/index.js";

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "f1",
    ruleId: "DEP-001",
    legacyId: "deps/osv",
    category: "dependencies",
    severity: "high",
    confidence: "high",
    file: "package.json",
    line: 4,
    title: "axios@1.6.0 has 1 advisory",
    why: "",
    fixHint: "",
    pass: "scheduled",
    fix: {
      safety: "safe",
      edits: [{ file: "package.json", line: 4, replacement: '    "axios": "^1.7.4",' }],
    },
    ...overrides,
  };
}

const manifest = (version: string) =>
  [
    "{",
    '  "dependencies": {',
    '    "zod": "^3.23.8",',
    `    "axios": "${version}",`,
    "  }",
    "}",
    "",
  ].join("\n");

const quiet = async () => [];

describe("applyLineEdits", () => {
  it("applies bottom-up so an earlier edit cannot move a later line", () => {
    const text = ["a", "b", "c"].join("\n");
    const result = applyLineEdits(text, [
      { line: 1, replacement: "A" },
      { line: 3, replacement: "C\nC2" },
    ]);
    expect(result.text).toBe(["A", "b", "C", "C2"].join("\n"));
    expect(result.applied).toHaveLength(2);
  });

  it("skips a line that does not exist instead of guessing", () => {
    const result = applyLineEdits("a\nb", [{ line: 9, replacement: "x" }]);
    expect(result.text).toBe("a\nb");
    expect(result.skipped).toHaveLength(1);
    expect(result.applied).toHaveLength(0);
  });
});

describe("refuseReason", () => {
  it("accepts a rule whose fix was reviewed for it", () => {
    expect(refuseReason(finding())).toBeNull();
  });

  it("refuses a rule outside the allowlist, however safe it says it is", () => {
    expect(refuseReason(finding({ ruleId: "SEC-001" }))).toBe("the fix needs a person to read it");
  });

  it("refuses a fix the rule itself marked for review", () => {
    const review = finding({
      fix: { safety: "review", edits: [{ file: "package.json", line: 4, replacement: "x" }] },
    });
    expect(refuseReason(review)).toBe("the rule marked the fix as needing review");
  });

  it("refuses a fix that spans files or too many lines", () => {
    const wide = finding({
      fix: {
        safety: "safe",
        edits: [
          { file: "package.json", line: 4, replacement: "a" },
          { file: "package-lock.json", line: 9, replacement: "b" },
        ],
      },
    });
    expect(refuseReason(wide)).toBe("the fix spans more than one file");

    const tall = finding({
      fix: {
        safety: "safe",
        edits: [1, 2, 3, 4].map((line) => ({ file: "package.json", line, replacement: "x" })),
      },
    });
    expect(refuseReason(tall)).toBe("the fix touches more than three lines");
  });

  it("refuses a finding with no fix at all", () => {
    expect(refuseReason(finding({ fix: undefined }))).toBe("the rule offered no fix");
  });
});

describe("planAutoFix", () => {
  it("returns a change when the re-check agrees", async () => {
    const plan = await planAutoFix({
      findings: [finding()],
      read: () => manifest("1.6.0"),
      recheck: quiet,
    });

    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0]?.path).toBe("package.json");
    expect(plan.changes[0]?.after).toContain('"axios": "^1.7.4"');
    expect(plan.changes[0]?.lines).toEqual([4]);
    expect(plan.applied).toHaveLength(1);
    expect(plan.refused).toBeUndefined();
  });

  it("keeps the caret or tilde the manifest already used", async () => {
    const plan = await planAutoFix({
      findings: [
        finding({
          fix: {
            safety: "safe",
            edits: [{ file: "package.json", line: 4, replacement: '    "axios": "^1.7.4",' }],
          },
        }),
      ],
      read: () => manifest("^1.6.0"),
      recheck: quiet,
    });
    expect(plan.changes[0]?.after).toContain('"axios": "^1.7.4"');
  });

  it("discards the patch when the finding survives the re-check", async () => {
    const plan = await planAutoFix({
      findings: [finding()],
      read: () => manifest("1.6.0"),
      recheck: async () => [finding({ line: 4 })],
    });

    expect(plan.changes).toEqual([]);
    expect(plan.refused).toBe("no fix survived the re-check");
    expect(plan.skipped[0]?.reason).toBe("the finding is still reported after the fix");
  });

  it("discards the patch when the fix introduces a different finding", async () => {
    const plan = await planAutoFix({
      findings: [finding()],
      read: () => manifest("1.6.0"),
      recheck: async () => [
        finding({ ruleId: "AGT-007", file: "package.json", line: 2, title: "elided code" }),
      ],
    });

    expect(plan.changes).toEqual([]);
    expect(plan.skipped.some((entry) => entry.reason.includes("AGT-007"))).toBe(true);
  });

  it("discards the patch when the re-check itself fails", async () => {
    const plan = await planAutoFix({
      findings: [finding()],
      read: () => manifest("1.6.0"),
      recheck: async () => {
        throw new Error("OSV answered 503");
      },
    });
    expect(plan.changes).toEqual([]);
    expect(plan.refused).toContain("OSV answered 503");
  });

  it("skips a line the file no longer has", async () => {
    const plan = await planAutoFix({
      findings: [
        finding({
          line: 90,
          fix: { safety: "safe", edits: [{ file: "package.json", line: 90, replacement: "x" }] },
        }),
      ],
      read: () => manifest("1.6.0"),
      recheck: quiet,
    });
    expect(plan.changes).toEqual([]);
    expect(plan.skipped[0]?.reason).toBe("line 90 is not in package.json");
  });

  it("refuses a plan that would touch too many files", async () => {
    const findings = Array.from({ length: MAX_FIX_FILES + 1 }, (_, index) =>
      finding({
        file: `packages/p${index}/package.json`,
        fix: {
          safety: "safe",
          edits: [{ file: `packages/p${index}/package.json`, line: 4, replacement: "x" }],
        },
      }),
    );
    const plan = await planAutoFix({
      findings,
      read: () => manifest("1.6.0"),
      recheck: quiet,
    });
    expect(plan.changes).toEqual([]);
    expect(plan.refused).toContain("more than the");
  });

  it("says so when nothing offered a fix", async () => {
    const plan = await planAutoFix({
      findings: [finding({ ruleId: "SEC-001" })],
      read: () => manifest("1.6.0"),
      recheck: quiet,
    });
    expect(plan.refused).toBe("no finding offered a mechanical fix");
    expect(plan.skipped).toHaveLength(1);
  });

  it("applies nothing when the replacement is the line that is already there", async () => {
    const same = '    "axios": "1.6.0",';
    const plan = await planAutoFix({
      findings: [
        finding({
          fix: { safety: "safe", edits: [{ file: "package.json", line: 4, replacement: same }] },
        }),
      ],
      read: () => manifest("1.6.0"),
      recheck: quiet,
    });
    expect(plan.changes).toEqual([]);
    expect(plan.skipped[0]?.reason).toBe("the replacement is identical to the current line");
  });
});

describe("describePlan", () => {
  it("lists what changed and what it deliberately left", async () => {
    const plan = await planAutoFix({
      findings: [finding(), finding({ id: "f2", ruleId: "SEC-001", file: "src/x.ts", line: 2 })],
      read: () => manifest("1.6.0"),
      recheck: quiet,
    });
    const body = describePlan(plan);

    expect(body).toContain("| `package.json` | 4 | `DEP-001` |");
    expect(body).toContain("Left for a person:");
    expect(body).toContain("`SEC-001` — the fix needs a person to read it");
    expect(body).toContain("never merged automatically");
  });
});

describe("the allowlist", () => {
  it("holds only rules that ship a safe one-line fix", () => {
    expect([...AUTO_FIX_RULES]).toEqual(["DEP-001"]);
  });
});

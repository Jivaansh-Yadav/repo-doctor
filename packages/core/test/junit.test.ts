import { describe, expect, it } from "vitest";
import { junitAnnotations, junitCheckTitle, junitHeadline, parseJunit, renderJunitSummary } from "../src/junit.js";

/** The shape vitest writes, including the entities and the stack it puts in `<failure>`. */
const SAMPLE = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="3" failures="1" errors="0" time="0.403">
    <testsuite name="packages/core/test/score.test.ts" tests="2" failures="0" errors="0" skipped="0" time="0.031">
        <testcase classname="packages/core/test/score.test.ts" name="score &gt; is 100 on a clean repository" time="0.002"></testcase>
        <testcase classname="packages/core/test/score.test.ts" name="score &gt; counts a critical as 25" time="0.001"></testcase>
    </testsuite>
    <testsuite name="apps/dashboard/test/charts.test.tsx" tests="2" failures="1" errors="0" skipped="1" time="0.372">
        <testcase classname="apps/dashboard/test/charts.test.tsx" name="labels &lt;axis&gt; with &quot;quotes&quot;" time="0.006">
            <failure message="expected 2 to be 3 // Object.is equality" type="AssertionError">
AssertionError: expected 2 to be 3 // Object.is equality

 ❯ apps/dashboard/test/charts.test.tsx:41:15
            </failure>
        </testcase>
        <testcase classname="apps/dashboard/test/charts.test.tsx" name="is skipped" time="0">
            <skipped/>
        </testcase>
    </testsuite>
</testsuites>`;

describe("junit", () => {
  it("counts tests, failures and skips from the report", () => {
    const report = parseJunit(SAMPLE);
    expect(report.tests).toBe(4);
    expect(report.failed).toBe(1);
    expect(report.skipped).toBe(1);
    expect(report.passed).toBe(2);
    expect(report.suites).toHaveLength(2);
    // The wrapper's wall clock, not the sum of the cases.
    expect(report.seconds).toBeCloseTo(0.403, 3);
  });

  it("decodes entities in test names, so a test that asserts on < and & reads right", () => {
    const report = parseJunit(SAMPLE);
    const names = report.suites.flatMap((suite) => suite.name);
    expect(names).toEqual(["packages/core/test/score.test.ts", "apps/dashboard/test/charts.test.tsx"]);
    const summary = renderJunitSummary(report);
    expect(summary).toContain('labels <axis> with "quotes"');
  });

  it("puts the failures first and keeps the assertion message, not the stack", () => {
    const report = parseJunit(SAMPLE);
    expect(report.failures[0]?.message).toBe("expected 2 to be 3 // Object.is equality");
    const summary = renderJunitSummary(report);
    expect(summary).toContain("**2 passed, 1 failed, 1 skipped**");
    expect(summary.indexOf("| Test | File | Message |")).toBeLessThan(summary.indexOf("#### Files with failures"));
  });

  it("turns a stack into an annotation on the line that failed", () => {
    const [annotation] = junitAnnotations(parseJunit(SAMPLE));
    expect(annotation).toMatchObject({ file: "apps/dashboard/test/charts.test.tsx", line: 41 });
    expect(annotation?.message).toContain("expected 2 to be 3");
  });

  it("says so instead of rendering an empty table when nothing ran", () => {
    const report = parseJunit("<testsuites tests=\"0\" failures=\"0\" />");
    expect(report.tests).toBe(0);
    expect(junitCheckTitle(report)).toBe("No tests ran");
    expect(renderJunitSummary(report)).toContain("no tests");
  });

  it("titles a green run with the count and the time", () => {
    const clean = parseJunit(
      `<testsuites tests="2" time="1.5"><testsuite name="a.test.ts" tests="2"><testcase classname="a.test.ts" name="one" time="0.5"></testcase><testcase classname="a.test.ts" name="two" time="0.5"></testcase></testsuite></testsuites>`,
    );
    expect(junitCheckTitle(clean)).toBe("2 tests passed in 1.5s");
    expect(junitHeadline(clean)).toBe("2/2 passed · 1.5s");
    expect(parseJunit(SAMPLE).tests).toBe(4);
  });
});

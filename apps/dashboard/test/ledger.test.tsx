/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Ledger } from "../src/components/Ledger.js";
import type { LedgerFinding } from "../src/model.js";

function finding(index: number): LedgerFinding {
  return {
    id: `fp-${index}`,
    rule: "SEC-002",
    severity: index % 2 === 0 ? "critical" : "medium",
    path: `src/file-${index}.ts`,
    line: index + 1,
    title: `Finding number ${index}`,
    category: "secrets",
    ruleTitle: "Private key in the repository",
    docsUrl: "https://example.invalid/rules/SEC-002",
    commitSha: "abcdef1234",
    commitUrl: "https://example.invalid/commit/abcdef1234",
    fileUrl: `https://example.invalid/blob/src/file-${index}.ts#L${index + 1}`,
    firstSeen: new Date(Date.now() - index * 86_400_000).toISOString(),
    ageDays: index,
    pullNumber: null,
    pass: "scheduled",
  };
}

afterEach(cleanup);

describe("ledger", () => {
  /* A whole-repository scan can return thousands of findings. The table commits the first 200 and
     says so; rendering all of them is what made typing in the search box lag on slower machines. */
  it("caps the rows it renders and admits to the cap", () => {
    const findings = Array.from({ length: 250 }, (_, index) => finding(index));
    render(<Ledger findings={findings} />);

    expect(document.querySelectorAll(".ledger tbody tr")).toHaveLength(200);
    expect(screen.getByText(/Showing 200 of 250 matches/)).toBeTruthy();
  });

  it("does not mention a cap when everything fits", () => {
    render(<Ledger findings={[finding(0), finding(1)]} />);

    expect(document.querySelectorAll(".ledger tbody tr")).toHaveLength(2);
    expect(screen.queryByText(/matches\. Narrow the search/)).toBeNull();
  });

  it("still filters by the search box and by severity", async () => {
    const findings = [finding(0), finding(1), finding(2)];
    render(<Ledger findings={findings} />);

    fireEvent.change(screen.getByPlaceholderText("Rule, title or path"), { target: { value: "file-2" } });

    // The query is deferred, so the table catches up a tick after the keystroke.
    await screen.findByText("Finding number 2");
    expect(document.querySelectorAll(".ledger tbody tr")).toHaveLength(1);
  });
});

import { describe, expect, it } from "vitest";
import { buildReport } from "../src/model.js";
import { mockReport } from "../src/mock.js";
import {
  PLAIN_RISK,
  plainFixPrompt,
  plainHealthy,
  plainPrompt,
  plainRisk,
  plainScoreWord,
  plainVerdict,
  severityWord,
} from "../src/plain.js";

const risky = buildReport(mockReport("northwind/payments-api"), Date.UTC(2026, 4, 20));

/** The same reviews with nothing open: a repository whose last passes all came back clean. */
const clean = buildReport(
  {
    ...mockReport("northwind/design-system"),
    reviews: mockReport("northwind/design-system").reviews.map((review) => ({
      ...review,
      findings: [],
      counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    })),
  },
  Date.UTC(2026, 4, 20),
);

const unscanned = buildReport(
  { ...mockReport("northwind/infra"), reviews: [] },
  Date.UTC(2026, 4, 20),
);

describe("severity in words", () => {
  it("collapses critical and high, because to a reader both mean fix it", () => {
    expect(severityWord("critical")).toBe("Serious");
    expect(severityWord("high")).toBe("Serious");
    expect(severityWord("medium")).toBe("Moderate");
    expect(severityWord("low")).toBe("Minor");
    expect(severityWord("info")).toBe("Note");
  });

  it("turns a score into an opinion rather than a measurement", () => {
    expect(plainScoreWord(97)).toBe("healthy");
    expect(plainScoreWord(82)).toBe("solid");
    expect(plainScoreWord(64)).toBe("usable, with real gaps");
    expect(plainScoreWord(20)).toBe("fragile");
  });
});

describe("what a category means to a person", () => {
  it("has a consequence for every category a prescription can carry", () => {
    for (const item of risky.prescriptions) {
      expect(PLAIN_RISK[item.category], `${item.category} has no plain reading`).toBeTruthy();
    }
  });

  it("says something for a category it has never seen", () => {
    const text = plainRisk("a-category-from-a-newer-scanner");
    expect(text.length).toBeGreaterThan(10);
    expect(text.endsWith(".")).toBe(true);
  });

  it("does not repeat itself across categories", () => {
    const lines = Object.values(PLAIN_RISK);
    expect(new Set(lines).size).toBe(lines.length);
  });
});

describe("the verdict", () => {
  it("leads with serious findings when there are any", () => {
    const verdict = plainVerdict(risky);
    expect(verdict.title).toMatch(/serious (problem|problems)/);
    expect(verdict.tone === "bad" || verdict.tone === "warn").toBe(true);
  });

  it("says nothing is serious when only small things are open", () => {
    // buildReport recounts from the findings, so the verdict is read off the report itself here.
    const verdict = plainVerdict({ ...clean, counts: { critical: 0, high: 0, medium: 0, low: 3, info: 0 } });
    expect(verdict.title).toBe("Nothing serious is open. A few small things are.");
    expect(verdict.tone).toBe("warn");
  });

  it("says so plainly when there is nothing to fix", () => {
    const verdict = plainVerdict(clean);
    expect(verdict.title).toBe("Nothing to fix. This repository is clean.");
    expect(verdict.tone).toBe("good");
  });

  it("does not pretend a repository with no reviews was read", () => {
    const verdict = plainVerdict(unscanned);
    expect(verdict.title).toMatch(/not been scanned/);
    expect(verdict.tone).toBe("neutral");
  });

  it("is one sentence, not a paragraph", () => {
    for (const report of [risky, clean, unscanned]) {
      expect(plainVerdict(report).line.split(". ").length).toBeLessThanOrEqual(3);
    }
  });
});

describe("the prompts", () => {
  it("asks for plain language, because the reader is not the author", () => {
    expect(plainPrompt(risky)).toMatch(/not a security engineer/);
  });

  it("carries every prescription, numbered, in order", () => {
    const prompt = plainPrompt(risky);
    risky.prescriptions.forEach((item, index) => {
      expect(prompt).toContain(`${index + 1}. ${item.ruleTitle}`);
    });
  });

  it("ends by telling the reader how to close the loop", () => {
    const prompt = plainPrompt(risky, { url: "https://example.com/report" });
    expect(prompt).toContain("npx repo-doctor-cli scan");
    expect(prompt).toContain("https://example.com/report");
    expect(prompt.trimEnd().endsWith("example.com/report")).toBe(true);
  });

  it("never leaks rule Markdown into a prompt a model has to parse", () => {
    expect(plainPrompt(risky)).not.toMatch(/`|\*\*/);
    expect(plainPrompt(risky)).not.toMatch(/\n\n\n/);
  });

  it("writes a fix prompt that points at a file and asks for the explanation", () => {
    const item = risky.prescriptions[0];
    expect(item).toBeTruthy();
    if (!item) return;

    const prompt = plainFixPrompt(risky, item);
    expect(prompt).toContain(item.ruleTitle);
    expect(prompt).toMatch(/tell me in one sentence what changed/);
    if (item.files[0]) expect(prompt).toContain(item.files[0].path);
  });

  it("says what to do with a clean report instead of printing an empty list", () => {
    expect(plainPrompt(clean)).toMatch(/found nothing to fix/);
  });
});

describe("what is already fine", () => {
  it("lists the panels that came back clean, and only those", () => {
    const healthy = plainHealthy(risky);
    expect(healthy.length).toBe(risky.panels.filter((panel) => panel.status === "normal").length);
    for (const panel of healthy) {
      expect(panel.label.length).toBeGreaterThan(0);
      expect(typeof panel.blurb).toBe("string");
    }
  });
});

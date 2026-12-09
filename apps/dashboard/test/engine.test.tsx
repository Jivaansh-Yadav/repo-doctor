/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DETERMINISTIC_COUNT, DETERMINISTIC_RULES, MODEL_RULE_IDS, RULE_COUNT } from "../src/engine.js";
import { RULES } from "../src/catalog.js";
import { EngineStrip } from "../src/components/Engine.js";

afterEach(cleanup);

describe("the deterministic claim", () => {
  /* The strip says "N rules, no model in the decision path". N is derived, so the only way the claim
     can go wrong is the list of model rules: a new rule that needs an LLM and is not named here would
     be counted as deterministic. This pins both directions. */
  it("counts every rule except the named model rules", () => {
    expect(DETERMINISTIC_COUNT).toBe(RULE_COUNT - MODEL_RULE_IDS.length);
    expect(DETERMINISTIC_RULES.map((rule) => rule.id)).toEqual(
      RULES.map((rule) => rule.id).filter((id) => !MODEL_RULE_IDS.includes(id)),
    );
  });

  it("names a model rule that is actually in the catalogue", () => {
    expect(MODEL_RULE_IDS.length).toBeGreaterThan(0);
    for (const id of MODEL_RULE_IDS) {
      expect(RULES.some((rule) => rule.id === id && rule.needs.includes("llm"))).toBe(true);
    }
  });

  it("writes the count and the exception into the strip", () => {
    render(<EngineStrip tail="A repository scores the same on every scan of the same commit." />);

    const strip = document.querySelector(".engine-strip");
    // One paragraph, so the claim reads as one sentence to a screen reader as well.
    expect(strip?.textContent).toContain(`${DETERMINISTIC_COUNT} rules, no model in the decision path`);
    expect(strip?.textContent).toContain("runs only when a key is set");
    expect(strip?.textContent).toContain("A repository scores the same on every scan of the same commit.");
  });
});

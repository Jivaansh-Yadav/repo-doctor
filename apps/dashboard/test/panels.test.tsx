/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PanelGrid } from "../src/components/PanelGrid.js";
import type { Panel } from "../src/model.js";

const COUNTS = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };

function panel(category: string, label: string): Panel {
  return {
    category,
    label,
    blurb: `${label} blurb`,
    status: "normal",
    score: 100,
    findings: 0,
    counts: COUNTS,
    rules: [],
    lastSeen: null,
    spark: [0, 0, 0, 0],
  };
}

const PANELS = [panel("secrets", "Secrets"), panel("agent", "Agent safety")];

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe("panel grid", () => {
  it("opens and closes every panel from the toolbar", () => {
    const { container } = render(<PanelGrid panels={PANELS} scope="test/repo" />);

    const chip = container.querySelector(".panels-toolbar .chip");
    const bodies = () => [...container.querySelectorAll(".panel-rest")];
    const toggles = () => [...container.querySelectorAll(".panel-toggle")];

    // Every panel starts folded, so the toolbar offers the opposite move.
    expect(chip?.textContent).toBe("Expand all");
    expect(bodies().every((body) => body.hasAttribute("hidden"))).toBe(true);
    expect(toggles().every((toggle) => toggle.getAttribute("aria-expanded") === "false")).toBe(true);

    fireEvent.click(chip as HTMLElement);
    expect(chip?.textContent).toBe("Collapse all");
    expect(bodies().some((body) => body.hasAttribute("hidden"))).toBe(false);
    expect(toggles().every((toggle) => toggle.getAttribute("aria-expanded") === "true")).toBe(true);

    fireEvent.click(chip as HTMLElement);
    expect(chip?.textContent).toBe("Expand all");
    expect(bodies().every((body) => body.hasAttribute("hidden"))).toBe(true);
  });
});

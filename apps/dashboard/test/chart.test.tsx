/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CHART_SLOTS, chartSlot } from "../src/chart.js";
import { ChartIndex, ChartTitle } from "../src/components/Chart.js";

afterEach(cleanup);

describe("chart shorthand", () => {
  /* The four slots are the page's vocabulary, so the list itself is worth a test: a duplicated code
     or a lost anchor would drift the index, the card titles and the PDF kickers apart silently. */
  it("keeps one code, one term and one anchor per slot", () => {
    expect(CHART_SLOTS.map((slot) => slot.code)).toEqual(["Dx", "Hx", "Sx", "Tx"]);
    expect(CHART_SLOTS.map((slot) => slot.term)).toEqual(["Diagnosis", "History", "Symptoms", "Treatment"]);
    expect(new Set(CHART_SLOTS.map((slot) => slot.href)).size).toBe(4);
    for (const slot of CHART_SLOTS) expect(chartSlot(slot.slot)).toBe(slot);
  });

  /* Case is the whole shorthand: "HX" is a different reading, and CSS that uppercases the abbr would
     quietly turn a clinician's Hx into shouting. The markup keeps it. */
  it("renders the code with its case intact and the term on the title", () => {
    render(
      <ChartTitle slot="hx">
        History
      </ChartTitle>,
    );

    const mark = document.querySelector("abbr.chart-code");
    expect(mark?.textContent).toBe("Hx");
    expect(mark?.getAttribute("title")).toContain("History");
    expect(screen.getByText("History")).toBeTruthy();
  });

  it("gives the index one jump link per slot", () => {
    render(<ChartIndex />);

    const links = [...document.querySelectorAll<HTMLAnchorElement>(".chart-index-item")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "#diagnosis",
      "#history",
      "#findings",
      "#treatment",
    ]);
    expect(links.map((link) => link.textContent)).toEqual([
      "DxDiagnosis",
      "HxHistory",
      "SxSymptoms",
      "TxTreatment",
    ]);
  });
});

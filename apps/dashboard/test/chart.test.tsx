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
    render(<ChartIndex base="/r/acme/app" />);

    const links = [...document.querySelectorAll<HTMLAnchorElement>(".chart-index-item")];
    // The route is a real path and the section is a real fragment, so the link is an ordinary URL:
    // the browser can open it in a new tab and land on the same place.
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/r/acme/app#diagnosis",
      "/r/acme/app#history",
      "/r/acme/app#findings",
      "/r/acme/app#treatment",
    ]);
    expect(links.map((link) => link.textContent)).toEqual([
      "DxDiagnosis",
      "HxHistory",
      "SxSymptoms",
      "TxTreatment",
    ]);
  });

  it("scrolls to the section it names, and keeps the URL honest", () => {
    const scrolled: number[] = [];
    const original = window.scrollTo;
    window.scrollTo = ((options: ScrollToOptions | number) => {
      scrolled.push(typeof options === "number" ? options : (options.top ?? 0));
    }) as typeof window.scrollTo;
    const section = document.createElement("section");
    section.id = "findings";
    document.body.append(section);

    render(<ChartIndex base="/r/acme/app" />);
    const link = [...document.querySelectorAll<HTMLAnchorElement>(".chart-index-item")][2];
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    link?.dispatchEvent(event);

    // jsdom has no layout, so the target of the scroll is checked for being a number rather than for
    // its value: what matters here is that the click scrolled at all, and did not become a route.
    expect(scrolled).toHaveLength(1);
    expect(Number.isFinite(scrolled[0])).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    // Recorded, not pushed: a section is a place on the page, not another page to go back to.
    expect(window.location.pathname).toBe("/r/acme/app");
    expect(window.location.hash).toBe("#findings");

    window.scrollTo = original;
    section.remove();
  });
});

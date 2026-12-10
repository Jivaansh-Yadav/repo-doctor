/**
 * The rail's pin control is deliberately shy: it is invisible until you point at the row, or reach it
 * with the keyboard, or it is already pinned. None of those three states can be exercised in jsdom
 * (no cascade, no `:hover`, no media queries), so this test reads the stylesheet and holds the rules
 * that make the control reachable.
 *
 * The one that matters most is `[aria-pressed="true"]`: if the pinned state lost its opacity rule, an
 * unpin would only be possible by hovering exactly the row you just pinned, and a keyboard user would
 * have no visible sign of which repository is held at the top.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(fileURLToPath(new URL("../src/styles.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** Every `selector { body }` rule as `[selector, body]`. */
const rules = (CSS.match(/[^{}]+{[^}]*}/g) ?? []).map((rule) => {
  const at = rule.indexOf("{");
  return [rule.slice(0, at).trim(), rule.slice(at + 1, -1)] as const;
});

function rule(selector: string) {
  return rules.find(([s]) => s === selector)?.[1];
}

describe("rail pin", () => {
  it("is hidden on the rail until the row is used", () => {
    expect(rule(".pin--rail")).toMatch(/opacity:\s*0\b/);

    const reveal = rules.filter(([, body]) => /opacity:\s*1\b/.test(body));
    const selectors = reveal.map(([selector]) => selector).join(", ");
    expect(selectors).toContain(".rail-item:hover .pin--rail");
    expect(selectors).toContain(".rail-item:focus-within .pin--rail");
    expect(selectors).toContain('.pin--rail[aria-pressed="true"]');
  });

  it("stays visible where there is no hover to reveal it", () => {
    const noHover = /@media \(hover: none\) \{([\s\S]*?)\n\}/.exec(CSS)?.[1] ?? "";
    expect(noHover).toMatch(/\.pin--rail\s*\{[^}]*opacity:\s*1/);
  });

  it("sits inline, so a table cell can hold it beside the row arrow", () => {
    // A block-level control would push the arrow onto its own line inside the directory's action cell.
    expect(rule(".pin")).toMatch(/display:\s*inline-grid/);
  });

  it("does not paint itself into the dark theme's raised surface", () => {
    // The rail's hover background and the pin's own hover background live on different elements; a
    // `[data-theme="dark"] .pin` paint would leave the glyph colour as the only signal of hover.
    const dark = rules.filter(([selector]) => selector.includes('[data-theme="dark"]') && /\.pin\b/.test(selector));
    expect(dark).toHaveLength(0);
  });
});

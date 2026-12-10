/**
 * The severity filter's selected chip is painted as the inverse surface: near-black pill with white
 * ink in light, near-white pill with dark ink in dark. That pairing only works if nothing else
 * repaints half of it.
 *
 * Something did. The dark theme raises chips and pills off the card so they are not invisible on a
 * dark surface, and that block landed after `.chip.is-active` with the same specificity, so it took
 * the fill while `.is-active` kept its ink — a dark pill with a dark label, the filter you had just
 * clicked reading as switched off. The hover rule had the same problem from the other side.
 *
 * A jsdom test cannot compute a cascade against `var()` chains, so this one reads the stylesheet and
 * holds the two rules apart.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(fileURLToPath(new URL("../src/styles.css", import.meta.url)), "utf8");

/** Every `selector { body }` rule as `[selector, body]`, comments stripped. */
const rules = (CSS.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^}]*\}/g) ?? []).map((rule) => {
  const at = rule.indexOf("{");
  return [rule.slice(0, at).trim(), rule.slice(at + 1, -1)] as const;
});

describe("chip selection", () => {
  it("paints the selected chip as the inverse surface", () => {
    const active = rules.find(([selector]) => selector === ".chip.is-active");
    expect(active, ".chip.is-active rule").toBeDefined();
    expect(active?.[1]).toMatch(/background:\s*var\(--surface-inverse\)/);
    expect(active?.[1]).toMatch(/color:\s*var\(--surface-card\)/);
  });

  it("keeps the dark theme off a selected chip", () => {
    const dark = rules.filter(
      ([selector]) => selector.includes(`[data-theme="dark"]`) && /\.chip\b/.test(selector),
    );
    expect(dark.length).toBeGreaterThan(0);

    for (const [selector, body] of dark) {
      if (!/background\s*:|color\s*:/.test(body)) continue;
      for (const part of selector.split(",").map((piece) => piece.trim())) {
        if (!/\.chip\b/.test(part)) continue;
        expect(part, `${part} must not match a selected chip`).toContain(":not(.is-active)");
      }
    }
  });
});

/**
 * A folded panel's state was always right; the stylesheet was not. `display: inline-flex` on
 * `.panel-rest` outranked the UA sheet's `[hidden] { display: none }`, so a folded panel painted its
 * body anyway and the toolbar's expand/collapse appeared to do nothing. This guard reads the
 * stylesheet itself (a jsdom test cannot compute cascade against a `hidden` attribute), and fails if
 * any rule ever gives the body a display outside the `:not([hidden])` scope.
 *
 * Node environment, so `import.meta.url` resolves to a `file:` URL.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(fileURLToPath(new URL("../src/styles.css", import.meta.url)), "utf8");

describe("panel folding", () => {
  it("only gives the body a display while the panel is open", () => {
    const rules = CSS.match(/[^{}]*\.panel-rest[^{]*\{[^}]*\}/g) ?? [];
    expect(rules.length).toBeGreaterThan(0);

    for (const rule of rules) {
      const [selector = "", body = ""] = rule.split("{");
      if (!/display\s*:/.test(body)) continue;
      expect(selector).toContain(":not([hidden])");
    }
  });
});

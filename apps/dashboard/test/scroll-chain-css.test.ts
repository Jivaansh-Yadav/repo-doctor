/**
 * Scrolling inside a bounded list has to hand the wheel back to the page when the list ends. That is
 * the browser's default — a scroll container consumes the gesture until it can't, then the parent
 * gets it — but only if nothing sets `overscroll-behavior: contain`, which severs the hand-off.
 *
 * Something did, on every bounded card and on the rail. The visible symptom was not a scrollbar at
 * all: a card whose list happens to fit its box, or one scrolled to its last row, was a dead patch
 * where the wheel did nothing and the page sat still. Removing it is not a behaviour trick — it is
 * putting the default back, so the list still scrolls first and the page moves after it.
 *
 * jsdom has no wheel events and no layout, so this guard reads the stylesheet.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(fileURLToPath(new URL("../src/styles.css", import.meta.url)), "utf8");

const rules = (CSS.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^}]*\}/g) ?? []).map((rule) => {
  const at = rule.indexOf("{");
  return [rule.slice(0, at).trim(), rule.slice(at + 1, -1)] as const;
});

/** Every declaration of `property` in the sheet, with the selector that made it. */
function declarations(property: string): Array<[string, string]> {
  const found: Array<[string, string]> = [];
  for (const [selector, body] of rules) {
    const match = body.match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, "i"));
    if (match !== null) found.push([selector, match[1]!.trim()]);
  }
  return found;
}

describe("scroll chaining", () => {
  it("lets a bounded list hand the wheel back to the page", () => {
    const region = rules.find(([selector]) => selector.includes(".card--scroll > .card-bleed"))?.[1];
    expect(region, "the scroll region of a bounded card").toBeDefined();
    expect(region).toMatch(/overflow-y:\s*auto/);
    expect(region).not.toMatch(/overscroll-behavior/);
  });

  it("does not cut the hand-off anywhere a page scroll should continue", () => {
    // The rail is chrome but it is also a column of the page: pointing at it must not strand the
    // wheel. The prompt block is a capped piece of content for the same reason.
    const blocking = declarations("overscroll-behavior").filter(([, value]) =>
      /contain|none/i.test(value),
    );
    expect(blocking.map(([selector]) => selector)).toEqual([]);
  });

  it("keeps horizontal chaining contained on a table that scrolls sideways", () => {
    // A trackpad swipe that reaches the end of a wide table must not become a browser back gesture.
    // This is the one axis where containing is the point.
    const table = rules.find(([selector]) => selector === ".table-scroll")?.[1];
    expect(table, ".table-scroll").toBeDefined();
    expect(table).toMatch(/overscroll-behavior-x:\s*contain/);
  });
});

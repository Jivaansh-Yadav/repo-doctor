/**
 * The report's tables were built for a desk: six columns of findings and five of commits, all of
 * which fit a laptop and none of which fit a phone. On a narrow window the table kept its columns,
 * overflowed the card, and the only way to read a finding was to drag the list sideways inside a
 * card that also scrolls down — which is how the symptoms section came to feel broken on mobile.
 *
 * Two properties keep it fixed, and neither is visible in jsdom: the ledger lays its columns out
 * from the card's width (`table-layout: fixed`, no `min-width`), so it can never grow a scrollbar of
 * its own; and both tables become stacked rows below 720px, where the header row no longer means
 * anything. This guard reads the stylesheet itself and fails if either is undone.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(fileURLToPath(new URL("../src/styles.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** Every declaration block in the sheet, as a selector and a body. */
function rules(name: string): { selector: string; body: string }[] {
  const found = CSS.match(/[^{}]*\{[^}]*\}/g) ?? [];
  return found
    .map((rule) => {
      const [selector = "", body = ""] = rule.split("{");
      return { selector, body };
    })
    .filter((rule) => rule.selector.includes(name));
}

/** The bodies of every `@media` block whose condition mentions both numbers, braces included. */
function mediaBlocks(conditions: string[]): string[] {
  const blocks: string[] = [];
  const opener = /@media\s*\(([^)]*)\)\s*(?:and\s*\(([^)]*)\))?\s*\{/g;
  for (const match of CSS.matchAll(opener)) {
    const condition = `${match[1]} ${match[2] ?? ""}`;
    if (!conditions.every((part) => condition.includes(part))) continue;
    const start = (match.index ?? 0) + match[0].length - 1;
    let depth = 0;
    let end = start;
    for (let i = start; i < CSS.length; i += 1) {
      if (CSS[i] === "{") depth += 1;
      else if (CSS[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    blocks.push(CSS.slice(start, end + 1));
  }
  return blocks;
}

describe("the report tables on a narrow screen", () => {
  it("sizes the ledger from the card, never from its content", () => {
    const base = rules(".ledger-table").filter((rule) => rule.selector.trim() === ".ledger-table");
    const layout = base.find((rule) => /table-layout\s*:/.test(rule.body));
    expect(layout?.body).toContain("fixed");

    // A min-width is what turned the card into a horizontal scroller: the table grew past its
    // column and the reader had to drag the list sideways to see the last fields.
    expect(base.some((rule) => /min-width\s*:/.test(rule.body))).toBe(false);
  });

  it("stacks both tables where their columns cannot fit", () => {
    const blocks = mediaBlocks(["max-width", "720px"]);
    expect(blocks.length).toBeGreaterThan(0);
    const stacked = blocks.join("\n");

    for (const table of [".ledger-table", ".commits-table"]) {
      // The header row is what a stacked layout replaces: without it the values carry their labels.
      expect(stacked).toContain(`${table} thead`);
      expect(stacked).toContain(`${table} tr`);
    }
  });
});

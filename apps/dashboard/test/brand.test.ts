/**
 * The signature is drawn, and it is drawn twice: once in the app, once in the tab. Those two cannot
 * be allowed to drift — a mark that is yellow in the rail and a tile in the tab is two brands — so
 * this guard reads the assets and the stylesheet themselves.
 *
 * Node environment, so `import.meta.url` resolves to a `file:` URL.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

const CSS = read("../src/styles.css");
const FAVICON = read("../public/favicon.svg");
const BRAND_FAVICON = read("../../../assets/brand/favicon.svg");
const MARK = read("../src/components/Mark.tsx");

/** One declaration out of one rule, so a token can be asserted without matching a comment. */
function rule(selector: string): string {
  const index = CSS.indexOf(`\n${selector} {`);
  expect(index, `stylesheet is missing a rule for ${selector}`).toBeGreaterThan(-1);
  return CSS.slice(index, CSS.indexOf("}", index));
}

describe("the brand mark", () => {
  it("inks the rail in the theme's own variant of one signature", () => {
    expect(rule(":root")).toContain("--brand-mark: var(--brand-amber)");

    const dark = CSS.slice(CSS.indexOf('[data-theme="dark"] {'));
    expect(dark.slice(0, dark.indexOf("}"))).toContain("--brand-mark: var(--brand-yellow)");
  });

  it("draws the mark rather than tiling it", () => {
    const mark = rule(".brand-mark");
    expect(mark).toContain("color: var(--brand-mark)");
    expect(mark).not.toContain("background");
    expect(mark).not.toContain("border-radius");
  });

  it("gives the favicon the same two inks, so the tab follows the tab bar", () => {
    expect(FAVICON).toContain("#fbc139");
    expect(FAVICON).toContain("#b87800");
    expect(FAVICON).toContain("prefers-color-scheme: dark");
    // The built dashboard serves the copy; a diverged copy is the one bug nobody would notice.
    expect(FAVICON).toBe(BRAND_FAVICON);
  });

  it("keeps one geometry behind the rail, the tab and the PDF", () => {
    const shield = "M11.8 24Q11.8 31.7 18.8 38.3L24 42.4";
    expect(MARK).toContain(shield);
    expect(FAVICON).toContain(shield);
    expect(read("../../../assets/brand/mark.svg")).toContain(shield);
  });
});

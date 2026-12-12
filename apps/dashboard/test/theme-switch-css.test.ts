/**
 * The rail foot and the theme switch are almost entirely CSS, and the rules that can be broken
 * without a visible symptom in jsdom are here: the foot is one row, the mask cuts with pure black on
 * pure white, and `prefers-reduced-motion` leaves the marks in their end state rather than removing
 * them.
 *
 * The mask rule is the subtle one. A mask reads luminance, so a `fill: currentColor` cut circle would
 * be a grey bite that never finishes removing the disc — a crescent that is a smudge in one theme and
 * invisible in the other, which nothing but a screenshot would notice.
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

/** The body of the rule whose selector list contains exactly this selector. */
function rule(selector: string) {
  return rules.find(([list]) =>
    list
      .split(",")
      .map((part) => part.trim())
      .includes(selector),
  )?.[1];
}

describe("rail foot", () => {
  it("is one row", () => {
    const foot = rule(".rail-foot");
    // The second row and the status badge were removed; a reinstated `column` would bring the height
    // back without bringing back anything to fill it.
    expect(foot).toMatch(/display:\s*flex/);
    expect(foot).not.toMatch(/flex-direction:\s*column/);
  });

  it("lets the identity take the width and keeps the controls at their size", () => {
    expect(rule(".rail-foot .rail-signin")).toMatch(/flex:\s*1 1 auto/);
    expect(rule(".rail-foot .theme-switch")).toMatch(/flex:\s*none/);
  });

  it("keeps the version a fact rather than a control", () => {
    const version = rule(".rail-version") ?? "";
    expect(version).toMatch(/text-2xs/);
    expect(version).toMatch(/opacity:\s*0?\.\d+/);
  });
});

describe("theme switch", () => {
  it("is round, because it holds one mark and no word", () => {
    expect(rule(".theme-switch")).toMatch(/border-radius:\s*var\(--radius-pill\)/);
  });

  it("cuts the crescent with pure black on a white plate", () => {
    expect(rule(".theme-switch-cut")).toMatch(/fill:\s*#000\b/);
    expect(rule(".theme-switch-mask-plate")).toMatch(/fill:\s*#fff\b/);
  });

  it("moves the cut into the disc and takes the rays away in the dark theme", () => {
    expect(rule('[data-theme="dark"] .theme-switch-cut')).toMatch(/transform:/);
    expect(rule('[data-theme="dark"] .theme-switch-rays')).toMatch(/opacity:\s*0/);
  });

  it("still shows the state when motion is reduced", () => {
    // There is more than one reduced-motion block in this sheet, so the assertion is that one of them
    // covers the switch — not that the first one it finds does.
    const blocks = Array.from(CSS.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)).map(
      (match) => match[1] ?? "",
    );
    const covering = blocks.find(
      (block) =>
        block.includes(".theme-switch-cut") &&
        block.includes(".theme-switch-disc") &&
        block.includes(".theme-switch-rays"),
    );
    expect(covering).toBeTruthy();
    expect(covering).toMatch(/transition:\s*none/);
  });

  it("leaves nothing behind from the labelled button it replaced", () => {
    expect(rules.some(([selector]) => selector.includes(".theme-toggle"))).toBe(false);
  });
});

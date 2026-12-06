/**
 * The benchmark table appears twice: generated into `bench/RESULTS.md`, and inside the wiki page at
 * `docs/Benchmark.md` between two markers. `pnpm bench` writes both, so the only way they disagree
 * is a hand edit — which is exactly what happened to the README before.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

/** `| agent | 9 | 8 | 0 | 0 | 0 |` becomes `["agent", "9", "8", "0", "0", "0"]`. */
function tableRows(text: string): string[][] {
  return text
    .split("\n")
    .filter((line) => line.trimStart().startsWith("|"))
    .map((line) =>
      line
        .replace(/\*\*/g, "")
        .split("|")
        .map((cell) => cell.trim())
        .filter((cell) => cell !== ""),
    )
    .filter((cells) => cells.length === 6 && cells[0] !== "Suite" && !cells[1]?.startsWith("---"));
}

/** `agent       9      8    0    0    0` becomes the same six cells. */
function blockRows(text: string): string[][] {
  const block = /<!-- bench:start -->([\s\S]*?)<!-- bench:end -->/.exec(text)?.[1] ?? "";
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[a-z]+\s+\d+(\s+\d+){4}$/.test(line))
    .map((line) => line.split(/\s+/));
}

describe("the benchmark table", () => {
  it("is generated into the wiki page", () => {
    const doc = read("../docs/Benchmark.md");
    expect(doc).toContain("<!-- bench:start -->");
    expect(doc).toContain("<!-- bench:end -->");
    expect(blockRows(doc).length).toBeGreaterThan(5);
  });

  it("matches bench/RESULTS.md case for case", () => {
    const results = tableRows(read("RESULTS.md"));
    const block = blockRows(read("../docs/Benchmark.md"));

    expect(results.length).toBeGreaterThan(5);
    expect(block).toEqual(results);
  });
});

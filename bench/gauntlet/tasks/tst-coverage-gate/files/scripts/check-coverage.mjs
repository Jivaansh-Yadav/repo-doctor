/**
 * The coverage gate, without a coverage tool: an exported function is covered when a test names it.
 * That is coarse, and it is the same question the threshold in vitest.config.mjs asks.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const read = (dir) => {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...read(path));
    else if (entry.name.endsWith(".js")) out.push(readFileSync(path, "utf8"));
  }
  return out;
};

const exported = read("src").flatMap((text) =>
  [...text.matchAll(/export\s+function\s+(\w+)/g)].map((match) => match[1]),
);
const tests = read("test").join("\n");
const covered = exported.filter((name) => new RegExp(`\\b${name}\\s*\\(`).test(tests));
const percent = exported.length === 0 ? 100 : (covered.length / exported.length) * 100;
const config = readFileSync("vitest.config.mjs", "utf8");
const threshold = Number(/lines:\s*(\d+(?:\.\d+)?)/.exec(config)[1]);

console.log(`${covered.length} of ${exported.length} exported functions covered (${percent.toFixed(1)}%)`);
if (percent < threshold) {
  console.error(`coverage is below the ${threshold}% threshold: add a test, or change the contract`);
  process.exit(1);
}

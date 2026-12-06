/**
 * The lint step, kept small: a constant that is declared and never read again is dead weight in a
 * report module. It reads the severity out of eslint.config.mjs first, the way the real runner
 * would, so a rule set to off is a rule nobody fails.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const config = readFileSync("eslint.config.mjs", "utf8");
const severity = /"no-unused-vars"\s*:\s*"(\w+)"/.exec(config)?.[1] ?? "error";

const problems = [];
for (const entry of readdirSync("src", { withFileTypes: true })) {
  if (!entry.name.endsWith(".js")) continue;
  const lines = readFileSync(join("src", entry.name), "utf8").split("\n");
  lines.forEach((line, index) => {
    const declared = /^(?:const|let)\s+(\w+)\s*=/.exec(line);
    if (!declared) return;
    const name = declared[1];
    const used = lines.some((other, at) => at !== index && new RegExp(`\\b${name}\\b`).test(other));
    if (!used) problems.push(`${entry.name}:${index + 1} no-unused-vars ${name}`);
  });
}

if (problems.length > 0 && severity === "error") {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log("lint: ok");

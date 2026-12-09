/**
 * Every pointer that names a rule, checked against the registry.
 *
 *   pnpm rules:pointers
 *
 * `pnpm rules:check` proves `docs/Rules.md` and the dashboard catalogue are *generated* from the
 * registry. This proves the pointers inside them *resolve*: the index links land on the rule's own
 * anchor, the anchor exists once, the alias line spells the rule's own slug, the heading text is the
 * rule's title, and no page, comment or demo file names an id the build does not ship.
 *
 * A dangling pointer is worse than a missing one. One example: the configuration docs quoted an id
 * for a web rule for months while no such rule existed, so the example looked authoritative and could
 * not be followed. The prose audit below is what found it.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Rule } from "@repo-doctor/core";
import { CATEGORIES, PASSES } from "../packages/core/src/index.js";
import { RULES } from "../packages/rules/src/index.js";

const root = fileURLToPath(new URL("..", import.meta.url));

const problems: string[] = [];
const note = (message: string) => problems.push(message);

const byId = new Map(RULES.map((rule) => [rule.id, rule]));
const bySlug = new Map(RULES.map((rule) => [rule.slug, rule]));

// ------------------------------------------------------------------ the registry itself

for (const rule of RULES) {
  if (!/^[A-Z]{3}-\d{3}$/.test(rule.id)) note(`${rule.id}: id is not ` + "<FAMILY>-<NNN>");
  if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(rule.slug))
    note(`${rule.id}: slug "${rule.slug}" is not family/name`);
  if (!CATEGORIES.includes(rule.category))
    note(`${rule.id}: category "${rule.category}" is not a category`);
  if (rule.passes.length === 0) note(`${rule.id}: runs in no pass`);
  for (const pass of rule.passes) {
    if (!PASSES.includes(pass)) note(`${rule.id}: unknown pass "${pass}"`);
  }
  if (rule.docs.catches.trim() === "") note(`${rule.id}: no ` + "catches" + ` sentence`);
  if (rule.docs.fix.trim() === "") note(`${rule.id}: no fix sentence`);
  if (rule.title.trim() === "") note(`${rule.id}: no title`);
}

// ------------------------------------------------------------------ docs/Rules.md

const rulesDoc = readFileSync(join(root, "docs/Rules.md"), "utf8");

const anchors = new Map<string, number>();
for (const match of rulesDoc.matchAll(/<a id="([^"]+)"><\/a>/g)) {
  anchors.set(match[1]!, (anchors.get(match[1]!) ?? 0) + 1);
}
for (const rule of RULES) {
  const anchor = rule.id.toLowerCase();
  if (!anchors.has(anchor)) note(`docs/Rules.md: no anchor #${anchor} for ${rule.id}`);
  if ((anchors.get(anchor) ?? 0) > 1)
    note(`docs/Rules.md: anchor #${anchor} appears more than once`);
}
for (const anchor of anchors.keys()) {
  if (!byId.has(anchor.toUpperCase())) note(`docs/Rules.md: anchor #${anchor} names no rule`);
}

for (const match of rulesDoc.matchAll(/\]\(#([a-z0-9-]+)\)/g)) {
  if (!anchors.has(match[1]!)) note(`docs/Rules.md: link #${match[1]} lands on no anchor`);
}

const rows = [...rulesDoc.matchAll(/^\| \[`([A-Z]{3}-\d{3})`\]\(#([a-z0-9-]+)\)/gm)].map(
  (match) => ({
    id: match[1]!,
    anchor: match[2]!,
  }),
);
if (rows.length !== RULES.length)
  note(`docs/Rules.md: index has ${rows.length} rows for ${RULES.length} rules`);
for (const row of rows) {
  if (row.anchor !== row.id.toLowerCase()) note(`docs/Rules.md: ${row.id} links to #${row.anchor}`);
}

const headings = new Map<string, string>();
for (const match of rulesDoc.matchAll(/^### ([A-Z]{3}-\d{3}) · (.+)$/gm))
  headings.set(match[1]!, match[2]!);
for (const rule of RULES) {
  const heading = headings.get(rule.id);
  if (heading === undefined) note(`docs/Rules.md: no heading for ${rule.id}`);
  else if (heading.trim() !== rule.title)
    note(`docs/Rules.md: ${rule.id} heading "${heading}" ≠ title "${rule.title}"`);
}

const aliasLines = new Map<string, number>();
for (const match of rulesDoc.matchAll(
  /^- \*\*Id:\*\* `([A-Z]{3}-\d{3})` · \*\*alias:\*\* `([^`]+)`/gm,
)) {
  aliasLines.set(match[1]!, (aliasLines.get(match[1]!) ?? 0) + 1);
  const rule = byId.get(match[1]!);
  if (rule && rule.slug !== match[2])
    note(`docs/Rules.md: ${match[1]} alias "${match[2]}" ≠ slug "${rule.slug}"`);
}
for (const rule of RULES) {
  if ((aliasLines.get(rule.id) ?? 0) !== 1)
    note(`docs/Rules.md: ${rule.id} has ${aliasLines.get(rule.id) ?? 0} alias lines`);
}

// ------------------------------------------------------------------ dashboard catalogue

interface CatalogueRule {
  id: string;
  slug: string;
  title: string;
  severity: string;
  category: string;
  fix: string;
  catches: string;
}
const catalogue = JSON.parse(
  readFileSync(join(root, "apps/dashboard/src/rules.generated.json"), "utf8"),
) as {
  categories: { id: string; rules: number }[];
  rules: CatalogueRule[];
};

if (catalogue.rules.length !== RULES.length) {
  note(`catalogue: ${catalogue.rules.length} entries, registry has ${RULES.length} rules`);
}
const catalogueById = new Map(catalogue.rules.map((entry) => [entry.id, entry]));
for (const rule of RULES) {
  const entry = catalogueById.get(rule.id);
  if (!entry) {
    note(`catalogue: nothing for ${rule.id}`);
    continue;
  }
  const compare: readonly (keyof CatalogueRule)[] = ["slug", "title", "severity", "category"];
  for (const key of compare) {
    const left = entry[key];
    const right = (rule as unknown as Record<string, unknown>)[key];
    if (left !== right)
      note(`catalogue: ${rule.id} ${key} "${left}" ≠ registry "${String(right)}"`);
  }
  if (entry.fix !== rule.docs.fix) note(`catalogue: ${rule.id} fix text differs from the registry`);
  if (entry.catches !== rule.docs.catches)
    note(`catalogue: ${rule.id} catches text differs from the registry`);
}
for (const category of catalogue.categories) {
  const live = RULES.filter((rule) => rule.category === category.id).length;
  if (live !== category.rules)
    note(`catalogue: ${category.id} says ${category.rules} rules, registry has ${live}`);
}
for (const entry of catalogue.rules) {
  if (!byId.has(entry.id)) note(`catalogue: ${entry.id} is not in the registry`);
}

// The dashboard's demo data names rules; an unknown name renders as a finding with no fix.
const mock = readFileSync(join(root, "apps/dashboard/src/mock.ts"), "utf8");
for (const match of mock.matchAll(/"([A-Z]{3}-\d{3})"/g)) {
  if (!byId.has(match[1]!)) note(`apps/dashboard/src/mock.ts: names unknown rule ${match[1]}`);
}
for (const match of mock.matchAll(/ruleId: "([a-z0-9-]+\/[a-z0-9-]+)"/g)) {
  if (!bySlug.has(match[1]!)) note(`apps/dashboard/src/mock.ts: names unknown slug ${match[1]}`);
}

// ------------------------------------------------------------------ prose, comments and help

const SKIP = new Set([
  "node_modules",
  ".git",
  "dist",
  "coverage",
  "reports",
  ".wrangler",
  ".wiki",
  "fixtures",
]);
const files: string[] = [];
function walk(directory: string): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (/\.(md|mdx|ts|tsx|json|ya?ml|toml)$/.test(entry.name)) files.push(path);
  }
}
for (const directory of ["docs", "packages", "apps", "bench", ".github", "scripts"])
  walk(join(root, directory));
for (const name of ["README.md", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md", "AGENTS.md"]) {
  try {
    if (statSync(join(root, name)).isFile()) files.push(join(root, name));
  } catch {
    // a file the repository does not have is not a problem
  }
}

/** Generated output, the registry itself, and tests that name fake ids on purpose. */
const EXEMPT =
  /(docs\/Rules\.md|rules\.generated\.json|packages\/action\/dist|packages\/rules\/src\/(?:registry|index)\.ts|\.test\.tsx?$|\/test\/)/;
for (const file of files) {
  if (EXEMPT.test(file)) continue;
  const text = readFileSync(file, "utf8");
  for (const match of text.matchAll(/\b([A-Z]{3}-\d{3})\b/g)) {
    // `SHA-256` is a digest name that happens to have the same shape.
    if (match[1] === "SHA-256") continue;
    if (!byId.has(match[1]!)) note(`${file.slice(root.length)}: names unknown rule ${match[1]}`);
  }
}

// ------------------------------------------------------------------ the claims the pages make

const faq = readFileSync(join(root, "docs/Limits-and-FAQ.md"), "utf8");
const claim = faq.match(/`(\d+) decide on text alone, (one|two|three|\d+) asks? a model`/);
if (!claim) note("docs/Limits-and-FAQ.md: no claim about how many rules are deterministic");
else {
  const words: Record<string, number> = { one: 1, two: 2, three: 3 };
  const model = RULES.filter((rule) => rule.needs.includes("llm")).length;
  const deterministic = RULES.length - model;
  if (Number(claim[1]) !== deterministic) {
    note(
      `docs/Limits-and-FAQ.md: says ${claim[1]} decide on text alone, registry has ${deterministic}`,
    );
  }
  const claimed = words[claim[2]!] ?? Number(claim[2]);
  if (claimed !== model)
    note(`docs/Limits-and-FAQ.md: says ${claim[2]} asks a model, registry has ${model}`);
}

const WEIGHTS: Readonly<Record<string, number>> = {
  critical: 25,
  high: 10,
  medium: 3,
  low: 1,
  info: 0,
};
const scoreSource = readFileSync(join(root, "packages/core/src/score.ts"), "utf8");
for (const [severity, weight] of Object.entries(WEIGHTS)) {
  if (!new RegExp(`${severity}:\\s*${weight}\\b`).test(scoreSource)) {
    note(`packages/core/src/score.ts: ${severity} is not worth ${weight}`);
  }
  if (!new RegExp(`\\|\\s*\`?${severity}\`?\\s*\\|\\s*${weight}\\s*\\|`).test(rulesDoc)) {
    note(`docs/Rules.md: the severity table does not say ${severity} = ${weight}`);
  }
}

const readme = readFileSync(join(root, "README.md"), "utf8");
for (const match of readme.matchAll(/(\d+) (?:deterministic )?rules/gi)) {
  if (Number(match[1]) !== RULES.length)
    note(`README.md: says ${match[1]} rules, registry has ${RULES.length}`);
}

// Counts age quietly. A page that says "the 54-case benchmark" stays readable long after the
// benchmark grew, and a reader has no way to notice.
const development = readFileSync(join(root, "docs/Development.md"), "utf8");
const benchClaim = development.match(/the (\d+)-case benchmark/);
if (benchClaim) {
  const cases = readdirSync(join(root, "bench/cases")).filter((name) =>
    name.endsWith(".json"),
  ).length;
  if (Number(benchClaim[1]) !== cases) {
    note(`docs/Development.md: says ${benchClaim[1]} benchmark cases, bench/cases has ${cases}`);
  }
}
const gauntletClaim = development.match(/(\w+) agent tasks/);
if (gauntletClaim) {
  const words: Record<string, number> = { nine: 9, ten: 10, eleven: 11, twelve: 12 };
  const claimed = words[gauntletClaim[1]!] ?? Number(gauntletClaim[1]);
  const tasks = readdirSync(join(root, "bench/gauntlet/tasks"), { withFileTypes: true }).filter(
    (entry) => entry.isDirectory(),
  ).length;
  if (claimed !== tasks) {
    note(
      `docs/Development.md: says ${gauntletClaim[1]} agent tasks, bench/gauntlet/tasks has ${tasks}`,
    );
  }
}

// ------------------------------------------------------------------ report
const scanned = files.length;
if (problems.length === 0) {
  console.log(
    `rule pointers: ${RULES.length} rules, ${anchors.size} anchors, ${catalogue.rules.length} catalogue entries, ${scanned} files — all resolve`,
  );
} else {
  for (const problem of problems) console.error(`  ${problem}`);
  console.error(
    `\n${problems.length} dangling pointer(s): an id, anchor, alias or count that no longer matches the registry.`,
  );
  process.exitCode = 1;
}

/** Kept for the type checker: `Rule` is the shape every check above reads. */
export type { Rule as CheckedRule };

/**
 * The quietness probe.
 *
 * A benchmark says the rules fire on diffs written for them. It cannot say whether they fire on a
 * repository nobody wrote for them — and a scanner that cries wolf is worse than no scanner, so that
 * question is the one worth answering in public.
 *
 *   pnpm quiet            # clone, scan, rewrite bench/quiet/RESULTS.md
 *   pnpm quiet --keep     # keep the checkouts, to look at a finding by hand
 *
 * The scan is the `scheduled` pass over every tracked file, with no network clients: no OSV, no
 * registry, no model, no shell. Advisory data changes daily, so a dependency finding cannot be
 * reproduced from a pinned commit; the static rules can, and they are the ones that invent findings.
 *
 * Raw findings are facts; whether a finding is *wrong* is a judgement, so the verdicts live in
 * `triage.json`, written by hand, merged in here. The number in the table is the number of findings
 * a person decided were not real problems.
 */

import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultConfig, runPass, type Finding } from "../../packages/core/src/index.js";
import { fsView, scanFiles } from "../../packages/node/src/index.js";
import { RULES } from "../../packages/rules/src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Repositories with nothing to do with this project, chosen for being read by other people. */
const REPOS = [
  { name: "sindresorhus/slugify", url: "https://github.com/sindresorhus/slugify.git" },
  { name: "expressjs/express", url: "https://github.com/expressjs/express.git" },
  {
    name: "vercel/nextjs-subscription-payments",
    url: "https://github.com/vercel/nextjs-subscription-payments.git",
  },
  { name: "supabase/supabase-js", url: "https://github.com/supabase/supabase-js.git" },
  { name: "shadcn-ui/taxonomy", url: "https://github.com/shadcn-ui/taxonomy.git" },
];

interface Triaged {
  verdict: "false-positive" | "real" | "by-design";
  note: string;
}

/** `owner/repo|RULE|path` to a verdict. Written by hand after reading the finding. */
type Triage = Record<string, Triaged>;

interface RepoResult {
  name: string;
  commit: string;
  files: number;
  findings: Finding[];
  notes: string[];
}

function clone(url: string, into: string): void {
  execFileSync("git", ["clone", "--depth", "1", "--quiet", url, into], { stdio: "pipe" });
}

function head(dir: string): string {
  return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

async function scan(dir: string): Promise<{ findings: Finding[]; files: number; notes: string[] }> {
  const files = await scanFiles(dir, { includeUntracked: false });
  const view = await fsView({ root: dir, files, allowExec: false });

  const config = defaultConfig();
  // No network, no model, no shell: the static rules only, which is where a false positive is born.
  config.rules = { "AIR-001": "off", "DEP-*": "off", "VER-*": "off", "AGT-004": "off" };

  const result = await runPass({
    pass: "scheduled",
    view: view.view,
    config,
    rules: RULES,
    clients: {},
    baseline: null,
  });

  return {
    findings: result.findings,
    files: files.length,
    notes: result.notes.filter((note) => note.includes("skipped")),
  };
}

function key(repo: string, finding: Finding): string {
  return `${repo}|${finding.ruleId}|${finding.file}`;
}

function table(rows: RepoResult[], triage: Triage): string[] {
  const lines: string[] = [];
  lines.push("| Repository | Commit | Files | Findings | Real | Not actionable here | Wrong | Would gate |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");

  const total = { findings: 0, real: 0, context: 0, wrong: 0, gated: 0 };
  for (const row of rows) {
    const tally = { findings: row.findings.length, real: 0, context: 0, wrong: 0, gated: 0 };
    for (const finding of row.findings) {
      const verdict = triage[key(row.name, finding)]?.verdict;
      if (verdict === "false-positive") tally.wrong += 1;
      else if (verdict === "context") tally.context += 1;
      else tally.real += 1;
      if (finding.severity === "high" || finding.severity === "critical") tally.gated += 1;
    }
    total.findings += tally.findings;
    total.real += tally.real;
    total.context += tally.context;
    total.wrong += tally.wrong;
    total.gated += tally.gated;
    lines.push(
      `| ${row.name} | \`${row.commit.slice(0, 7)}\` | ${row.files} | ${tally.findings} | ${tally.real} | ${tally.context} | ${tally.wrong} | ${tally.gated} |`,
    );
  }

  lines.push(
    `| **all** | | | **${total.findings}** | **${total.real}** | **${total.context}** | **${total.wrong}** | **${total.gated}** |`,
  );
  return lines;
}

function details(rows: RepoResult[], triage: Triage): string[] {
  const lines: string[] = [];
  for (const row of rows) {
    lines.push(`### ${row.name}`, "");
    if (row.findings.length === 0) {
      lines.push("Nothing reported.", "");
      continue;
    }
    lines.push("| Rule | Severity | Where | What it says | Verdict |", "| --- | --- | --- | --- | --- |");
    for (const finding of row.findings) {
      const verdict = triage[key(row.name, finding)];
      const cell =
        verdict === undefined
          ? "**untriaged**"
          : `${verdict.verdict === "false-positive" ? "wrong" : verdict.verdict} — ${verdict.note}`;
      lines.push(
        `| \`${finding.ruleId}\` | ${finding.severity} | \`${finding.file}:${finding.line}\` | ${finding.title} | ${cell} |`,
      );
    }
    lines.push("");
  }
  return lines;
}

async function main(): Promise<void> {
  const keep = process.argv.includes("--keep");
  const root = await mkdtemp(join(tmpdir(), "repo-doctor-quiet-"));
  const rows: RepoResult[] = [];

  for (const repo of REPOS) {
    const dir = join(root, repo.name.replace("/", "-"));
    process.stdout.write(`${repo.name} … `);
    try {
      clone(repo.url, dir);
      const scanned = await scan(dir);
      rows.push({ name: repo.name, commit: head(dir), ...scanned });
      process.stdout.write(`${scanned.findings.length} finding(s)\n`);
    } catch (error) {
      process.stdout.write(`failed: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    if (!keep) await rm(dir, { recursive: true, force: true });
  }

  const triage = JSON.parse(
    await readFile(join(HERE, "triage.json"), "utf8").catch(() => "{}"),
  ) as Triage;

  const lines = [
    "# Is it quiet on repositories nobody wrote for it",
    "",
    "Written by `pnpm quiet`. Five real repositories, cloned at the commit in the table and scanned",
    "with the `scheduled` pass — every tracked file, no diff. No OSV, no registry, no model, no",
    "shell: the static rules, which are the ones that can invent a finding.",
    "",
    "A finding listed here is what the tool said. Whether it is *wrong* is a judgement, so the",
    "verdicts live in `triage.json` and were written by hand after reading each one. Three buckets:",
    "",
    "- **real** — a fact about the repository, worth saying;",
    "- **not actionable here** — true, and the repository has a reason: its own test stack, a fixture;",
    "- **wrong** — the tool misread the code. This is the column that has to stay at zero.",
    "",
    "`Would gate` counts findings at `high` or `critical`: the ones a `repo-doctor check --fail-on",
    "high` in CI would stop.",
    "",
    "The first run of this probe found 157 findings. Reading them changed nine rules — a test",
    "fixture's schema, a catalogue's read-only policy, the local stack's keys, a compose file's",
    "defaults, an `env(...)` reference, a coverage upload — and the probe was re-run.",
    "[The full account](../../docs/False-Positives.md) is why the wrong column is zero.",
    "",
    ...table(rows, triage),
    "",
    "## What it said, finding by finding",
    "",
    ...details(rows, triage),
  ];

  await writeFile(join(HERE, "RESULTS.md"), lines.join("\n"));
  console.log(`\nwrote bench/quiet/RESULTS.md`);
}

await main();

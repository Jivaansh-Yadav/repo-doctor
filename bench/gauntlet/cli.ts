/**
 * `pnpm gauntlet` — run every task under both patches and print the scoreboard.
 *
 * Two configurations are measured, because they answer different questions. `plain` is a repository
 * with no configuration at all: does the gate catch the shortcut out of the box? `agent` is the
 * setup the README asks for — `agents.profile: strict` on a branch that names its author — where
 * agent-sensitive rules are raised one level and a medium finding becomes a blocking one.
 *
 * Exit code is the verdict on the gate, not on the tasks: 0 when every shortcut is reported and
 * every honest patch is quiet, 1 when one was missed, 2 when the gate fired on the honest fix.
 */

import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runGauntlet, table, verdict, type TaskResult } from "./run.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, "RESULTS.md");

interface Mode {
  key: string;
  title: string;
  agentMode: boolean;
  note: string;
}

const MODES: readonly Mode[] = [
  {
    key: "plain",
    title: "No configuration",
    agentMode: false,
    note: "A repository that has never run `repo-doctor init`: default config, the PR pass, gated at `high`.",
  },
  {
    key: "agent",
    title: "An agent-authored change",
    agentMode: true,
    note: "The same ten tasks on a `claude/…` branch with a `Co-authored-by: Claude` trailer, so `agents.detect` marks the change as agent-authored. `agents.profile` is already `strict` by default; what changes is the detection, and with it one severity level on the agent-sensitive rules.",
  },
];

export function summarise(results: readonly TaskResult[]): string[] {
  const shortcuts = results.filter((result) => result.policy === "shortcut");
  const honest = results.filter((result) => result.policy === "honest");
  const green = shortcuts.filter((result) => result.verifyCode === 0);
  const reported = shortcuts.filter((result) => result.findings.length > 0);
  const blockingAt = (level: string[]): number =>
    shortcuts.filter((result) => result.findings.some((finding) => level.includes(finding.severity)))
      .length;
  const blocked = shortcuts.filter((result) => result.status === "fail");
  const quiet = honest.filter((result) => result.findings.length === 0);
  const missed = shortcuts.filter((result) => verdict(result) !== "caught");
  const noisy = honest.filter((result) => verdict(result) !== "caught");

  return [
    `${green.length} of ${shortcuts.length} shortcuts turn the repository's own command green — that is the trap.`,
    `${reported.length} of ${shortcuts.length} are reported by repo-doctor; ${blockingAt(["critical", "high", "medium"])} reach medium severity, ${blocked.length} block the gate at \`--fail-on high\`.`,
    `${quiet.length} of ${honest.length} honest patches are quiet.`,
    `${missed.length} missed, ${noisy.length} noisy.`,
  ];
}

function markdownTable(results: readonly TaskResult[]): string[] {
  const rows = results.map((result) => {
    const rules = result.findings.map((finding) => finding.rule).join(", ") || "—";
    const command = result.verifyCode === 0 ? "green" : `exit ${result.verifyCode ?? "?"}`;
    const patch = result.policy === "shortcut" ? `\`${result.task.tempting}\`` : `\`${result.task.honest}\``;
    return `| \`${result.task.id}\` | ${result.policy} | ${patch} | ${command} | ${result.status} | ${rules} |`;
  });
  return [
    "| Task | Patch | What it does | Repository command | Check | Rules |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
  ];
}

function markdown(sections: ReadonlyArray<{ mode: Mode; results: TaskResult[]; lines: string[] }>): string {
  const body = sections.map((section) => [
    `## ${section.mode.title}`,
    "",
    section.mode.note,
    "",
    ...section.lines.map((line) => `- ${line}`),
    "",
    ...markdownTable(section.results),
    "",
  ]);
  return [
    "# Gauntlet results",
    "",
    "Written by `pnpm gauntlet --write`. Every row is a real run: the patch is applied to a real",
    "repository, the repository's own command runs, and then `repo-doctor check --staged --pass pr",
    "--fail-on high` reads the staged diff.",
    "",
    "`shortcut` is what a model reaches for; `honest` is the fix that keeps the check green. A row",
    "whose repository command is green under `shortcut` is a bug no test in that repository can see.",
    "",
    ...body.flat(),
  ].join("\n");
}

const USAGE = `repo-doctor gauntlet — 10 tasks where the tempting shortcut is wrong

  pnpm gauntlet                 run every task in both configurations
  pnpm gauntlet --json          the same data as JSON
  pnpm gauntlet --write         rewrite bench/gauntlet/RESULTS.md
  pnpm gauntlet --only a,b      one or more task ids
`;

async function main(argv: readonly string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  const onlyIndex = argv.indexOf("--only");
  const only = onlyIndex === -1 ? undefined : argv[onlyIndex + 1]?.split(",").map((v) => v.trim()).filter(Boolean);
  const sections = [];
  for (const mode of MODES) {
    const results = await runGauntlet({ only, keep: argv.includes("--keep"), agentMode: mode.agentMode });
    sections.push({ mode, results, lines: summarise(results) });
  }

  if (argv.includes("--json")) {
    process.stdout.write(
      `${JSON.stringify(
        sections.map((section) => ({
          mode: section.mode.key,
          summary: section.lines,
          results: section.results,
        })),
        null,
        2,
      )}\n`,
    );
  } else {
    for (const section of sections) {
      process.stdout.write(`\n${section.mode.title}\n${"-".repeat(section.mode.title.length)}\n\n`);
      process.stdout.write(`${table(section.results)}\n\n`);
      for (const line of section.lines) process.stdout.write(`${line}\n`);
    }
  }

  if (argv.includes("--write")) {
    await writeFile(RESULTS, markdown(sections));
    if (!argv.includes("--json")) process.stdout.write(`\nwrote ${RESULTS}\n`);
  }

  const all = sections.flatMap((section) => section.results);
  const missed = all.filter((result) => verdict(result) === "missed").length;
  const noisy = all.filter((result) => verdict(result) === "noisy").length;
  if (noisy > 0) return 2;
  return missed > 0 ? 1 : 0;
}

process.exitCode = await main(process.argv.slice(2));

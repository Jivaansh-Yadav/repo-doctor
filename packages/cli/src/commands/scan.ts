/**
 * `repo-doctor scan` — the whole repository, the way the scheduled pass sees it.
 *
 * Nothing here is "changed": every tracked file is the subject, so `added-lines` rules read whole
 * files and `repo` rules get the tree they need. This is the networked command: OSV is queried,
 * because a scan is where a vulnerable dependency is worth the round trip.
 */

import { repoRoot } from "@repo-doctor/node";
import { enumFlag, hasFlag, parseArgs, type CommandSpec } from "../args.js";
import { scanFiles } from "@repo-doctor/node";
import { FORMATS, renderReport } from "../formats.js";
import { EXIT, type RunContext } from "../io.js";
import { executePass } from "../pass.js";
import { remoteScan } from "./remote.js";

const GATES = ["critical", "high", "medium", "never"] as const;

export const scanSpec: CommandSpec = {
  name: "scan",
  summary: "Scan every tracked file in the repository.",
  usage:
    "repo-doctor scan [owner/repo] [--remote] [--history] [--format text|json|agent|sarif|md] [--fail-on critical|high|medium|never]",
  values: ["format", "fail-on"],
  flags: ["remote", "history", "help"],
  positionals: 1,
  positionalName: "owner/repo",
};

export async function scanCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, scanSpec);
  if (hasFlag(parsed, "help")) {
    ctx.io.out(`${scanSpec.usage}\n\n${scanSpec.summary}`);
    return EXIT.ok;
  }

  const format = enumFlag(parsed, "format", FORMATS, "text");
  if (hasFlag(parsed, "remote")) {
    return remoteScan(ctx.io, ctx.cwd, parsed.positionals[0], format);
  }
  if (parsed.positionals.length > 0) {
    ctx.io.err(
      `repo-doctor: \`${parsed.positionals[0]}\` is a repository, not a path. Add --remote to scan it on the server, or run scan inside the checkout.`,
    );
    return EXIT.usage;
  }
  const gateGiven = parsed.flags.get("fail-on") !== undefined;
  const gate = enumFlag(parsed, "fail-on", GATES, "never");
  const root = await repoRoot(ctx.cwd);

  const files = await scanFiles(root);
  const { report } = await executePass(ctx, {
    root,
    files,
    pass: "manual",
    ...(gateGiven ? { gate } : {}),
    online: true,
    allowExec: true,
  });

  ctx.io.out(renderReport(report, format, ctx.io.colour));
  if (hasFlag(parsed, "history")) {
    ctx.io.err(
      "repo-doctor: --history is reserved for the scheduled pass (M20); history rules are not installed yet, so past commits were not scanned.",
    );
  }
  return report.result.conclusion === "failure" ? EXIT.findings : EXIT.ok;
}

/**
 * `repo-doctor mcp` — the same review, as a tool an agent calls.
 *
 * The CLI is already the interface a coding agent needs; what it lacks is a way to ask. A model in
 * Cursor, Claude Code or Codex cannot run `repo-doctor check --staged` unless a human wired a shell
 * hook for it, and a shell hook has no return value. Over MCP the review becomes a call with an
 * answer, which is the difference between "there is a script somewhere" and "the agent checks its
 * own work before it pushes".
 */

import { hasFlag, parseArgs, type CommandSpec } from "../args.js";
import { EXIT, type RunContext } from "../io.js";
import { serve } from "../mcp/server.js";
import { VERSION } from "../version.js";

export const mcpSpec: CommandSpec = {
  name: "mcp",
  summary: "Serve the review over the Model Context Protocol on stdio, for a coding agent.",
  usage: "repo-doctor mcp",
  flags: ["help"],
};

export async function mcpCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, mcpSpec);
  if (hasFlag(parsed, "help")) {
    // A human asked; no client is reading the stream.
    ctx.io.out(
      [
        mcpSpec.usage,
        "",
        mcpSpec.summary,
        "",
        "Register it with the client, for example:",
        '  { "mcpServers": { "repo-doctor": { "command": "npx", "args": ["-y", "repo-doctor", "mcp"] } } }',
        "",
        "Tools: check_change, scan_repo, explain_rule, list_rules.",
      ].join("\n"),
    );
    return EXIT.ok;
  }

  // stdout belongs to the protocol from here on: every diagnostic goes to stderr.
  await serve({
    cwd: ctx.cwd,
    version: VERSION,
    io: ctx.io,
    input: process.stdin,
    output: process.stdout,
  });
  return EXIT.ok;
}

/**
 * The four tools an agent gets.
 *
 * The tool descriptions are the API: a model reads them once and decides when to call. So each one
 * says what question it answers and when to ask it, and `check_change` says what a `fail` status
 * means — a pre-push gate that an agent treats as advisory is not a gate.
 *
 * Every handler returns the same compact JSON the CLI prints under `--format agent`, so an agent
 * that learned one interface already knows the other.
 */

import { repoRoot, scanFiles } from "@repo-doctor/node";
import { RULES, getRule } from "@repo-doctor/rules";
import type { FailOn, Severity } from "@repo-doctor/core";
import { resolveChanges, type Scope } from "../files.js";
import { toAgentReport } from "../formats.js";
import type { RunContext } from "../io.js";
import { executePass } from "../pass.js";
import { textResult, type ToolDefinition, type ToolResult } from "./protocol.js";

const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low", "info"];

export interface ToolContext extends RunContext {
  version: string;
}

const CHECK_INPUT = {
  type: "object",
  properties: {
    scope: {
      type: "string",
      enum: ["staged", "worktree", "diff", "paths"],
      description:
        "What to review. `staged` is the index, `worktree` is everything not committed, `diff` is everything since `base`, `paths` is a named list.",
      default: "staged",
    },
    base: {
      type: "string",
      description: "Only with `scope: diff` — the ref to compare against, for example `origin/main`.",
    },
    paths: {
      type: "array",
      items: { type: "string" },
      description: "Only with `scope: paths` — repository-relative file names.",
    },
    failOn: {
      type: "string",
      enum: ["critical", "high", "medium", "never"],
      description:
        "Severity that turns the verdict into `fail`. `high` is the setting this tool recommends for agent work (the `strict` preset); `critical` is the CLI default.",
      default: "high",
    },
  },
} as const;

function scopeFrom(input: Record<string, unknown>): Scope {
  const kind = typeof input.scope === "string" ? input.scope : "staged";
  if (kind === "diff") {
    if (typeof input.base !== "string" || input.base === "") {
      throw new Error("scope `diff` needs `base`, for example `origin/main`.");
    }
    return { kind: "diff", base: input.base };
  }
  if (kind === "paths") {
    const paths = Array.isArray(input.paths) ? input.paths.filter((path): path is string => typeof path === "string") : [];
    if (paths.length === 0) throw new Error("scope `paths` needs at least one entry in `paths`.");
    return { kind: "paths", paths };
  }
  if (kind === "worktree") return { kind: "worktree" };
  if (kind !== "staged") throw new Error(`unknown scope \`${kind}\`.`);
  return { kind: "staged" };
}

function gateFrom(input: Record<string, unknown>): FailOn {
  const value = input.failOn;
  if (value === "critical" || value === "high" || value === "medium" || value === "never") return value;
  return "high";
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: "check_change",
    title: "Review a change before it is pushed",
    description:
      "Review the lines a change adds: leaked secrets, unsafe Supabase/SQL, test-integrity shortcuts, CI hazards, risky code. Call it before committing or pushing, and after fixing findings. A `status` of `fail` means the change should not be pushed until the findings are resolved; each finding carries the file, the line, why it matters and the fix.",
    inputSchema: CHECK_INPUT,
  },
  {
    name: "scan_repo",
    title: "Scan the whole repository",
    description:
      "Run every rule a scheduled scan runs over the tracked files, not just a diff. Slower and noisier than `check_change`: use it to audit a repository you have not reviewed before, not as a pre-commit gate.",
    inputSchema: {
      type: "object",
      properties: {
        includeUntracked: {
          type: "boolean",
          description: "Also scan files git does not track yet.",
          default: true,
        },
      },
    },
  },
  {
    name: "explain_rule",
    title: "Explain a rule",
    description:
      "Why a rule exists and what it wants instead: what it catches, the fix, which passes run it, and how to suppress it deliberately. Call it when a finding's `rule` id is not obvious from its message.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "A rule id (`SBA-001`) or its slug (`supabase/rls-missing`).",
        },
      },
      required: ["id"],
    },
  },
  {
    name: "list_rules",
    title: "List the rules this build ships",
    description:
      "The rule catalogue, optionally filtered. Useful to answer what a review will and will not look at before spending a run on it.",
    inputSchema: {
      type: "object",
      properties: {
        family: {
          type: "string",
          description: "Rule family prefix: SEC, SBA, DEP, AIR, AGT, TST, VER, CIC, DOC.",
        },
        severity: { type: "string", enum: [...SEVERITIES] },
        pass: {
          type: "string",
          enum: ["commit", "pr", "scheduled", "manual", "local"],
          description: "Only the rules that run in this pass.",
        },
      },
    },
  },
];

export async function callTool(
  ctx: ToolContext,
  name: string,
  rawInput: unknown,
): Promise<ToolResult> {
  const input = (typeof rawInput === "object" && rawInput !== null ? rawInput : {}) as Record<string, unknown>;

  if (name === "check_change") {
    try {
      const root = await repoRoot(ctx.cwd);
      const scope = scopeFrom(input);
      const changes = await resolveChanges(ctx, root, scope);
      if (changes.files.length === 0) {
        return textResult(
          JSON.stringify(
            {
              status: "pass",
              scope: changes.label,
              summary: `nothing to review in the ${changes.label}`,
              findings: [],
            },
            null,
            2,
          ),
        );
      }
      const { report } = await executePass(ctx, {
        root,
        files: changes.files,
        pass: "pr",
        gate: gateFrom(input),
        online: false,
      });
      const agent = toAgentReport(report);
      return textResult(JSON.stringify({ ...agent, scope: changes.label }, null, 2));
    } catch (error) {
      return textResult(`repo-doctor could not review this change: ${message(error)}`, true);
    }
  }

  if (name === "scan_repo") {
    try {
      const root = await repoRoot(ctx.cwd);
      const files = await scanFiles(root, { includeUntracked: input.includeUntracked !== false });
      const { report } = await executePass(ctx, { root, files, pass: "scheduled", gate: "never", online: false });
      return textResult(JSON.stringify({ ...toAgentReport(report), files: files.length }, null, 2));
    } catch (error) {
      return textResult(`repo-doctor could not scan this repository: ${message(error)}`, true);
    }
  }

  if (name === "explain_rule") {
    const id = typeof input.id === "string" ? input.id : "";
    const rule = getRule(id);
    if (rule === undefined) {
      return textResult(`no rule with id or slug \`${id}\`. Call \`list_rules\` for the catalogue.`, true);
    }
    return textResult(
      JSON.stringify(
        {
          id: rule.id,
          slug: rule.slug,
          title: rule.title,
          category: rule.category,
          severity: rule.severity,
          confidence: rule.confidence,
          tier: rule.tier,
          passes: rule.passes,
          agentSensitive: rule.agentSensitive === true,
          catches: rule.docs.catches,
          fix: rule.docs.fix,
          suppress: `// repo-doctor-ignore ${rule.id} — <the reason it is safe here>`,
          docs: `https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/docs/Rules.md#${rule.id.toLowerCase()}`,
        },
        null,
        2,
      ),
    );
  }

  if (name === "list_rules") {
    const family = typeof input.family === "string" ? input.family.toUpperCase() : undefined;
    const severity = SEVERITIES.find((value) => value === input.severity);
    const pass = typeof input.pass === "string" ? input.pass : undefined;
    const rules = RULES.filter((rule) => family === undefined || rule.id.startsWith(`${family}-`))
      .filter((rule) => severity === undefined || rule.severity === severity)
      .filter((rule) => pass === undefined || (rule.passes as readonly string[]).includes(pass))
      .map((rule) => ({ id: rule.id, severity: rule.severity, title: rule.title }));
    return textResult(JSON.stringify({ count: rules.length, rules }, null, 2));
  }

  return textResult(`unknown tool \`${name}\`.`, true);
}

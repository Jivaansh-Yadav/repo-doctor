# MCP server

`repo-doctor mcp` serves the review over the [Model Context Protocol](https://modelcontextprotocol.io)
on stdio. It is the same engine, the same config and the same rules as `repo-doctor check`; what it
adds is a way for a model to *ask*. A shell hook can fail a build, but it cannot hand a reason back
to the agent that wrote the code.

Nothing leaves the machine: stdio only, no network, no token, no account.

## Register it

Any client that speaks MCP over stdio can run it. The command is the CLI, with `mcp` as the
argument.

```json
{
  "mcpServers": {
    "repo-doctor": {
      "command": "npx",
      "args": ["-y", "@repo-doctor/cli", "mcp"]
    }
  }
}
```

- **Claude Code** — `claude mcp add repo-doctor -- npx -y @repo-doctor/cli mcp`
- **Cursor** — put the block above in `.cursor/mcp.json`
- **Codex / other** — the block above in the client's MCP configuration file

The package is not on npm yet, so today the binary comes from a checkout: `node packages/cli/bin/repo-doctor.mjs mcp` after `pnpm build`. The unscoped `repo-doctor` on npm is somebody else's package, which is why the name is scoped.

## The tools

| Tool            | Answers                                                                   |
| --------------- | ------------------------------------------------------------------------- |
| `check_change`  | Is this change safe to commit or push?                                    |
| `scan_repo`     | What is wrong with the whole repository? (an audit, not a gate)            |
| `explain_rule`  | Why does this rule exist, and what does it want instead?                   |
| `list_rules`    | What will a review look at at all?                                        |

### `check_change`

```json
{ "scope": "staged", "failOn": "high" }
```

`scope` is `staged` (the index), `worktree` (everything not committed), `diff` (everything since
`base`, for example `origin/main`) or `paths` (a named list). `failOn` is `critical`, `high`,
`medium` or `never`; it defaults to `high`, the setting that makes an agent's work gate on the
findings that matter.

The answer is the same compact JSON the CLI prints under `--format agent`:

```json
{
  "status": "fail",
  "pass": "pr",
  "score": 78,
  "scope": "staged changes",
  "summary": "1 critical",
  "findings": [
    {
      "id": "1c0f3a9e4b77d210",
      "rule": "SBA-001",
      "severity": "critical",
      "file": "supabase/migrations/0004_tickets.sql",
      "line": 1,
      "why": "`public.tickets` is created in this change without `alter table ... enable row level security`. With Supabase's anon key, any client can read and write every row.",
      "fix": "Add `alter table public.tickets enable row level security;` to the same migration.",
      "autofix": false
    }
  ],
  "next": "Fix the findings above, then run `repo-doctor check --staged --format agent` again."
}
```

`status` is `pass`, `warn` (findings below the gate) or `fail`. A `fail` means the change is not
ready: the tool is a gate, not a suggestion. `autofix` says whether `repo-doctor fix` can apply the
patch without review.

Two answers are not findings and are not failures: a repository with nothing staged returns
`"summary": "nothing to review in the staged changes"`, and a directory that is not a git repository
returns `isError` with the reason. Both are phrased so that a model can act on them instead of
inventing a pass.

### `scan_repo`

Every rule the scheduled pass runs, over every tracked file. Slower and noisier than `check_change`:
it reports what the repository already contains, including problems no diff would show. Use it once
to learn a codebase, not in a loop.

### `explain_rule` and `list_rules`

`explain_rule` takes an id (`SBA-001`) or a slug (`supabase/rls-missing`) and returns the rule's
title, severity, the passes that run it, what it catches, the fix it wants, and the shape of a
deliberate suppression (`// repo-doctor-ignore SBA-001 — <reason>`). `list_rules` filters the
catalogue by family, severity or pass.

## What it reads

The repository's own configuration: `.repo-doctor.json` (or the older `.prdoctor.json`), the
baseline, and `.gitignore`-style ignore paths. A project that sets `preset: strict` or an
`agents.profile` gets that behaviour over MCP too — there is no second configuration for agents.

Only added lines are reviewed, exactly as in a pull request. A pre-existing secret is not reported
by `check_change`; `scan_repo` is the tool that sees it.

## Limits

- One review at a time, in the order the client asks. A review takes about a second on a normal
  change; `scan_repo` on a large repository takes longer than most clients wait by default.
- `check_change` needs a git repository. Without one it answers with an error rather than an empty
  pass.
- The tool set is read-only. `repo-doctor fix` is deliberately not exposed: an agent that can apply
  patches should do it itself, with the finding's `fix` in front of it, and call `check_change`
  again afterwards.

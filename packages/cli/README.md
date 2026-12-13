# repo-doctor-cli

The check that runs before the commit, in the terminal instead of on the pull request.

```bash
npx repo-doctor-cli init               # config, workflow, AGENTS.md block, pre-commit hook
repo-doctor check --staged              # is the change I am about to commit safe?
repo-doctor scan                        # what is wrong with the whole repository?
repo-doctor search <query>              # search public repository analytics
repo-doctor analytics <owner/repo>      # main branch + composite commit/PR/branchwise math
repo-doctor explain SEC-001             # why does this rule exist, and what does it want instead?
repo-doctor mcp                         # the same check as an MCP server for a coding agent
```

Node 20 or newer. No account, no token, no network for the local passes — a `check` reads the diff
and answers, and answers the same way twice: 97 of the 98 rules decide from text and files,
so the same staged content gives the same findings and the same exit code. The one exception is
`AIR-001` (`ai/review`), which needs an LLM key, runs on pull requests only, and is labelled like every
other finding. `repo-doctor --help` prints that split from the registry.

## What it finds

98 rules across secrets, injection, authentication, database policy, dependencies, CI
configuration, container files, web and Python sinks, Kubernetes and Terraform, tests, and the ways an
agent can make a check pass without fixing anything: a deleted test, a lowered coverage threshold, a
`continue-on-error`, a real check that became an assertion count.

## Exit codes

| Code | Meaning                                                            |
| ---- | ------------------------------------------------------------------ |
| 0    | Nothing at or above `failOn`. Warnings may still be reported.       |
| 1    | At least one finding at `failOn` or above.                          |
| 2    | Bad usage.                                                          |
| 3    | Degraded: a pass could not run (no registry, no shell, bad config). |

`--format agent` prints JSON with a `status`, a `next` sentence and one line of `fix` per finding,
which is what a model needs to act on it.

## Documentation

[CLI](https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/docs/CLI.md) ·
[Rules](https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/docs/Rules.md) ·
[Configuration](https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/docs/Configuration.md) ·
[MCP](https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/docs/MCP.md)

MIT.

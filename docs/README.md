# repo-doctor

Deterministic security review for pull request diffs. repo-doctor reads the **lines a pull request
adds** and reports leaked secrets, unsafe Supabase/SQL, vulnerable dependencies and risky code — as a
check run, a review with inline fixes, and a dashboard.

```
src/config.ts:12                       critical  secrets/aws-access-key     AWS access key committed
supabase/migrations/0003_orders.sql:1  critical  supabase/rls-missing       Table without RLS
package.json:14                        high      deps/osv                    axios@1.6.0 has 1 advisory
```

A pull request review and a commit pass read only added lines, so a pre-existing problem is never
re-reported on every pull request, and no source code is stored. The weekly scheduled scan is the one
pass that reads the whole repository — that is what makes an audit an audit. Nothing reaches a model
before the secrets in it have been redacted.

The review is **deterministic**: every rule but one decides from the bytes in the repository, so the
same commit produces the same findings, the same severity and the same exit code twice — a score that
moves is a change in the code. The single exception, `AIR-001`, asks a model, needs an LLM key, and is
labelled when it runs. [Architecture](Architecture.md) explains why that holds, and
[Limits and FAQ](Limits-and-FAQ.md) says what it does not promise.

## Pick how to run it

|                    | [GitHub Action](GitHub-Action.md)      | [GitHub App](GitHub-App.md)                        |
| ------------------ | -------------------------------------- | -------------------------------------------------- |
| Install            | One workflow file in your repository   | Hosted worker + webhook                            |
| Needs              | Nothing but the default `GITHUB_TOKEN` | GitHub App credentials, a queue, optional database |
| Slash commands     | —                                      | `/repodoctor rerun`, `explain`, `ignore`           |
| Dashboard          | —                                      | Yes                                                |
| Retries, dedupe    | Workflow-level                         | Queue with a dead-letter queue                     |
| Fork pull requests | Cannot publish (read-only token)       | Works                                              |

Both paths run the same engine from `@repo-doctor/core`, so a finding on one is a finding on the
other. The [CLI](CLI.md) runs that engine locally, and `repo-doctor mcp` hands it to a coding agent as
a tool over the [Model Context Protocol](MCP.md).

These pages are also published as a wiki: <https://github.com/Jivaansh-Yadav/repo-doctor/wiki>.

## Start here

- **[Quick Start](Quick-Start.md)** — the Action in five minutes, the App in twenty.
- **[Rules](Rules.md)** — every rule id, what makes it fire, how to fix it, and when it is wrong.
- **[For agents](For-Agents.md)** — the pre-commit gate, the MCP tools, and what every number in
  the dashboard means. Start here if a model, not a person, is doing the reading.
- **[Comparison](Comparison.md)** — what an agent gets back, how it differs from the reviewers and
  scanners already in the loop, and where it is weaker.
- **[Configuration](Configuration.md)** — the `.repo-doctor.yml` reference.
- **[GitHub Action](GitHub-Action.md)** — inputs, outputs, permissions, forks, cost.
- **[GitHub App](GitHub-App.md)** — app creation, webhook, commands, dashboard, operations.
- **[Architecture](Architecture.md)** — modules, request lifecycle, scoring, why `core` has no I/O.
- **[Deployment](Deployment.md)** — Supabase, Cloudflare Workers, Pages, secrets, rollback.
- **[Security Model](Security-Model.md)** — the ten properties and how each is enforced.
- **[Next.js + Supabase](Supabase.md)** — the niche this is built for: RLS across every migration,
  security-definer functions, views, edge-function auth, and which side of the client boundary.
- **[Auto-fix pull requests](Auto-Fix.md)** — the five fixes it will apply, the proof it runs first,
  and the merge it cannot perform.
- **[MCP server](MCP.md)** — the four tools, how to register them, what a `fail` means.
- **[Benchmark](Benchmark.md)** — 54 diffs, precision/recall gates, and the ten-task gauntlet.
- **[False positives](False-Positives.md)** — the probe on five real repositories, and the nine
  rules reading it changed.
- **[Development](Development.md)** — scripts, tests, releases, what CI checks.
- **[Limits and FAQ](Limits-and-FAQ.md)** — what it will not catch, and the questions that follow.

## Taking part

- **[Contributing](https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/CONTRIBUTING.md)** — setup,
  the four things a pull request is checked against, and the changes that get closed.
- **[Security policy](https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/SECURITY.md)** — how to
  report something privately, and what counts as a vulnerability here.
- **[Code of conduct](https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/CODE_OF_CONDUCT.md)** —
  short, and applied.

## Status of this repository

Everything below is produced by the workflows in `.github/workflows`, not by hand.

| Signal                                                | Where it comes from                                   |
| ----------------------------------------------------- | ----------------------------------------------------- |
| Unit and integration tests, every package             | `pnpm test` — the `CI` workflow                       |
| 54 benchmark diffs, precision and recall gates        | `pnpm bench` — fails below 90% precision / 85% recall |
| Action bundle reproducible                            | `git diff --exit-code -- packages/action/dist`        |
| Workflows linted                                      | `actionlint` job                                      |
| Releases                                              | `release-please` on conventional commits              |
| repo-doctor reviews repo-doctor                       | `repo-doctor` workflow dogfooding `./packages/action` |

## License

MIT.

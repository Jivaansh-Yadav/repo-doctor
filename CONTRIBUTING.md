# Contributing

repo-doctor is a security review tool, so the bar for a change is a little different from a UI
library's: a rule that fires on ordinary code costs somebody an afternoon, and a report nobody acts
on is worse than no report. Everything below is in service of those two sentences.

The long version of the development workflow lives in **[docs/Development.md](docs/Development.md)** —
scripts, the test layout, the release process, how the wiki is built. This page is the short version
and the parts that are policy rather than mechanics.

## Set up

Node 22.12 or newer (the Worker toolchain needs it), and pnpm 9.15.9 — the version is pinned by
`packageManager` in `package.json`, so `corepack enable` is enough.

```bash
git clone https://github.com/Jivaansh-Yadav/repo-doctor
cd repo-doctor
pnpm install
pnpm check        # lint → typecheck → test → bench → gauntlet → build
```

`pnpm check` is what CI runs. If it is green locally, the pull request will be green — the one
exception is the Action bundle, which has to be committed when `packages/core`, `packages/github` or
`packages/action` change (see [the bundle](docs/Development.md#the-bundle)).

Running the product locally needs no credentials: `pnpm dev` serves the dashboard against
`apps/dashboard/src/mock.ts`. The Worker needs `.dev.vars` (copy `.dev.vars.example`).

## Where things live

| Path               | What it is                                                              |
| ------------------ | ----------------------------------------------------------------------- |
| `packages/core`    | the engine: diff parsing, scoring, redaction, the pass runner            |
| `packages/rules`   | every rule, its fixture, and the registry that validates both            |
| `packages/github`  | Octokit wrappers — the only place that talks to GitHub                   |
| `packages/node`    | filesystem view, git helpers, the command runner — Node-only             |
| `packages/action`  | the GitHub Action, bundled to `dist/index.cjs` and committed             |
| `packages/cli`     | `repo-doctor-cli`: `init`, `check`, the pre-commit hook, the MCP server   |
| `apps/worker`      | the GitHub App: webhooks, queue consumer, OAuth, the JSON API             |
| `apps/dashboard`   | the dashboard: Vite, React, no backend of its own                        |
| `bench`            | 54 cases (recall + quiet), the agent gauntlet, the false-positive probe   |
| `docs`             | the documentation, and the source of the wiki                            |

## Before you open a pull request

The template asks four things. They are not decoration:

- **`pnpm check` passes.** A red check on your own pull request is the product telling you something.
- **New behaviour has a test, or the reason it cannot have one is written down.** For a rule that
  means a fixture in `packages/rules/fixtures/<ID>/` with a `quiet.json` next to it.
- **The benchmark still passes.** A clean case that starts producing a finding fails `pnpm bench`,
  and that failure is the point.
- **The security checklist holds.** No source code or diff text stored, nothing reaches the model
  before redaction, pull request content stays untrusted data, no secret in the tree or a log line.

## Pull requests that get closed

- One that turns a rule off to make CI green. Fix the rule, or add the false positive to
  `bench/cases/` so the fix is provable — an `ignore` in `.repo-doctor.yml` hides the evidence.
- One that stores what it read. The review is derived data; keeping the diff is a data-protection
  decision nobody asked for.
- One that adds a runtime dependency without a line on why the ones already there are not enough.
- One that edits the wiki instead of `docs/`. The next sync overwrites it.

## Commits and releases

Commit messages are conventional (`feat:`, `fix:`, `docs:`, `chore:`), because the changelog is
generated from them by release-please. One idea per pull request. `main` is protected by the
repository's own review, not by a force-push rule — repo-doctor runs on every pull request,
including its own.

## Security

Do not open a public issue for a vulnerability. [SECURITY.md](SECURITY.md) says where to send it and
what is in scope.

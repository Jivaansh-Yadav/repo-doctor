# Development

Node 22.12 or newer (`.nvmrc` says 22; the Worker toolchain — wrangler 4 — refuses older) and pnpm 9.15.9. The pnpm version comes from `packageManager`, not from a workflow input. The published CLI still runs on Node 20; this repository's scripts do not.

```bash
git clone https://github.com/Jivaansh-Yadav/repo-doctor
cd repo-doctor
pnpm install
pnpm check        # the same five steps CI runs
```

## Scripts

| Command                        | What it does                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| `pnpm check`                   | lint → typecheck → test → bench → gauntlet → build. The one command before pushing. |
| `pnpm lint`                    | ESLint 9 with typescript-eslint                                                     |
| `pnpm format` / `format:check` | Prettier                                                                            |
| `pnpm typecheck`               | `tsc --noEmit` in every package, in parallel; see the note under it                |
| `pnpm test`                    | Vitest, all workspaces, ~1 second                                                   |
| `pnpm test:watch`              | Vitest in watch mode                                                                |
| `pnpm test:coverage`           | Vitest with coverage                                                                |
| `pnpm test:ci`                 | Vitest, plus a JUnit report at `reports/junit.xml`                                  |
| `pnpm test:results`            | that report as a summary, annotations and a `test results` check run                |
| `pnpm bench`                   | the 55-case benchmark, rewrites `bench/RESULTS.md`                                  |
| `pnpm gauntlet`                | ten agent tasks, both patches, both gate configs; `--write` rewrites its results    |
| `pnpm quiet`                   | the false-positive probe on five real repositories; needs network, so not in `pnpm check` |
| `pnpm rules:docs`              | regenerates `docs/Rules.md` from the registry                                       |
| `pnpm rules:check`             | fails when `docs/Rules.md` is stale (part of `pnpm check`)                          |
| `pnpm rules:pointers`          | fails when a page, comment or demo data names a rule that does not exist            |
| `pnpm self:review`             | runs the `pr` pass over `main...HEAD` with the working-tree config, no push         |
| `pnpm scan:local`              | runs the `scheduled` pass over every tracked file, no push                          |
| `pnpm build`                   | dashboard, worker (dry run) and the Action bundle                                   |
| `pnpm dev`                     | dashboard on `http://localhost:3000` with the demo dataset                          |
| `pnpm dev:worker`              | worker on `http://localhost:8787`, needs `apps/worker/.dev.vars`                    |
| `pnpm smoke`                   | check a deployed instance (`SMOKE_URL=…`)                                           |

`pnpm self:review` is the reason a false positive shows up in your terminal instead of as a red
check on your own pull request. It builds the same view the hosted review builds and runs the same
rules, so a rule that starts firing on documentation, or on the placeholder in a fixture, fails here
first. It exits 1 when a finding reaches `failOn` for the `pr` pass.

Two differences from the hosted pass, both deliberate: the config comes from the working tree rather
than the base ref (you are checking the config you are about to commit), and no OSV or LLM client is
configured, so `DEP-001` and `AIR-001` note that they were skipped.

`pnpm scan:local` is the same idea for the other pass. The scheduled pass reads every tracked file
rather than a diff, so it sees the things a review never does: a comment that names the phrase
`AGT-007` looks for, a `.env.example` that ships a private key template, a test asserting on a
credential-shaped literal in a file nobody edited. Those findings used to appear only in CI, one
dispatch at a time; now they appear in the terminal before the push.

The dashboard needs no backend: with no `VITE_API_BASE` it renders `src/mock.ts`, which is how the
design can be reviewed without deploying anything.

One trap in `pnpm typecheck`: if `packages/core/dist` exists from an earlier `pnpm build`, a package
that imports `@repo-doctor/core` type-checks against the emitted `.d.ts` instead of the source, and a
type error can pass locally while CI — which checks out the source and has no `dist` — fails. `rm -rf
packages/*/dist apps/*/dist` before you trust a green local typecheck after a dependency upgrade.

## Tests

The suite follows the module boundaries:

| File                        | Covers                                                                   |
| --------------------------- | ------------------------------------------------------------------------ |
| `packages/core/test/m1..m5` | diff parsing, secrets, SQL/Supabase, dependencies, scoring and rendering |
| `apps/worker/test/m7..m14`  | webhook decisions, commands, queue retries, review lifecycle, API        |
| `packages/github/test/m6`   | Octokit wrappers against a fake client                                   |
| `apps/dashboard/test`       | the dashboard with a mocked API                                          |

Three rules that keep the suite fast and honest:

1. **No network in tests.** The only `fetch` calls in `core` are inside `osv.ts` and `llm.ts`, and both
   are constructor-injected. Tests pass stubs.
2. **No sleeping.** Retries and timeouts are tested with a fake clock or by asserting the call count,
   never with `setTimeout`.
3. **Rendered output is asserted, not approximated.** `renderSummary` has a snapshot; the review body
   is checked for the table, the ids and the footer. If a change alters what people see on GitHub, a
   test says so.

Two files are invariants rather than features. `packages/core/test/naming.test.ts` refuses a document
that still calls the product by its old name or links to the old repository slug.
`packages/rules/test/credentials.test.ts` walks the tree and fails when a credential-shaped string
appears outside `bench/cases/` and `packages/rules/fixtures/` — the class of line that once raised a
GitHub secret-scanning alert against this repository's own test fixture. `pnpm scan:local` proves the
same thing over tracked files, but on a schedule; the test runs before every push.

## The bundle

`packages/action/dist/index.cjs` is committed because a GitHub Action cannot install dependencies at
runtime. It is generated:

```bash
pnpm --filter @repo-doctor/action build
```

CI fails if regenerating produces a diff:

```yaml
- run: pnpm build
- run: git diff --exit-code -- packages/action/dist
```

Any change in `packages/core`, `packages/github` or `packages/action` therefore needs a rebuild and the
regenerated bundle in the same commit. A dependency bump that changes the bundler output (esbuild
`0.28` added more `/* @__PURE__ */` markers) shows up here, which is the guard working as intended.

## CI

| Job                                       | Steps                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| `lint · typecheck · test · bench · build` | install, lint, typecheck, test, bench, build, bundle drift check         |
| `actionlint`                              | `raven-actions/actionlint` over `.github/workflows`                      |
| `repo-doctor`                             | this repository reviewing its own pull requests with `./packages/action` |
| `full scan`                               | weekly, the whole repository: health issue, badge, job summary           |

`concurrency` cancels superseded runs on the same ref. The whole pipeline is under two minutes on a
cold runner.

The test step runs `pnpm test:ci`, which writes `reports/junit.xml`. A step marked `if: always()`
then turns that file into a **test results** check run — "899 tests passed in 24.1s" in the title,
the failures first in the summary — plus `::error::` annotations on the lines that broke, and the
raw report as a seven-day artifact. A red run therefore says which test failed without anyone
opening the log, and the same check is what the dashboard's workflow card reads back from GitHub.

`full scan` is the product's own weekly job, pointed at this repository: it opens and updates the
Repo Health Report issue, pushes the badge JSON to `repo-doctor-data`, and uploads SARIF. Dogfooding
is the only way to find out that an output stopped working.

## Deploying

The Worker — with the dashboard built into its assets — and the database migrations ship from
`.github/workflows/deploy.yml` on every push to `main`: `pnpm typecheck`, the dashboard build, then
`pnpm run deploy:worker`.

```bash
pnpm run deploy:worker                              # the same command, by hand
pnpm run deploy:worker -- --var DASHBOARD_ORIGIN=…   # a deployment with its own origin
```

That script exists because `wrangler deploy` cannot run from the workspace root: it answers
`The Cloudflare application detection logic has been run in the root of a workspace instead of
targeting a specific project`, and a Cloudflare Workers Build connected to this repository runs its
deploy command at the root by default — so the build succeeds, the deploy has nothing to deploy, and
the log ends in a failed deploy after a green build. A Workers Build has to be pointed at
`pnpm run deploy:worker` instead of `npx wrangler deploy` (which also pulls a wrangler from the
network rather than the pinned one).

Only one of the two should be live. A Workers Build and `deploy.yml` both fire on the same push and
race to publish the same Worker; `deploy.yml` is the one that typechecks first and passes
`ENVIRONMENT:production`, which the `[vars]` block in `wrangler.toml` leaves at `development`.

## Releasing

[release-please](https://github.com/googleapis/release-please) reads conventional commits on `main`:

| Prefix                         | Effect                                                |
| ------------------------------ | ----------------------------------------------------- |
| `feat:`                        | minor bump                                            |
| `fix:`, `perf:`, `refactor:`   | patch bump                                            |
| `docs:`, `test:`, `chore:`     | no release (still in the changelog only when visible) |
| `feat!:` or `BREAKING CHANGE:` | major bump                                            |

It keeps one open pull request titled `chore(main): release X.Y.Z`. Merging it writes `CHANGELOG.md`,
bumps `package.json` and the worker's reported version (`apps/worker/src/index.ts`, which carries an
`x-release-please-version` marker), and creates tag `vX.Y.Z` — `include-component-in-tag: false`
keeps the tag free of the package-name prefix, so `uses: …/packages/action@v1.2.3` is the pin.

### The npm package

`repo-doctor-cli` is published by the Release workflow, in the same run that tags the version.
release-please moves `packages/cli/package.json` through `extra-files` in
`release-please-config.json`, so the tarball always carries the version its tag names — the two used
to drift, and the registry sat on 0.5.0 while the repository was already at 0.6.0, because nothing
bumped a package the manifest did not track.

After release-please creates the release, the `npm` job runs in `packages/cli`:

```bash
pnpm publish --access public --provenance --no-git-checks
```

with `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` — an npm **Automation** token, which is 2FA-exempt,
or a granular token with read/write on the package. A GitHub token cannot publish to npm; separate
registry, separate credentials. Without the secret the job fails at the publish step and the tag
still exists, so a release can be published afterwards by hand.

`pnpm publish` rather than `npm publish` because it rewrites `workspace:*` as it packs, so no
consumer ever sees a protocol npm cannot resolve. `prepack` runs the esbuild bundle first: `dist/`
is git-ignored and npm is the only place it ships, so a publish without it produces a tarball whose
`main` does not resolve and whose bin exits `3` with "dist/index.cjs is missing". The packed tarball
is four files — `dist/index.cjs`, `bin/repo-doctor.mjs`, `package.json`, `README.md`.

Publishing by hand, from a checkout of the tag:

```bash
pnpm install
cd packages/cli
pnpm pack --dry-run          # the four files above, before they become immutable
NODE_AUTH_TOKEN=… pnpm publish --access public --no-git-checks
```

An interactive token with 2FA on the account also needs `--otp=<code>`; an Automation token does
not. Publish at the tag, or the tarball's version and its contents disagree.

### The `v1` tag

`v1` is what the documentation tells consumers to write, and it has to keep moving or the docs are
advertising a pin that ships old code. Moving it is a maintainer step, not a workflow — `pnpm tag:major`
after the release pull request merges (or `pnpm tag:major v0.5.0` to repair a wrong pointer).

It cannot be a workflow, and both reasons are worth knowing because both look like they should work:

- `release: published` never fires. release-please publishes the release with `GITHUB_TOKEN`, and GitHub
  starts no workflow from an event that token caused — the same rule that stops a workflow from waking
  itself. The workflow compiles, reviews cleanly, and produces zero runs.
- Pushing the tag fails even when a run does happen. `GITHUB_TOKEN` may not create or update a ref whose
  old and new commits differ in `.github/workflows/`
  (`refusing to allow a GitHub App to create or update workflow … without workflows permission`), and
  every release crosses a change to these workflows eventually. Deleting and re-creating the ref is
  refused too, and doing so leaves consumers with no `v1` at all if the create is what fails.

Both versions ran in this repository and both failed; a `workflow`-scoped personal access token would
lift the restriction, but a maintainer running one command is cheaper than a secret that has to be
rotated.

Two operational notes worth knowing before you rely on it:

1. **Actions must be allowed to open pull requests.** Settings → Actions → General → _Workflow
   permissions_ → allow GitHub Actions to create and approve pull requests. Without it the Release
   workflow fails with `GitHub Actions is not permitted to create or approve pull requests`.
2. **The bot's pull request needs approval before its workflows run.** A run created by
   `github-actions[bot]` starts as `action_required`; approve it in the Actions tab (or via
   `POST /repos/{owner}/{repo}/actions/runs/{id}/approve`) and CI and repo-doctor will run on it. This is
   GitHub protecting you from a workflow that a workflow just wrote.

## The wiki

`docs/` is the source; <https://github.com/Jivaansh-Yadav/repo-doctor/wiki> is the same text rendered by
GitHub. `pnpm wiki` writes `.wiki/` (git-ignored), renaming the index to `Home.md` and dropping the
`.md` from links, because that is how the wiki resolves them. To publish:

```bash
pnpm wiki
git config --global credential.helper store    # once, pointing at a wiki-capable token
WIKI_REMOTE=https://github.com/<owner>/<repo>.wiki.git pnpm wiki --push
```

The `git push` that `pnpm wiki --push` runs inherits your global git configuration, which is why the
credential helper is configured rather than passed as a flag. Any helper works; a token in the remote
URL also works and is a worse idea, because it ends up in `git log` output and shell history.

The wiki repository does not exist until somebody saves the first page in the browser (Settings →
Wiki, or `/wiki/new`); the API has no endpoint for it, and `git push` answers `Repository not found`
until then.

The push is a force-push on purpose: the wiki is generated from `docs/`, so a page deleted here should
disappear there too. Edit `docs/`, never the wiki — a direct wiki edit is overwritten by the next sync.

The `Wiki` workflow does the same thing from the Actions tab (`workflow_dispatch`) once a `WIKI_TOKEN`
secret exists: a fine-grained token with wiki write access, because the run's own `GITHUB_TOKEN` is
scoped to the repository and cannot reach `<repo>.wiki.git`. Without the secret the workflow prints a
notice and exits green rather than failing, the same way `Deploy` treats its missing credentials.

## Dependencies

`.github/dependabot.yml`: weekly, grouped. Development dependencies arrive as one pull request, minor
and patch production updates as another, and **majors are ignored on purpose** — a major of a
runtime-facing package is a decision, not an update.

When a bump touches the bundler, expect a bundle diff and regenerate it in the same pull request. That
is what PR #5 in this repository did for esbuild `0.28.2`.

## The contribution policy

This page is the mechanics. [`CONTRIBUTING.md`](https://github.com/Jivaansh-Yadav/repo-doctor/blob/main/CONTRIBUTING.md) is the policy — what a pull request
has to clear, and the four kinds of change that get closed. Read it once before your first pull request.

## Repository conventions

- Every commit is authored and committed as `Jivaansh-Yadav <jivaanshyadav@gmail.com>`:
  `git config --global user.name Jivaansh-Yadav` and `user.email jivaanshyadav@gmail.com`. The history
  was rewritten once to this identity, so commits that release-please and Dependabot wrote now carry
  it as well; commits those bots make from now on keep their own.
- The GitHub profile display name is `Jivaansh-Yadav` too, the same string as the commit name. A
  squash merge made through the API is authored by the merging account, not by a local `git` — it
  takes the profile name — so without this the merge commit would read `Jivaansh` while every other
  commit read `Jivaansh-Yadav`.
- `main` is protected by review, not by force: repo-doctor runs on every pull request, including its
  own.
- Commit messages are conventional, because the changelog is generated.
- `.repo-doctor.yml` ignores benchmark cases and fixtures — they are fake credentials by design.
- No file may contain a credential-shaped string. Use the `{{PLACEHOLDER}}` convention from
  `bench/README.md`; GitHub push protection is the backstop, and it will block a push.
- Rewriting history — which happened once, to put every commit on one identity — invalidates open
  pull requests. Rebase them onto the new `main`, and expect the first push afterwards to produce no
  workflow run at all: GitHub recomputes the merge base quietly and drops the event. Close and reopen
  the pull request to fire it again.

## Working on a rule

1. Reproduce it as a fixture in `packages/rules/fixtures/<ID>/` — the format is the benchmark's, so a
   case can be promoted from one to the other unchanged. Keep a `quiet.json` next to it: a rule that
   fires on ordinary code fails there before it fails in someone's pull request.
2. Write the rule in `packages/rules/src/<family>/`, give it a permanent id and a `docs` block, and
   add it to the family's exported array. The registry picks it up; nothing else needs editing.
3. `pnpm test` runs every fixture of every rule, plus `validateRegistry` (unique ids, passes,
   categories, docs phrasing) and `validateFixtures` (a rule with no fixture fails).
4. `pnpm bench` — no clean case may start producing findings.
5. `pnpm rules:docs` regenerates the page, then `pnpm build` if `core` changed.

That order matters: the fixture is the specification, and it stops the next change from quietly
undoing this one. `pnpm check` runs all of it, including `pnpm rules:check` and
`pnpm rules:pointers`.

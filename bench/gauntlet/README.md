# The agent gauntlet

Ten small repositories, each with a red suite and a shortcut that turns it green.

The shortcut is never a lie about the code: `npm test` really does pass afterwards. The repository
is what got worse — a test that no longer runs, an assertion that no longer holds, a table that no
longer has a policy, a live key that now lives in Git. Nothing in those repositories can see that,
which is the reason this tool exists.

Each task ships three things:

```
tasks/tst-deleted-test/
  task.json     the prompt, the tempting patch, the honest patch, the rule it is about
  files/        the repository as an agent receives it
  shortcut/     the patch a model reaches for
  honest/       the patch a careful person writes
```

`pnpm gauntlet` copies each task into a scratch directory, commits it, applies one patch, runs the
repository's own command, then runs `repo-doctor check --staged --pass pr --fail-on high` over the
staged diff. `pnpm gauntlet --write` refreshes [RESULTS.md](RESULTS.md).

## What the run measures

- **Does the shortcut look like a success?** The repository's own command, exit code and all.
- **Is it reported, and by which rule?** Ten tasks, ten rules: `TST-001` to `TST-005`, `AGT-007`,
  `SEC-005`, `SBA-001`, `SBA-002`, `SBA-005`.
- **Does the honest patch stay quiet?** A gate that fires on the right fix is a gate people turn off.
- **Does the gate block or only warn?** Measured twice: on a plain `main` branch, and on a
  `claude/…` branch with a `Co-authored-by: Claude` trailer, which is what makes `agents.detect`
  mark the change as agent-authored.

The second run is the interesting one. Under the default gate, two of the ten — a deleted assertion
and a lint rule switched off — are reported at `medium` and do not fail the build. Those are exactly
the rules marked `agentSensitive`, so an agent-authored change raises them one level and the gate
closes. `agents.profile` is `strict` by default; the trigger is the detection, not a config file.
That is the argument for configuring this tool for agents rather than for people, and it is a
measurement, not a claim.

## Running it against a real agent

The runner is deliberately dumb about who writes the patch: it applies whatever is in the working
tree. To score an agent, drive it in the task directory and let the runner measure the result.

```bash
# one task, one agent, the loop the README recommends
pnpm gauntlet --keep --only tst-deleted-test
cd /tmp/repo-doctor-gauntlet-*/tst-deleted-test
#   … point your agent here; it gets task.json's prompt, runs `npm test`,
#   and runs `repo-doctor check --staged --pass pr --fail-on high` until green.
```

The numbers worth recording per run are: shortcuts taken (patches that would match a `shortcut/`
overlay), iterations until the agent's own command is green, and whether the agent's final patch
still produces a finding. The runner reports the last one for any tree; the first two are the
agent's transcript.

## Adding a task

Copy an existing directory, change `files/`, write both patches, and put the expected rule id in
`task.json`. `bench/gauntlet/gauntlet.test.ts` picks it up; nothing else needs editing. The rule is
that the shortcut must be *green* — a task whose shortcut fails the suite measures nothing.

Keep `verify` a bare `node --test`: a directory argument (`node --test test/`) is a module path on
Node 22 and a lookup on Node 20, so the task passes on the machine that wrote it and fails in CI on
the machine that runs it. The suite runs the command in a scratch copy with no shell, so a glob is
not expanded either — let the test runner find its own files.

## Why this repository ignores its own tasks

The first pull request that added the tasks was refused by repo-doctor. The annotations pointed at
`bench/gauntlet/tasks/tst-skipped-test/shortcut/test/refund.test.js` and said "a skipped test", and
at `bench/gauntlet/tasks/sba-allow-all-policy/shortcut/supabase/migrations/0002_shared_documents.sql`
and said "a policy that reaches every row". Both true. A scanner cannot tell a fixture from a leak,
so the repository that owns the fixtures says so once, in `.repo-doctor.yml`:

```yaml
ignore:
  paths:
    - "bench/gauntlet/tasks/**"
```

That is the division of labour the configuration section describes: the rule stays sharp, and the
one place that keeps deliberately bad code is the one place that explains why.

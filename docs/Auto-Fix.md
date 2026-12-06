# Auto-fix pull requests

A scanner that only reports makes the reader do the work. A scanner that edits files makes the
reader nervous, and is usually right to. This page is about the narrow part in between: a pull
request with the fixes that are a fact rather than a judgement, proven by running the engine again,
and never merged.

Off by default. `fix-pr: "true"` turns it on, and it needs `contents: write` and
`pull-requests: write`.

```yaml
on:
  schedule:
    - cron: "0 3 * * 1"

permissions:
  contents: write # the fix branch
  pull-requests: write # the pull request
  checks: write

jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: Jivaansh-Yadav/repo-doctor/packages/action@v1
        with:
          pass: scheduled
          fix-pr: "true"
```

## What it will apply

Only rules on an explicit allowlist — today, `DEP-001`: a dependency the change adds or bumps has a
known advisory, and the advisory has a fixed version. The edit replaces one line in the manifest with
the same dependency at the fixed version, keeping the range prefix the manifest already used
(`^1.6.0` becomes `^1.7.4`).

A rule joins that list by being reviewed once for three properties:

| Property                            | Why                                                                                                  |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| The edit is a fact                  | "the advisory is fixed in 1.7.4" is checkable; "this policy should scope to the owner" is a decision |
| The edit is one line                | a diff a person can read in a review without scrolling                                               |
| A re-run can tell whether it worked | otherwise there is no proof, only a guess                                                            |

## What it will not apply

Everything else. Each refusal is listed in the pull request body under **Left for a person**, with
the reason — a rule that needs review, a fix that spans files, a line that has moved, a replacement
that is already there. The most common entries are the ones you would expect: a deleted test, an
open RLS policy, a secret. Those need a person to decide what the code should do, and a patch that
guesses is worse than a report.

## The proof

Every patch is re-checked before it is committed:

1. Apply the edits to the files as they are on disk.
2. Re-run the same pass over the patched files, the same way the scan saw them.
3. Discard the file's patch if the targeted finding is still reported, or if a rule that was not
   firing starts firing.
4. Discard the whole plan if the re-check itself fails.

A plan that survives is described in the pull request body, one table row per fix. If nothing
survives, no branch is created and the scan's report says why.

## What makes it safe to leave on

- **No merge, ever.** There is no merge request in the code path. The module that opens the pull
  request has no endpoint that approves, merges, or pushes to the base branch, and its test asserts
  that no such call is made.
- **Built on the scanned commit.** The commit's parent is the SHA that the scan read, not whatever
  the branch points at when the job finishes.
- **One per day.** The branch is `repo-doctor/fix-<date>`. A repository that ignores the pull request
  gets it once, not once an hour: the branch already exists, the ref creation fails, and the report
  says so.
- **Bounded.** A plan that would touch more than ten files is refused, not truncated.
- **Labelled.** Every pull request carries `repo-doctor:fix`, so a repository can subscribe to it,
  route it to an owner, or ignore it.

## When it is the wrong tool

If your dependencies are pinned by a lockfile you update in a release process, a pull request that
edits `package.json` is noise — leave `fix-pr` off and let the finding tell you about it. The same
goes for a repository where a person signs every dependency change: the value of this feature is that
nobody has to look at a one-line upgrade, and that value disappears when policy says somebody must.

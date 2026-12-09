# @repo-doctor/node

The Node-only half of reading a repository: a filesystem `RepoView`, git helpers, and a command runner.
Split out from `core` so the engine stays testable in a Worker, where there is no `fs` and no `git`.

- `fs-view.ts` — a checkout as a `RepoView` (used by the CLI and the Action).
- `git.ts` — changed files, base refs, the staged set for the pre-commit hook.
- `exec.ts` — one `spawn`, no shell, a timeout and a size cap on the output. The CLI has two direct
  `execFile` calls of its own (`init`, `remote`) for interactive git; everything else goes through here.

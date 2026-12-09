# @repo-doctor/github

The only code in the repository that talks to GitHub. Octokit wrappers, one file per surface, so the
Worker and the Action share the same retry and error behaviour instead of each inventing it.

| File | Surface |
| --- | --- |
| `pulls.ts`, `diff-view.ts` | the files a pass reads, and the diff parsed into a `RepoView` |
| `checks.ts` | check runs — create, update, conclude |
| `reviews.ts` | the inline review, and the summary comment |
| `issues.ts` | the scheduled-scan health issue, created once and updated in place |
| `fix-pr.ts` | the auto-fix pull request, always a draft, never merged |
| `data-branch.ts` | the orphan branch that holds the badge JSON |
| `permissions.ts`, `auth.ts`, `pkcs8.ts` | App auth, installation tokens, what the App is allowed to be asked for |
| `retry.ts` | one retry policy: rate limits and 5xx yes, 4xx no |

`test/fake.ts` is the Octokit stand-in every other package's tests use. If a wrapper needs a new
endpoint, add it there too — a test that mocks Octokit itself is testing the mock.

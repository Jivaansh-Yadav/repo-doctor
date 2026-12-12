/**
 * Where the dashboard shows one repository, built once for every surface that links to it.
 *
 * A check run's "Details" link, the comment on a pull request, the issue a scheduled scan opens and
 * the note under a CLI result all point at the same path — `/r/<owner>/<repo>` — so whoever follows
 * any of them lands on the same page, and a change to the shape happens here rather than in four
 * places. `PUBLIC_ORIGIN` wins over `DASHBOARD_ORIGIN` for the same reason the auth routes prefer
 * it: a deployment behind a custom domain has one address people are meant to see.
 *
 * Undefined when the deployment names no origin at all: a check run with no link is honest, a check
 * run with `undefined` in it is not.
 */

import type { Env } from "./env.js";

export function reportUrlFor(env: Env, owner: string, repo: string): string | undefined {
  const origin = env.PUBLIC_ORIGIN ?? env.DASHBOARD_ORIGIN;
  if (origin === undefined) return undefined;
  const base = origin.replace(/\/+$/, "");
  return `${base}/r/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

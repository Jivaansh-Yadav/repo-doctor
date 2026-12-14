/**
 * Sign in, connect, and hand a credential to a machine.
 *
 * Three groups of routes, each answering one question:
 *
 *   /api/auth/*   who is this browser?      (OAuth when configured, a pasted token otherwise)
 *   /api/me       what can they see?        (installations, repositories, latest scores)
 *   /api/cli/*    which machine is this?    (device approval, bearer tokens, the same view)
 *
 * The dashboard and the CLI read the same merged repository shape, so "my repos" in the browser and
 * `repo-doctor status` in the terminal cannot drift apart.
 */

import type { Context, Hono } from "hono";
import { z } from "zod";
import { getInstallationOctokit } from "@repo-doctor/github";
import {
  appSlug,
  approveDevice,
  authorizeUrl,
  createSession,
  deleteSession,
  exchangeCode,
  fetchIdentity,
  installUrl,
  oauthConfigured,
  parseCookie,
  pollDevice,
  randomToken,
  readCliToken,
  readSession,
  readSessionId,
  revokeCliToken,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  signSessionId,
  startDevice,
  type CliToken,
  type GithubIdentity,
  type Session,
} from "./auth.js";
import { checkRateLimit } from "./commands.js";
import { readAppSetup, type Env } from "./env.js";
import type { ScanJob } from "./jobs.js";
import { cachedRepositories, type InstallationRepo } from "./listing.js";
import { errorMessage, log } from "./log.js";
import {
  createStore,
  repositoryRecord,
  type RepositoryRecord,
  type Store,
  type StoredReview,
} from "./store.js";
import { readScanStatus } from "./scan-status.js";
import { isSafeName, reportFor, REPORT_LIMIT, summarizeRepository } from "./api.js";

const STATE_TTL_SECONDS = 600;

export type { InstallationRepo } from "./listing.js";

export interface RepositoryView extends InstallationRepo {
  /** Newest whole-repository pass, or the newest review as a fallback — what the dashboard shows. */
  score: number | null;
  /** The per-severity counts, so the portfolio can weigh this row exactly like a public one. */
  counts: Record<"critical" | "high" | "medium" | "low" | "info", number> | null;
  findings: number | null;
  conclusion: "success" | "failure" | "neutral" | null;
  pass: string | null;
  scannedAt: string | null;
  /** GitHub Actions run URL carrying the scan log, when the scan ran in Actions. */
  runUrl?: string;
}

/**
 * `/latest` answers one question: what is the newest number for this repository, and if there is
 * none, why. A queued scan that fails is invisible otherwise — the poll would never stop.
 */
export interface RepositoryLatestView extends RepositoryView {
  /**
   * Why the last scan produced nothing (`failed`), or why its score covers only part of the tree
   * (`partial`). Null when the last scan was clean — the dashboard shows it, the CLI prints it.
   */
  scanStatus: { state: "failed" | "partial"; message: string; at: string; runUrl?: string } | null;
}

export interface InstallationView {
  id: number;
  account: string;
  type: string;
  repositories: RepositoryView[];
}

export interface MeView {
  user: { login: string; name: string | null; avatarUrl: string };
  app: { slug: string; installUrl: string; oauth: boolean };
  installations: InstallationView[];
  totals: { repositories: number; scanned: number; findings: number };
}

export interface AuthDeps {
  /** Installation-scoped repository listing. Injected so the routes are testable without an App. */
  listInstallationRepositories?: (env: Env, installationId: number) => Promise<InstallationRepo[]>;
  /** The repository as the installation token sees it. Injected for the same reason. */
  lookupRepository?: (
    env: Env,
    installationId: number,
    owner: string,
    repo: string,
  ) => Promise<{ id: number; private: boolean; defaultBranch: string }>;
  /** Where a scan request goes. Injected so a test can assert the job without a queue. */
  enqueue?: (env: Env, job: ScanJob) => Promise<void>;
  getStore?: (env: Env) => Store;
  /** `fetch` used for the OAuth exchange and the identity lookup. */
  fetch?: typeof fetch;
  now?: () => number;
  /** Where a stale listing's background refresh goes. Tests pass an await so it is deterministic. */
  background?: (work: Promise<unknown>) => void;
}

type Caller =
  | { kind: "session"; session: Session; sessionId: string }
  | { kind: "token"; token: CliToken; bearer: string };

const tokenBody = z.object({ token: z.string().min(8).max(4096) }).strict();
const approveBody = z
  .object({ userCode: z.string().min(1).max(32), label: z.string().max(64).optional() })
  .strict();
const pollBody = z.object({ deviceCode: z.string().min(8).max(256) }).strict();

/** Octokit's installation listing, flattened to the four fields the product actually uses. */
async function defaultListInstallationRepositories(
  env: Env,
  installationId: number,
): Promise<InstallationRepo[]> {
  const octokit = await getInstallationOctokit(readAppSetup(env), installationId);
  const response = await octokit.request("GET /installation/repositories", { per_page: 100 });
  const body = response.data as {
    repositories?: Array<{
      owner?: { login?: string };
      name?: string;
      full_name?: string;
      private?: boolean;
    }>;
  };
  return (body.repositories ?? [])
    .filter((repository) => typeof repository.full_name === "string")
    .map((repository) => {
      const [owner, name] = repository.full_name!.split("/");
      return {
        owner: repository.owner?.login ?? owner ?? "",
        name: repository.name ?? name ?? "",
        fullName: repository.full_name!,
        isPrivate: repository.private === true,
      };
    });
}

/** Repository identity as the installation token sees it: id, visibility, default branch. */
async function defaultLookupRepository(
  env: Env,
  installationId: number,
  owner: string,
  repo: string,
): Promise<{ id: number; private: boolean; defaultBranch: string }> {
  const octokit = await getInstallationOctokit(readAppSetup(env), installationId);
  const response = await octokit.request("GET /repos/{owner}/{repo}", { owner, repo });
  const body = response.data as { id?: number; private?: boolean; default_branch?: string };
  if (typeof body.id !== "number") throw new Error("repository id missing");
  return {
    id: body.id,
    private: body.private === true,
    defaultBranch: body.default_branch ?? "main",
  };
}

async function defaultEnqueue(env: Env, job: ScanJob): Promise<void> {
  await env.REVIEW_QUEUE.send(job);
}

function sessionCookie(value: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearedCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function originOf(c: Context<{ Bindings: Env }>): string {
  return c.env.PUBLIC_ORIGIN ?? new URL(c.req.url).origin;
}

/**
 * `waitUntil` where there is an execution context, and a floating promise where there is not — the
 * Workers runtime keeps the first alive after the response, a test environment has nothing to keep.
 */
function backgroundFor(c: Context<{ Bindings: Env }>): (work: Promise<unknown>) => void {
  return (work) => {
    try {
      c.executionCtx.waitUntil(work);
    } catch {
      void work;
    }
  };
}

function identityFrom(subject: Session | CliToken): GithubIdentity {
  return {
    login: subject.login,
    githubId: "githubId" in subject ? subject.githubId : 0,
    name: "name" in subject ? subject.name : null,
    avatarUrl:
      "avatarUrl" in subject ? subject.avatarUrl : `https://github.com/${subject.login}.png`,
    installations: subject.installations,
  };
}

function viewOf(listed: InstallationRepo, review: StoredReview | null): RepositoryView {
  return {
    ...listed,
    score: review?.score ?? null,
    counts: review?.counts ?? null,
    findings: review === null ? null : review.findings.length,
    conclusion: review?.conclusion ?? null,
    pass: review?.pass ?? null,
    scannedAt: review?.createdAt ?? null,
    ...(review?.runUrl === undefined ? {} : { runUrl: review.runUrl }),
  };
}

/**
 * Private repository reviews and analytics are visible only to a signed-in GitHub user who owns
 * that repository (matching the caller's GitHub login or one of their GitHub-verified installation
 * owner accounts). Public repositories are readable regardless of owner.
 */
export function canAccessPrivateRepository(
  identity: Pick<GithubIdentity, "login" | "installations">,
  repoOwner: string,
  isPrivate: boolean,
  installationAccount?: string,
): boolean {
  if (!isPrivate) return true;
  const ownerLower = repoOwner.toLowerCase();
  if (identity.login.toLowerCase() === ownerLower) return true;
  if (installationAccount && installationAccount.toLowerCase() === ownerLower) return true;
  return identity.installations.some((inst) => inst.account.toLowerCase() === ownerLower);
}

export function registerAuthRoutes(app: Hono<{ Bindings: Env }>, deps: AuthDeps = {}): void {
  const listRepos = deps.listInstallationRepositories ?? defaultListInstallationRepositories;
  const now = deps.now ?? (() => Date.now());
  const storeFor = deps.getStore ?? ((env: Env) => createStore(env));
  const lookupRepo = deps.lookupRepository ?? defaultLookupRepository;
  const enqueue = deps.enqueue ?? defaultEnqueue;

  const authOf = (c: Context<{ Bindings: Env }>): KVNamespace | null => c.env.AUTH ?? null;

  /** The identity a request carries: a session cookie or a bearer token, never both. */
  async function callerOf(
    c: Context<{ Bindings: Env }>,
    auth: KVNamespace,
  ): Promise<Caller | null> {
    const bearer = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (bearer !== "") {
      const token = await readCliToken(auth, bearer);
      return token === null ? null : { kind: "token", token, bearer };
    }

    const raw = parseCookie(c.req.header("cookie"), SESSION_COOKIE);
    const secret = c.env.SESSION_SECRET ?? "";
    if (raw === null || secret === "") return null;
    const sessionId = await readSessionId(secret, raw);
    if (sessionId === null) return null;
    const session = await readSession(auth, sessionId);
    return session === null ? null : { kind: "session", session, sessionId };
  }

  /**
   * The installation's repositories, from the cached listing when there is one.
   *
   * Every account route needs this: `/api/me`, the report, a scan request. GitHub answers it with
   * 0.4–1.0 s of latency and a token mint, which is why a dashboard used to sit on a spinner and why
   * polling a scan cost a second per tick. The cache turns all of them into one KV read.
   */
  async function repositoriesOf(
    c: Context<{ Bindings: Env }>,
    installationId: number,
    options: { fresh?: boolean } = {},
  ): Promise<InstallationRepo[]> {
    return cachedRepositories({
      auth: c.env.AUTH ?? null,
      installationId,
      list: () => listRepos(c.env, installationId),
      now,
      ...(options.fresh === true ? { fresh: true } : {}),
      background: deps.background ?? backgroundFor(c),
    });
  }

  /** One merge, used by the browser and the terminal alike. */
  async function installationsFor(
    c: Context<{ Bindings: Env }>,
    identity: GithubIdentity,
    options: { fresh?: boolean } = {},
  ): Promise<InstallationView[]> {
    const store = storeFor(c.env);

    // Installations are independent, so one person with an organisation and a personal account must
    // not pay for two GitHub round trips in series.
    return Promise.all(
      identity.installations.map(async (installation) => {
        let repositories: InstallationRepo[] = [];
        try {
          repositories = await repositoriesOf(c, installation.id, options);
        } catch (error) {
          // A revoked or suspended installation must not blank the whole dashboard.
          log("warn", "installation listing failed", {
            installation: installation.id,
            error: errorMessage(error),
          });
        }

        const authorizedRepos = repositories.filter((listed) =>
          canAccessPrivateRepository(identity, listed.owner, listed.isPrivate, installation.account),
        );

        const rows = await Promise.all(
          authorizedRepos.map(async (listed) => {
            const record = await store.findRepository(listed.fullName).catch(() => null);
            // The listing is the authority on visibility. A record written by an older pass said
            // "neither public nor private", which kept public repositories out of the directory; a
            // signed-in visit repairs it without waiting for the next push.
            if (
              record !== null &&
              (record.isPrivate !== listed.isPrivate || record.isPublic === listed.isPrivate)
            ) {
              await store
                .upsertRepository({
                  ...record,
                  isPrivate: listed.isPrivate,
                  isPublic: !listed.isPrivate,
                })
                .catch(() => undefined);
            }
            const review =
              record === null
                ? null
                : ((await store.getLatestScan(record.id).catch(() => null)) ??
                  (await store.getLatestReview(record.id).catch(() => null)));
            return viewOf(listed, review);
          }),
        );

        const view: InstallationView = {
          id: installation.id,
          account: installation.account,
          type: installation.type,
          repositories: rows,
        };
        return view;
      }),
    );
  }

  /**
   * What the dashboard needs to draw its first screen: whether "Sign in with GitHub" is possible at
   * all, and where "Install" goes. Both are settings, not user data, so they cache.
   */
  app.get("/api/auth/config", (c) => {
    c.header("cache-control", "public, max-age=300");
    return c.json({
      oauth: oauthConfigured(c.env),
      ...(c.env.AUTH === undefined ? { enabled: false } : {}),
      appSlug: appSlug(c.env),
      installUrl: installUrl(c.env),
    });
  });

  app.get("/api/auth/login", async (c) => {
    const auth = authOf(c);
    if (auth === null || !oauthConfigured(c.env)) {
      return c.json({ error: "github sign-in is not configured" }, 501);
    }
    const next = c.req.query("next") ?? "/";
    // Only same-origin paths: `next` is echoed into a redirect, so an absolute URL would be an
    // open redirect dressed up as a login.
    const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/";
    const state = randomToken(16);
    await auth.put(`auth:state:${state}`, safeNext, { expirationTtl: STATE_TTL_SECONDS });
    return c.body(null, 302, {
      location: authorizeUrl(c.env, `${originOf(c)}/api/auth/callback`, state),
      "set-cookie": `rd_state=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${STATE_TTL_SECONDS}`,
    });
  });

  app.get("/api/auth/callback", async (c) => {
    const auth = authOf(c);
    if (auth === null) return c.json({ error: "sign-in is not configured" }, 501);

    const code = c.req.query("code") ?? "";
    const state = c.req.query("state") ?? "";
    const stateCookie = parseCookie(c.req.header("cookie"), "rd_state");
    const stored =
      state === "" || stateCookie === null || stateCookie !== state
        ? null
        : await auth.get(`auth:state:${state}`);
    const clearStateCookie = "rd_state=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
    // A state this Worker did not issue, or one that does not match the browser's state cookie, is
    // stale or forged; both end the same way. The failure lands on `/connect` — the page that offers
    // the button — because a reader sent to the portfolio has no idea why they are not signed in.
    if (stored === null) {
      c.header("set-cookie", clearStateCookie, { append: true });
      return c.redirect(`${originOf(c)}/connect?connect=expired`, 302);
    }
    await auth.delete(`auth:state:${state}`);

    try {
      const userToken = await exchangeCode(
        c.env,
        code,
        `${originOf(c)}/api/auth/callback`,
        deps.fetch ?? fetch,
      );
      const identity = await fetchIdentity(userToken, deps.fetch ?? fetch);
      const sessionId = await createSession(auth, identity, now());
      const signed = await signSessionId(c.env.SESSION_SECRET ?? "", sessionId);
      c.header("location", `${originOf(c)}${stored}${stored.includes("?") ? "&" : "?"}connect=ok`);
      c.header("set-cookie", sessionCookie(signed, SESSION_TTL_SECONDS), { append: true });
      c.header("set-cookie", clearStateCookie, { append: true });
      return c.body(null, 302);
    } catch (error) {
      log("warn", "oauth callback failed", { error: errorMessage(error) });
      c.header("set-cookie", clearStateCookie, { append: true });
      return c.redirect(`${originOf(c)}/connect?connect=failed`, 302);
    }
  });

  /**
   * The token path, and the fallback for a deployment with no OAuth credentials. The token is
   * verified once, turned into a session, and dropped: it is never written to KV, so a dump of the
   * namespace cannot be replayed against GitHub.
   */
  app.post("/api/auth/token", async (c) => {
    const auth = authOf(c);
    if (auth === null) return c.json({ error: "sign-in is not configured" }, 501);

    const minute = Math.floor(now() / 60_000);
    if (!(await checkRateLimit(c.env.DEDUPE, `auth:token:${minute}`, 30))) {
      return c.json({ error: "too many attempts" }, 429);
    }

    const parsed = tokenBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "expected { token }" }, 400);

    try {
      const identity = await fetchIdentity(parsed.data.token, deps.fetch ?? fetch);
      const sessionId = await createSession(auth, identity, now());
      const signed = await signSessionId(c.env.SESSION_SECRET ?? "", sessionId);
      c.header("set-cookie", sessionCookie(signed, SESSION_TTL_SECONDS));
      return c.json({
        user: { login: identity.login, name: identity.name, avatarUrl: identity.avatarUrl },
        installations: identity.installations,
      });
    } catch (error) {
      const status =
        error instanceof Error && "status" in error ? (error as { status: number }).status : 502;
      log("warn", "token sign-in failed", { status, error: errorMessage(error) });
      return c.json(
        { error: status === 401 ? "GitHub rejected the token" : "could not reach GitHub" },
        status as 401 | 502,
      );
    }
  });

  app.post("/api/auth/logout", async (c) => {
    const auth = authOf(c);
    const raw = parseCookie(c.req.header("cookie"), SESSION_COOKIE);
    if (auth !== null && raw !== null) {
      const sessionId = await readSessionId(c.env.SESSION_SECRET ?? "", raw);
      if (sessionId !== null) await deleteSession(auth, sessionId);
    }
    c.header("set-cookie", clearedCookie());
    return c.json({ ok: true });
  });

  /** The product's home screen: every repository the caller's installations can see, with scores. */
  app.get("/api/me", async (c) => {
    const auth = authOf(c);
    if (auth === null) return c.json({ error: "sign-in is not configured" }, 501);

    const caller = await callerOf(c, auth);
    if (caller === null) return c.json({ error: "not signed in" }, 401);

    const identity = identityFrom(caller.kind === "session" ? caller.session : caller.token);
    // `refresh=1` is the one place that asks GitHub again: the button on the connect page, and the
    // return trip from an install. Everything else takes the copy.
    const fresh = c.req.query("refresh") === "1";
    const installations = await installationsFor(c, identity, fresh ? { fresh: true } : {});
    const all = installations.flatMap((installation) => installation.repositories);

    const view: MeView = {
      user: { login: identity.login, name: identity.name, avatarUrl: identity.avatarUrl },
      app: { slug: appSlug(c.env), installUrl: installUrl(c.env), oauth: oauthConfigured(c.env) },
      installations,
      totals: {
        repositories: all.length,
        scanned: all.filter((repository) => repository.score !== null).length,
        findings: all.reduce((sum, repository) => sum + (repository.findings ?? 0), 0),
      },
    };
    // Never from the browser's cache: a scan that just finished must be visible on the very next
    // read, and the Worker has its own copy of the listing for speed.
    c.header("cache-control", "private, no-store");
    return c.json(view);
  });

  /**
   * The repository a caller is asking about, but only if their own installation covers it. Used by
   * every account-scoped route so there is one place that decides what a person may read.
   */
  async function scopeOf(
    c: Context<{ Bindings: Env }>,
    identity: GithubIdentity,
    owner: string,
    repo: string,
  ): Promise<{ installationId: number; listed: InstallationRepo } | null> {
    const fullName = `${owner}/${repo}`.toLowerCase();
    for (const installation of identity.installations) {
      let listed: InstallationRepo[] = [];
      try {
        listed = await repositoriesOf(c, installation.id);
      } catch {
        continue;
      }
      const match = listed.find((entry) => entry.fullName.toLowerCase() === fullName);
      if (match !== undefined) {
        if (!canAccessPrivateRepository(identity, match.owner, match.isPrivate, installation.account)) {
          return null;
        }
        return { installationId: installation.id, listed: match };
      }
    }
    return null;
  }

  /** Identity of a request, or the response that refuses it. */
  async function subjectOf(
    c: Context<{ Bindings: Env }>,
  ): Promise<{ identity: GithubIdentity } | { refusal: Response }> {
    const auth = authOf(c);
    if (auth === null) return { refusal: c.json({ error: "sign-in is not configured" }, 501) };
    const caller = await callerOf(c, auth);
    if (caller === null) return { refusal: c.json({ error: "not signed in" }, 401) };
    return { identity: identityFrom(caller.kind === "session" ? caller.session : caller.token) };
  }

  /**
   * The stored record for a repository the caller can see, created on first read so a new
   * installation has somewhere to write its first scan.
   */
  async function recordOf(
    c: Context<{ Bindings: Env }>,
    scope: { installationId: number; listed: InstallationRepo },
  ): Promise<RepositoryRecord> {
    const store = storeFor(c.env);
    const existing = await store.findRepository(scope.listed.fullName).catch(() => null);
    if (existing !== null) return existing;

    const meta = await lookupRepo(
      c.env,
      scope.installationId,
      scope.listed.owner,
      scope.listed.name,
    );
    const record = repositoryRecord(
      {
        id: meta.id,
        owner: scope.listed.owner,
        name: scope.listed.name,
        fullName: scope.listed.fullName,
        installationId: scope.installationId,
        repositoryPrivate: meta.private,
      },
      null,
    );
    await store.upsertRepository(record);
    return record;
  }

  /**
   * The report for a repository the caller can see, private or not. The public endpoints stay
   * public-only: this is the door a signed-in person walks through, and it answers for their own
   * installation without making anything else readable.
   */
  app.get("/api/me/repos/:owner/:repo/report", async (c) => {
    const subject = await subjectOf(c);
    if ("refusal" in subject) return subject.refusal;

    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    if (!isSafeName(owner) || !isSafeName(repo)) return c.json({ error: "not found" }, 404);

    const scope = await scopeOf(c, subject.identity, owner, repo);
    if (scope === null) return c.json({ error: "not found" }, 404);

    let record: RepositoryRecord;
    try {
      record = await recordOf(c, scope);
    } catch (error) {
      log("warn", "account report lookup failed", {
        repo: `${owner}/${repo}`,
        error: errorMessage(error),
      });
      return c.json({ error: `could not read ${owner}/${repo}` }, 502);
    }

    const reviews = await storeFor(c.env).listReviews(record.id, REPORT_LIMIT);
    c.header("cache-control", "private, no-store");
    return c.json(reportFor(record, reviews, new Date(now()).toISOString()));
  });

  /** The same summary the public endpoint returns, for a repository only this account can see. */
  app.get("/api/me/repos/:owner/:repo", async (c) => {
    const subject = await subjectOf(c);
    if ("refusal" in subject) return subject.refusal;

    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    if (!isSafeName(owner) || !isSafeName(repo)) return c.json({ error: "not found" }, 404);

    const scope = await scopeOf(c, subject.identity, owner, repo);
    if (scope === null) return c.json({ error: "not found" }, 404);

    let record: RepositoryRecord;
    try {
      record = await recordOf(c, scope);
    } catch (error) {
      log("warn", "account summary lookup failed", {
        repo: `${owner}/${repo}`,
        error: errorMessage(error),
      });
      return c.json({ error: `could not read ${owner}/${repo}` }, 502);
    }

    const reviews = await storeFor(c.env).listReviews(record.id, 30);
    c.header("cache-control", "private, no-store");
    return c.json(summarizeRepository(record, reviews));
  });

  /**
   * Only the score. This is what a running scan is polled with, so it reads two keys and returns:
   * asking "has it landed yet" by listing thirty reviews — or by rebuilding the whole estate — is
   * what made a scan feel slower than the code it was checking.
   */
  app.get("/api/me/repos/:owner/:repo/latest", async (c) => {
    const subject = await subjectOf(c);
    if ("refusal" in subject) return subject.refusal;

    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    if (!isSafeName(owner) || !isSafeName(repo)) return c.json({ error: "not found" }, 404);

    const scope = await scopeOf(c, subject.identity, owner, repo);
    if (scope === null) return c.json({ error: "not found" }, 404);

    const store = storeFor(c.env);
    const record = await store.findRepository(scope.listed.fullName).catch(() => null);
    const review =
      record === null
        ? null
        : ((await store.getLatestScan(record.id).catch(() => null)) ??
          (await store.getLatestReview(record.id).catch(() => null)));

    const status = record === null ? null : await readScanStatus(c.env, record.id);
    const body: RepositoryLatestView = {
      ...viewOf(scope.listed, review),
      scanStatus:
        status === null
          ? null
          : {
              state: status.state,
              message: status.message,
              at: status.at,
              ...(status.runUrl === undefined ? {} : { runUrl: status.runUrl }),
            },
    };

    c.header("cache-control", "private, no-store");
    return c.json(body);
  });

  /**
   * Ask for a whole-repository scan. The one way to get metrics for a repository that has been
   * installed but has not seen a push: no webhook will ever arrive for it otherwise.
   *
   * The installation is resolved from the caller's own installations, never from the request, so a
   * signed-in person can only scan what their App installation already covers.
   */
  app.post("/api/repos/:owner/:repo/scan", async (c) => {
    const auth = authOf(c);
    if (auth === null) return c.json({ error: "sign-in is not configured" }, 501);

    const caller = await callerOf(c, auth);
    if (caller === null) return c.json({ error: "not signed in" }, 401);

    const owner = c.req.param("owner");
    const repo = c.req.param("repo");
    if (!isSafeName(owner) || !isSafeName(repo)) {
      return c.json({ error: "not found" }, 404);
    }
    const identity = identityFrom(caller.kind === "session" ? caller.session : caller.token);

    const minute = Math.floor(now() / 60_000);
    if (!(await checkRateLimit(c.env.DEDUPE, `scan:${identity.login}:${minute}`, 30))) {
      return c.json({ error: "too many scan requests" }, 429);
    }

    const scope = await scopeOf(c, identity, owner, repo);
    if (scope === null) {
      return c.json({ error: `the App is not installed on ${owner}/${repo}` }, 404);
    }
    const installationId = scope.installationId;
    const canonicalOwner = scope.listed.owner;
    const canonicalRepo = scope.listed.name;

    // The installation token is the authority on the repository id and its default branch.
    const store = storeFor(c.env);
    let meta: { id: number; private: boolean; defaultBranch: string };
    try {
      meta = await lookupRepo(c.env, installationId, canonicalOwner, canonicalRepo);
    } catch (error) {
      log("warn", "scan target lookup failed", {
        repo: `${canonicalOwner}/${canonicalRepo}`,
        error: errorMessage(error),
      });
      return c.json({ error: `could not read ${canonicalOwner}/${canonicalRepo}` }, 502);
    }

    // Stored with the installation's own spelling, not the URL's: a scan posted to
    // `/api/repos/jivaansh-yadav/repo-doctor/scan` must not repaint the repository lowercase in
    // every view and every PDF that reads this record.
    await store.upsertRepository({
      id: meta.id,
      owner: canonicalOwner,
      name: canonicalRepo,
      fullName: scope.listed.fullName,
      installationId,
      isPrivate: meta.private,
      isPublic: !meta.private,
    });

    // A scan of the same commit in the last two minutes is already the answer; do not queue again.
    const recent = await store.getLatestScan(meta.id).catch(() => null);
    if (recent !== null && now() - Date.parse(recent.createdAt) < 120_000) {
      return c.json({ queued: false, scannedAt: recent.createdAt, score: recent.score }, 202);
    }

    try {
      await enqueue(c.env, {
        kind: "scan",
        installationId,
        repositoryId: meta.id,
        owner: canonicalOwner,
        repo: canonicalRepo,
        requestedBy: identity.login,
      });
    } catch (error) {
      log("error", "scan enqueue failed", { repo: `${canonicalOwner}/${canonicalRepo}`, error: errorMessage(error) });
      return c.json({ error: "could not queue the scan" }, 503);
    }

    log("info", "scan queued", {
      repo: `${canonicalOwner}/${canonicalRepo}`,
      by: identity.login,
      installation: installationId,
    });
    return c.json({ queued: true, branch: meta.defaultBranch }, 202);
  });

  // ── CLI ──────────────────────────────────────────────────────────────────────────────────────

  app.post("/api/cli/device", async (c) => {
    const auth = authOf(c);
    if (auth === null) return c.json({ error: "sign-in is not configured" }, 501);

    const minute = Math.floor(now() / 60_000);
    if (!(await checkRateLimit(c.env.DEDUPE, `cli:device:${minute}`, 60))) {
      return c.json({ error: "too many attempts" }, 429);
    }
    return c.json(await startDevice(auth, `${originOf(c)}/cli`, now()));
  });

  app.post("/api/cli/device/poll", async (c) => {
    const auth = authOf(c);
    if (auth === null) return c.json({ error: "sign-in is not configured" }, 501);

    const parsed = pollBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "expected { deviceCode }" }, 400);
    return c.json(await pollDevice(auth, parsed.data.deviceCode));
  });

  /** Where a signed-in browser turns a code shown by a terminal into a token on that machine. */
  app.post("/api/cli/approve", async (c) => {
    const auth = authOf(c);
    if (auth === null) return c.json({ error: "sign-in is not configured" }, 501);

    const caller = await callerOf(c, auth);
    if (caller === null) return c.json({ error: "not signed in" }, 401);
    // Approval is a human act in a browser. A bearer token approving another device code would let a
    // leaked machine credential mint replacements for itself, so the session is required.
    if (caller.kind !== "session") return c.json({ error: "approve from a browser" }, 403);

    const parsed = approveBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "expected { userCode }" }, 400);
    const label = parsed.data.label?.trim() || "cli";

    const identity = identityFrom(caller.session);
    const result = await approveDevice(auth, parsed.data.userCode, identity, label, now());
    if (!result.ok) return c.json({ error: "that code has expired" }, 404);
    return c.json({ ok: true, login: result.login, installations: identity.installations });
  });

  app.get("/api/cli/whoami", async (c) => {
    const auth = authOf(c);
    if (auth === null) return c.json({ error: "sign-in is not configured" }, 501);

    const caller = await callerOf(c, auth);
    if (caller === null) return c.json({ error: "not signed in" }, 401);

    const identity = identityFrom(caller.kind === "session" ? caller.session : caller.token);
    return c.json({
      login: identity.login,
      avatarUrl: identity.avatarUrl,
      installations: identity.installations,
      token:
        caller.kind === "token"
          ? { label: caller.token.label, createdAt: caller.token.createdAt }
          : null,
    });
  });

  /** The terminal's version of `/api/me`: the same merge without a browser. */
  app.get("/api/cli/repos", async (c) => {
    const auth = authOf(c);
    if (auth === null) return c.json({ error: "sign-in is not configured" }, 501);

    const caller = await callerOf(c, auth);
    if (caller === null) return c.json({ error: "not signed in" }, 401);

    const identity = identityFrom(caller.kind === "session" ? caller.session : caller.token);
    return c.json({ login: identity.login, installations: await installationsFor(c, identity) });
  });

  app.post("/api/cli/logout", async (c) => {
    const auth = authOf(c);
    if (auth === null) return c.json({ error: "sign-in is not configured" }, 501);

    const bearer = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (bearer === "") return c.json({ error: "expected a bearer token" }, 401);
    await revokeCliToken(auth, bearer);
    return c.json({ ok: true });
  });
}

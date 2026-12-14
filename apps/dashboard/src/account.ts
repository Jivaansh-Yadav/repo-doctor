/**
 * The browser's half of the account: one hook, three states.
 *
 * `unknown` (still asking) → `anonymous` (no session) → `connected` (a session, with or without an
 * installation). Everything the shell needs to draw a CTA comes from here, so a page never has to
 * guess whether "Sign in" or "Install" is the next step.
 */

import { useCallback, useEffect, useRef, useState } from "react";

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

export interface RepoRow {
  fullName: string;
  owner: string;
  name: string;
  isPrivate: boolean;
  score: number | null;
  counts: Record<"critical" | "high" | "medium" | "low" | "info", number> | null;
  findings: number | null;
  conclusion: "success" | "failure" | "neutral" | null;
  pass: string | null;
  scannedAt: string | null;
  /** GitHub Actions run URL carrying the scan log, when the scan ran in Actions. */
  runUrl?: string;
  /**
   * Why the last scan produced nothing, or why it covered only part of the tree. Present on
   * `/latest`, which is what the scan button polls; the estate listing does not carry it.
   */
  scanStatus?: { state: "failed" | "partial"; message: string; at: string; runUrl?: string } | null;
}

export interface Installation {
  id: number;
  account: string;
  type: string;
  repositories: RepoRow[];
}

export interface Me {
  user: { login: string; name: string | null; avatarUrl: string };
  app: { slug: string; installUrl: string; oauth: boolean };
  installations: Installation[];
  totals: { repositories: number; scanned: number; findings: number };
}

export interface AuthConfig {
  oauth: boolean;
  /** False when the server has no sign-in backend configured, avoiding unnecessary /api/me calls. */
  enabled?: boolean;
  appSlug: string;
  installUrl: string;
}

export type AccountState =
  | { status: "unknown" }
  | { status: "anonymous"; config: AuthConfig | null; error: string | null }
  | { status: "connected"; me: Me };

async function jsonOf<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    credentials: "same-origin",
    ...init,
    headers: { accept: "application/json", ...(init?.body ? { "content-type": "application/json" } : {}), ...init?.headers },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function fetchAuthConfig(): Promise<AuthConfig> {
  return jsonOf<AuthConfig>("/api/auth/config");
}

/**
 * Fetch the account and normalise it. A Worker that predates a field, or a proxy that answers with
 * something else entirely, must not be able to blank the dashboard: missing collections become
 * empty ones and the page renders as "signed in, nothing installed yet".
 *
 * `fresh` bypasses the Worker's cached installation listing. It is only worth asking for when the
 * answer may have changed while this tab was away — an install, or a button that says "check again".
 */
export async function fetchMe(options: { fresh?: boolean } = {}): Promise<Me | null> {
  const query = options.fresh === true ? "?refresh=1" : "";
  const response = await fetch(`${BASE}/api/me${query}`, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  if (response.status === 401 || response.status === 501) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = (await response.json()) as Partial<Me> | null;
  if (!body || typeof body.user?.login !== "string") throw new Error("that is not an account payload");
  const installations = Array.isArray(body.installations) ? body.installations : [];
  return {
    user: body.user,
    app: body.app ?? { slug: "", installUrl: "", oauth: false },
    installations: installations.map((installation) => ({
      ...installation,
      repositories: Array.isArray(installation.repositories) ? installation.repositories : [],
    })),
    totals: body.totals ?? {
      repositories: 0,
      scanned: 0,
      findings: 0,
    },
  };
}

export async function signInWithToken(token: string): Promise<Me> {
  await jsonOf("/api/auth/token", { method: "POST", body: JSON.stringify({ token }) });
  const me = await fetchMe();
  if (me === null) throw new Error("the session did not stick");
  return me;
}

export async function signOut(): Promise<void> {
  await jsonOf("/api/auth/logout", { method: "POST" });
}

export interface ScanRequest {
  queued: boolean;
  branch?: string;
  /** Present when the Worker already had a scan from the last couple of minutes. */
  scannedAt?: string;
  score?: number;
}

/**
 * Ask for a whole-repository scan. The one action that fills in a repository the App is installed on
 * but that has not been pushed to since: no webhook is coming for it, so the dashboard has to be
 * able to say "look now" rather than wait.
 */
export async function requestScan(fullName: string): Promise<ScanRequest> {
  const [owner, repo] = fullName.split("/");
  if (!owner || !repo) throw new Error("a repository has an owner and a name");
  return jsonOf<ScanRequest>(
    `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/scan`,
    { method: "POST" },
  );
}

export async function approveCode(userCode: string, label: string): Promise<{ login: string }> {
  return jsonOf<{ login: string }>("/api/cli/approve", {
    method: "POST",
    body: JSON.stringify({ userCode, label }),
  });
}

/** Where "Sign in with GitHub" goes: the Worker starts the exchange and comes back to the app. */
export function signInUrl(next = "/connect"): string {
  return `${BASE}/api/auth/login?next=${encodeURIComponent(next)}`;
}

/** Just the score of one repository, which is all a running scan needs to check. */
export async function fetchLatest(fullName: string): Promise<RepoRow | null> {
  const [owner, repo] = fullName.split("/");
  if (!owner || !repo) throw new Error("a repository has an owner and a name");
  return jsonOf<RepoRow>(
    `/api/me/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/latest`,
  );
}

/**
 * Ask for a scan and wait for the score to appear. The dashboard shows what the Worker has stored,
 * so "done" means the repository came back with a score, never that a job was accepted.
 *
 * The poll is one repository, not the whole estate: `/api/me` rebuilds every row for every
 * installation, and asking it twenty times to watch one score is why the button felt slow.
 */
export type ScanOutcome =
  | { state: "scored"; message: null }
  | { state: "partial"; message: string }
  | { state: "failed"; message: string }
  | { state: "timeout"; message: string };

/**
 * Ask for a scan and wait for *a new pass*, not for "there is a score".
 *
 * The earlier version returned as soon as the repository had any score at all, so on a repository
 * that had ever been scanned the button reported success immediately and showed the old number.
 * The poll therefore watches `scannedAt` move past the value read before the request, and treats a
 * recorded failure as an answer too — waiting twenty polls for a job that has already died is how a
 * broken scan looked like a slow one.
 */
export async function scanAndWait(
  fullName: string,
  options: { attempts?: number; intervalMs?: number } = {},
): Promise<ScanOutcome> {
  const before = await fetchLatest(fullName).catch(() => null);
  const startedAt = Date.now();
  const accepted = await requestScan(fullName);
  if (!accepted.queued && typeof accepted.score === "number") {
    return { state: "scored", message: null };
  }

  const attempts = options.attempts ?? 40;
  const intervalMs = options.intervalMs ?? 3000;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    const latest = await fetchLatest(fullName).catch(() => null);
    if (latest === null) continue;

    const status = latest.scanStatus ?? null;
    const fresh = status !== null && Date.parse(status.at) >= startedAt - 2_000;
    if (fresh && status.state === "failed") {
      return { state: "failed", message: status.message };
    }

    if (latest.scannedAt !== null && latest.scannedAt !== (before?.scannedAt ?? null)) {
      if (fresh && status.state === "partial") return { state: "partial", message: status.message };
      return { state: "scored", message: null };
    }
  }
  return { state: "timeout", message: "the scan did not finish in time" };
}

export interface Account {
  state: AccountState;
  /** `fresh` asks the Worker to re-read the installation from GitHub instead of its copy. */
  refresh: (options?: { fresh?: boolean }) => Promise<void>;
  signIn: (token: string) => Promise<void>;
  signOutNow: () => Promise<void>;
}

/** How often a tab that comes back to the foreground may re-read the account. */
const FOCUS_REFRESH_MS = 10_000;

/**
 * The Worker keeps its own copy of the installation's repository list, and an install is the one
 * moment that copy is certainly wrong: the user comes back from github.com having just granted
 * repositories it has never seen.
 */
function installedJustNow(): boolean {
  return new URLSearchParams(window.location.search).get("connect") === "ok";
}

export function useAccount(): Account {
  const [state, setState] = useState<AccountState>({ status: "unknown" });
  const mounted = useRef(true);
  const lastRefresh = useRef(0);

  const refresh = useCallback(async (options: { fresh?: boolean } = {}) => {
    lastRefresh.current = Date.now();
    try {
      const config = await fetchAuthConfig().catch(() => null);
      const me = config?.enabled === false ? null : await fetchMe(options).catch(() => null);
      if (!mounted.current) return;
      setState(
        me === null
          ? { status: "anonymous", config, error: null }
          : { status: "connected", me },
      );
    } catch {
      // A Worker that is not deployed yet is not an error the reader can act on: the public
      // directory still works, so the shell stays usable and simply offers no account.
      if (mounted.current) setState({ status: "anonymous", config: null, error: "could not reach the API" });
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh(installedJustNow() ? { fresh: true } : {});
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  /**
   * The install happens on github.com, in another tab, and this one never hears about it. Coming
   * back to the tab is the signal that something may have changed, so the account is re-read then —
   * cheaply, from the Worker's copy, unless the return address says an install just finished.
   */
  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - lastRefresh.current < FOCUS_REFRESH_MS) return;
      void refresh(installedJustNow() ? { fresh: true } : {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const signIn = useCallback(
    async (token: string) => {
      const me = await signInWithToken(token);
      setState({ status: "connected", me });
    },
    [],
  );

  const signOutNow = useCallback(async () => {
    await signOut().catch(() => undefined);
    setState((current) =>
      current.status === "connected"
        ? {
            status: "anonymous",
            config: { oauth: current.me.app.oauth, appSlug: current.me.app.slug, installUrl: current.me.app.installUrl },
            error: null,
          }
        : current,
    );
  }, []);

  return { state, refresh, signIn, signOutNow };
}

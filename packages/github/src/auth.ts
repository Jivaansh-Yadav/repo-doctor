/**
 * GitHub App authentication. Installation tokens live one hour; we keep them in memory and refresh
 * five minutes early so a long queue batch never uses an expired token.
 */

import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "octokit";
import { normalizePrivateKey } from "./pkcs8.js";
import type { GhClient } from "./types.js";

export interface AppSetup {
  appId: string;
  privateKey: string;
}

interface CachedInstallation {
  client: Octokit;
  token: string;
  expiresAt: number;
}

const TOKEN_SAFETY_WINDOW_MS = 5 * 60 * 1000;
const cache = new Map<number, CachedInstallation>();

/** A hung connection must not hold a review open until the job's own timeout: every GitHub call
 *  gets a deadline unless the caller passed a signal. */
export const GITHUB_REQUEST_TIMEOUT_MS = 15_000;

/** Wrap any fetch so requests without a signal abort at `timeoutMs`. */
export function withTimeout(fetchImpl: typeof fetch, timeoutMs: number): typeof fetch {
  return (input, init) => {
    if (init?.signal) return fetchImpl(input, init);
    return fetchImpl(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  };
}

export interface OctokitOptions {
  /** Injected for tests; defaults to a `fetch` that aborts after `timeoutMs`. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** One place that decides how repo-doctor talks to GitHub. */
export function createOctokitClientFrom(auth: string, options: OctokitOptions = {}): Octokit {
  const fetchImpl = options.fetch ?? withTimeout(fetch, options.timeoutMs ?? GITHUB_REQUEST_TIMEOUT_MS);
  return new Octokit({ auth, request: { fetch: fetchImpl } });
}

/** Octokit throws on non-2xx; the helpers prefer to inspect the status themselves. */
export function createOctokitClient(octokit: Octokit): GhClient {
  return {
    async request<T>(route: string, params?: Record<string, unknown>) {
      type RawRequest = (
        route: string,
        params?: Record<string, unknown>,
      ) => Promise<{ status: number; data: unknown; headers: Record<string, string> }>;

      try {
        const response = await (octokit.request as unknown as RawRequest)(route, params);
        return { status: response.status, data: response.data as T, headers: response.headers ?? {} };
      } catch (error) {
        const failure = error as {
          status?: number;
          response?: { data?: unknown; headers?: Record<string, string> };
        };
        if (typeof failure.status !== "number") throw error;
        return {
          status: failure.status,
          data: (failure.response?.data ?? null) as T,
          headers: failure.response?.headers ?? {},
        };
      }
    },
  };
}

/**
 * Mint (or reuse) an installation token.
 *
 * The same cache as the client, because the two are one credential: a caller that needs to talk to a
 * GitHub host `octokit` does not route through (`codeload`, for a repository archive) should not pay
 * for a second token, and must not get one that has already expired.
 */
export async function getInstallationToken(
  setup: AppSetup,
  installationId: number,
  now: number = Date.now(),
): Promise<string> {
  const cached = cache.get(installationId);
  if (cached && cached.expiresAt - TOKEN_SAFETY_WINDOW_MS > now) return cached.token;
  await getInstallationOctokit(setup, installationId, now);
  const minted = cache.get(installationId);
  if (minted === undefined) throw new Error(`GitHub App auth for installation ${installationId} returned no token`);
  return minted.token;
}

/** Mint (or reuse) an installation-scoped Octokit client. */
export async function getInstallationOctokit(
  setup: AppSetup,
  installationId: number,
  now: number = Date.now(),
): Promise<Octokit> {
  const cached = cache.get(installationId);
  if (cached && cached.expiresAt - TOKEN_SAFETY_WINDOW_MS > now) return cached.client;

  const auth = createAppAuth({
    appId: setup.appId,
    privateKey: normalizePrivateKey(setup.privateKey),
  });
  const authentication = await auth({ type: "installation", installationId });
  if (!("token" in authentication) || !authentication.token) {
    throw new Error(`GitHub App auth for installation ${installationId} returned no token`);
  }

  const expiresAt = new Date(authentication.expiresAt).getTime();
  const client = createOctokitClientFrom(authentication.token);
  cache.set(installationId, { client, token: authentication.token, expiresAt });
  return client;
}

/** Mint a short-lived App JWT Octokit client for app-level endpoints (e.g. listing installations). */
export async function getAppOctokit(setup: AppSetup): Promise<Octokit> {
  const auth = createAppAuth({
    appId: setup.appId,
    privateKey: normalizePrivateKey(setup.privateKey),
  });
  const authentication = await auth({ type: "app" });
  if (!("token" in authentication) || !authentication.token) {
    throw new Error("GitHub App JWT authentication returned no token");
  }
  return createOctokitClientFrom(authentication.token);
}

/** Test helper: forget cached tokens. */
export function clearInstallationCache(): void {
  cache.clear();
}

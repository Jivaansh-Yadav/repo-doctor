/**
 * The installation's repository list, kept in KV.
 *
 * `GET /installation/repositories` is the slowest call in the account surface — measured at
 * 0.4–1.0 s from a Worker, against 5–15 ms for a KV read — and it used to sit in front of every
 * dashboard load, every report open and every poll while a scan was running. What it returns
 * changes only when someone edits the installation, which GitHub tells the App about by webhook, so
 * the Worker keeps the answer and hands it back instead of asking again.
 *
 * Two windows, not one:
 *
 *   fresh     the KV copy is younger than `LISTING_FRESH_MS` — answer it, no GitHub call at all
 *   stale     the copy is older — answer it, then replace it after the response has gone out
 *   missing   nothing stored — ask GitHub, because there is nothing to serve
 *
 * A listing that cannot be refreshed is not allowed to blank a dashboard: the stale copy is served
 * and the failure is the caller's to log.
 */

export interface InstallationRepo {
  owner: string;
  name: string;
  fullName: string;
  isPrivate: boolean;
}

export interface Listing {
  /** When this copy was read from GitHub, in epoch milliseconds. */
  at: number;
  repositories: InstallationRepo[];
}

/** How long a copy is trusted without asking GitHub again. */
export const LISTING_FRESH_MS = 10 * 60_000;

/** How long a copy is kept at all. Long enough that a quiet week still opens instantly. */
export const LISTING_TTL_SECONDS = 24 * 60 * 60;

export function listingKey(installationId: number): string {
  return `repos:${installationId}`;
}

function isRepo(value: unknown): value is InstallationRepo {
  if (typeof value !== "object" || value === null) return false;
  const repo = value as Partial<InstallationRepo>;
  return (
    typeof repo.owner === "string" &&
    typeof repo.name === "string" &&
    typeof repo.fullName === "string" &&
    typeof repo.isPrivate === "boolean"
  );
}

export async function readListing(auth: KVNamespace, installationId: number): Promise<Listing | null> {
  const raw = await auth.get(listingKey(installationId)).catch(() => null);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Listing> | null;
    if (parsed === null || typeof parsed.at !== "number" || !Array.isArray(parsed.repositories)) return null;
    // A copy written by an older build is read field by field rather than rejected: one odd row
    // must not cost the whole list.
    return { at: parsed.at, repositories: parsed.repositories.filter(isRepo) };
  } catch {
    return null;
  }
}

export async function writeListing(
  auth: KVNamespace,
  installationId: number,
  repositories: InstallationRepo[],
  at: number,
): Promise<void> {
  const value: Listing = { at, repositories };
  await auth
    .put(listingKey(installationId), JSON.stringify(value), { expirationTtl: LISTING_TTL_SECONDS })
    .catch(() => undefined);
}

/** Drop the copy: an installation edited, suspended or removed never wants to be served again. */
export async function forgetListing(auth: KVNamespace, installationId: number): Promise<void> {
  await auth.delete(listingKey(installationId)).catch(() => undefined);
}

export interface ListingRequest {
  /** `AUTH`, or null on a deployment with no KV — then every call goes to GitHub. */
  auth: KVNamespace | null;
  installationId: number;
  list: () => Promise<InstallationRepo[]>;
  now: () => number;
  /** Bypass the copy and rewrite it. Used by "Check again" and after an install. */
  fresh?: boolean;
  /** Where a background refresh goes: `waitUntil` in a Worker, an await in a test. */
  background?: (work: Promise<unknown>) => void;
}

function float(work: Promise<unknown>): void {
  void work;
}

export async function cachedRepositories(request: ListingRequest): Promise<InstallationRepo[]> {
  const { auth, installationId, list, now } = request;
  if (auth === null) return list();

  const stored = await readListing(auth, installationId);

  if (stored !== null && request.fresh !== true) {
    if (now() - stored.at < LISTING_FRESH_MS) return stored.repositories;
    const refresh = list()
      .then((repositories) => writeListing(auth, installationId, repositories, now()))
      .catch(() => undefined);
    (request.background ?? float)(refresh);
    return stored.repositories;
  }

  try {
    const repositories = await list();
    await writeListing(auth, installationId, repositories, now());
    return repositories;
  } catch (error) {
    // Refreshing is allowed to fail; being unable to show a repository that exists is not.
    if (stored !== null) return stored.repositories;
    throw error;
  }
}

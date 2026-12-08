/**
 * Who is asking.
 *
 * Three surfaces share one identity: the dashboard (a session cookie), the CLI (a bearer token
 * minted by an approval in the dashboard), and the GitHub App (installation tokens, which prove a
 * repository, not a person). All three converge on {@link GithubIdentity}, so a repository the App
 * can see and a repository the CLI can name are the same row in the same list.
 *
 * Nothing here stores a GitHub credential. A user token is exchanged for an identity, the identity
 * is written to KV, and the token is dropped at the end of the request that carried it — the same
 * promise the dashboard has always made, now extending to the CLI.
 */

import type { Env } from "./env.js";

export const SESSION_COOKIE = "rd_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
export const DEVICE_TTL_SECONDS = 600;
export const DEVICE_INTERVAL_SECONDS = 5;
/** A CLI token is a long-lived thing on a developer machine; it is revocable, not short-lived. */
export const CLI_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 180;

const GITHUB_API = "https://api.github.com";
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ"; // no vowels, no 0/O/1/I: reads clean in a terminal

export interface InstallationSummary {
  id: number;
  account: string;
  type: string;
}

export interface GithubIdentity {
  login: string;
  githubId: number;
  name: string | null;
  avatarUrl: string;
  installations: InstallationSummary[];
}

export interface Session {
  login: string;
  githubId: number;
  name: string | null;
  avatarUrl: string;
  installations: InstallationSummary[];
  createdAt: number;
}

export interface CliToken {
  login: string;
  installations: InstallationSummary[];
  label: string;
  createdAt: number;
}

export interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type DevicePoll =
  | { status: "pending" }
  | { status: "expired" }
  | { status: "approved"; token: string; login: string };

// ── small primitives ────────────────────────────────────────────────────────────────────────────

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(bytes = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** `BCDF-GHJK`: two groups of four, from an alphabet with no character that a font can confuse. */
export function makeUserCode(): string {
  const raw = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...raw].map((byte) => USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

/** Accepts `bcdfghjk` or `BCDF-GHJK` or `bcdf ghjk`: a person may retype it any of those ways. */
export function normaliseUserCode(input: string): string | null {
  const cleaned = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (cleaned.length !== 8) return null;
  if ([...cleaned].some((char) => !USER_CODE_ALPHABET.includes(char))) return null;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

// ── cookie signing ──────────────────────────────────────────────────────────────────────────────

async function hmac(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value))));
}

/** Constant-time compare over equal-length strings; lengths differ only for junk input. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

export async function signSessionId(secret: string, sessionId: string): Promise<string> {
  return `${sessionId}.${await hmac(secret, sessionId)}`;
}

export async function readSessionId(secret: string, value: string): Promise<string | null> {
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const sessionId = value.slice(0, dot);
  const signature = value.slice(dot + 1);
  if (sessionId === "" || signature === "") return null;
  return safeEqual(await hmac(secret, sessionId), signature) ? sessionId : null;
}

export function parseCookie(header: string | undefined, name: string): string | null {
  if (header === undefined) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

// ── GitHub identity ─────────────────────────────────────────────────────────────────────────────

interface GithubUser {
  login?: string;
  id?: number;
  name?: string | null;
  avatar_url?: string;
}

interface GithubInstallations {
  total_count?: number;
  installations?: Array<{
    id?: number;
    account?: { login?: string; type?: string };
  }>;
}

export class IdentityError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * Turn a user token into an identity. The token may come from the App's OAuth exchange or from a
 * personal token pasted once on the approval screen; both are read the same way and neither is kept.
 */
export async function fetchIdentity(token: string, fetchImpl: typeof fetch = fetch): Promise<GithubIdentity> {
  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "user-agent": "repo-doctor",
  };

  const userResponse = await fetchImpl(`${GITHUB_API}/user`, { headers });
  if (userResponse.status === 401) throw new IdentityError("GitHub rejected the token", 401);
  if (!userResponse.ok) throw new IdentityError(`GitHub answered ${userResponse.status}`, 502);
  const user = (await userResponse.json()) as GithubUser;
  if (typeof user.login !== "string" || typeof user.id !== "number") {
    throw new IdentityError("GitHub returned no user", 502);
  }

  // A token without `read:org` still lists personal installations; a 403 here must not fail the
  // sign-in, it must only mean "we cannot enumerate installations for you yet".
  let installations: InstallationSummary[] = [];
  const installationsResponse = await fetchImpl(`${GITHUB_API}/user/installations?per_page=100`, { headers });
  if (installationsResponse.ok) {
    const body = (await installationsResponse.json()) as GithubInstallations;
    installations = (body.installations ?? [])
      .filter((entry) => typeof entry.id === "number" && typeof entry.account?.login === "string")
      .map((entry) => ({ id: entry.id as number, account: entry.account!.login as string, type: entry.account?.type ?? "User" }));
  }

  return {
    login: user.login,
    githubId: user.id,
    name: user.name ?? null,
    avatarUrl: user.avatar_url ?? `https://github.com/${user.login}.png`,
    installations,
  };
}

// ── sessions (dashboard) ───────────────────────────────────────────────────────────────────────

function sessionKey(sessionId: string): string {
  return `auth:session:${sessionId}`;
}

export async function createSession(auth: KVNamespace, identity: GithubIdentity, now = Date.now()): Promise<string> {
  const sessionId = randomToken();
  const session: Session = { ...identity, createdAt: now };
  await auth.put(sessionKey(sessionId), JSON.stringify(session), { expirationTtl: SESSION_TTL_SECONDS });
  return sessionId;
}

export async function readSession(auth: KVNamespace, sessionId: string): Promise<Session | null> {
  const raw = await auth.get(sessionKey(sessionId));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Session;
    if (typeof parsed.login !== "string" || !Array.isArray(parsed.installations)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function deleteSession(auth: KVNamespace, sessionId: string): Promise<void> {
  await auth.delete(sessionKey(sessionId));
}

/** Refresh the installation list on a session: an install that happened after sign-in must land. */
export async function updateSessionInstallations(
  auth: KVNamespace,
  sessionId: string,
  session: Session,
  installations: InstallationSummary[],
): Promise<void> {
  await auth.put(sessionKey(sessionId), JSON.stringify({ ...session, installations }), {
    expirationTtl: SESSION_TTL_SECONDS,
  });
}

// ── CLI tokens ──────────────────────────────────────────────────────────────────────────────────

function tokenKey(digest: string): string {
  return `auth:token:${digest}`;
}

/** The token itself is never written down: KV holds the digest, so a dump of the namespace is inert. */
export async function mintCliToken(
  auth: KVNamespace,
  identity: GithubIdentity,
  label: string,
  now = Date.now(),
): Promise<string> {
  const token = `rd_${randomToken(24)}`;
  const record: CliToken = {
    login: identity.login,
    installations: identity.installations,
    label,
    createdAt: now,
  };
  await auth.put(tokenKey(await sha256(token)), JSON.stringify(record), { expirationTtl: CLI_TOKEN_TTL_SECONDS });
  return token;
}

export async function readCliToken(auth: KVNamespace, token: string): Promise<CliToken | null> {
  if (!token.startsWith("rd_")) return null;
  const raw = await auth.get(tokenKey(await sha256(token)));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as CliToken;
    return typeof parsed.login === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export async function revokeCliToken(auth: KVNamespace, token: string): Promise<void> {
  await auth.delete(tokenKey(await sha256(token)));
}

// ── device flow (CLI login) ────────────────────────────────────────────────────────────────────

interface DeviceRecord {
  userCode: string;
  deviceDigest: string;
  status: "pending" | "approved";
  token: string | null;
  label: string;
  createdAt: number;
}

function deviceKey(digest: string): string {
  return `auth:device:${digest}`;
}

function userCodeKey(userCode: string): string {
  return `auth:usercode:${userCode}`;
}

export async function startDevice(auth: KVNamespace, verificationUri: string, now = Date.now()): Promise<DeviceStart> {
  const deviceCode = randomToken(24);
  const digest = await sha256(deviceCode);
  const userCode = makeUserCode();
  const record: DeviceRecord = {
    userCode,
    deviceDigest: digest,
    status: "pending",
    token: null,
    label: "cli",
    createdAt: now,
  };
  await auth.put(deviceKey(digest), JSON.stringify(record), { expirationTtl: DEVICE_TTL_SECONDS });
  await auth.put(userCodeKey(userCode), digest, { expirationTtl: DEVICE_TTL_SECONDS });
  return {
    deviceCode,
    userCode,
    verificationUri,
    expiresIn: DEVICE_TTL_SECONDS,
    interval: DEVICE_INTERVAL_SECONDS,
  };
}

export type ApproveResult =
  | { ok: true; login: string }
  | { ok: false; reason: "unknown" | "expired" };

/**
 * Approve a pending device code. The caller must already be signed in: this is the moment a browser
 * session becomes a machine credential, so it is the only place a CLI token is minted from a person.
 */
export async function approveDevice(
  auth: KVNamespace,
  rawUserCode: string,
  identity: GithubIdentity,
  label: string,
  now = Date.now(),
): Promise<ApproveResult> {
  const userCode = normaliseUserCode(rawUserCode);
  if (userCode === null) return { ok: false, reason: "unknown" };

  const digest = await auth.get(userCodeKey(userCode));
  if (digest === null) return { ok: false, reason: "expired" };

  const raw = await auth.get(deviceKey(digest));
  if (raw === null) return { ok: false, reason: "expired" };

  const record = JSON.parse(raw) as DeviceRecord;
  if (record.status === "approved" && record.token !== null) return { ok: true, login: identity.login };

  const token = await mintCliToken(auth, identity, label, now);
  const approved: DeviceRecord = { ...record, status: "approved", token, label };
  await auth.put(deviceKey(digest), JSON.stringify(approved), { expirationTtl: DEVICE_TTL_SECONDS });
  return { ok: true, login: identity.login };
}

export async function pollDevice(auth: KVNamespace, deviceCode: string): Promise<DevicePoll> {
  const digest = await sha256(deviceCode);
  const raw = await auth.get(deviceKey(digest));
  if (raw === null) return { status: "expired" };

  const record = JSON.parse(raw) as DeviceRecord;
  if (record.status !== "approved" || record.token === null) return { status: "pending" };

  // One read is enough to collect the token, and the pending state is useless afterwards: the CLI
  // either redeems or it asks for a new code. Clearing the record keeps a stolen device code short.
  await auth.delete(deviceKey(digest));
  await auth.delete(userCodeKey(record.userCode));

  const issued = await readCliToken(auth, record.token);
  return { status: "approved", token: record.token, login: issued?.login ?? "" };
}

// ── installations (webhook-maintained cache) ──────────────────────────────────────────────────

export interface InstallationRecord {
  id: number;
  account: string;
  type: string;
  repositories: Array<{ fullName: string; isPrivate: boolean }>;
  updatedAt: number;
}

function installationKey(id: number): string {
  return `install:${id}`;
}

export async function saveInstallation(auth: KVNamespace, record: InstallationRecord): Promise<void> {
  await auth.put(installationKey(record.id), JSON.stringify(record));
}

export async function readInstallation(auth: KVNamespace, id: number): Promise<InstallationRecord | null> {
  const raw = await auth.get(installationKey(id));
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as InstallationRecord;
  } catch {
    return null;
  }
}

/** Which sessions and tokens can see an installation: used by `/api/me` to order repositories. */
export function sessionSeesInstallation(session: Session, installationId: number): boolean {
  return session.installations.some((installation) => installation.id === installationId);
}

// ── OAuth (App user authorisation) ────────────────────────────────────────────────────────────

export function oauthConfigured(env: Env): boolean {
  return (env.GITHUB_CLIENT_ID ?? "") !== "" && (env.GITHUB_CLIENT_SECRET ?? "") !== "";
}

export function appSlug(env: Env): string {
  return env.GITHUB_APP_SLUG ?? "repo-doctor-app";
}

export function installUrl(env: Env): string {
  return `https://github.com/apps/${appSlug(env)}/installations/new`;
}

export function authorizeUrl(env: Env, redirectUri: string, state: string): string {
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", env.GITHUB_CLIENT_ID ?? "");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  return url.toString();
}

export async function exchangeCode(
  env: Env,
  code: string,
  redirectUri: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const response = await fetchImpl("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "repo-doctor" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID ?? "",
      client_secret: env.GITHUB_CLIENT_SECRET ?? "",
      code,
      redirect_uri: redirectUri,
    }),
  });
  if (!response.ok) throw new IdentityError(`GitHub answered ${response.status}`, 502);
  const body = (await response.json()) as { access_token?: string; error?: string };
  if (typeof body.access_token !== "string" || body.access_token === "") {
    throw new IdentityError(body.error ?? "no access token", 401);
  }
  return body.access_token;
}

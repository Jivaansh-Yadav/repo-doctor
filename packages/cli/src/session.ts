/**
 * Where the CLI keeps its identity, and how it talks to the Worker.
 *
 * The token lives in a file only this user can read (`0600`), next to nothing else: no repository
 * path, no token in the environment, so `git commit` cannot pick it up and `ps` cannot show it. The
 * file is the whole session, which makes `logout` a delete and makes "am I signed in?" a read.
 */

import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Io } from "./io.js";

export const DEFAULT_API = "https://repo-doctor.jivaanshyadav.workers.dev";

export interface Credentials {
  /** Which deployment issued the token: a token is worthless against another origin. */
  api: string;
  token: string;
  login: string;
  createdAt: string;
}

export function apiBase(io: Io): string {
  const configured = io.env.REPO_DOCTOR_API ?? "";
  return (configured === "" ? DEFAULT_API : configured).replace(/\/+$/, "");
}

/**
 * The dashboard page for one repository's report. The site and the API share an origin, so the base
 * the CLI already talks to is also the place a printed link must point at — a link to localhost or to
 * a hard-coded production host would be wrong for anyone self-hosting.
 */
export function reportUrlFor(base: string, owner: string, repo: string): string {
  return `${base.replace(/\/+$/, "")}/r/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

export function credentialsPath(io: Io): string {
  const configured = io.env.REPO_DOCTOR_CONFIG ?? "";
  if (configured !== "") return configured;
  const xdg = io.env.XDG_CONFIG_HOME ?? "";
  const root = xdg === "" ? join(homedir(), ".config") : xdg;
  return join(root, "repo-doctor", "credentials.json");
}

export async function readCredentials(io: Io): Promise<Credentials | null> {
  try {
    const raw = await readFile(credentialsPath(io), "utf8");
    const parsed = JSON.parse(raw) as Partial<Credentials>;
    if (typeof parsed.token !== "string" || typeof parsed.api !== "string") return null;
    return {
      api: parsed.api,
      token: parsed.token,
      login: typeof parsed.login === "string" ? parsed.login : "",
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
    };
  } catch {
    return null;
  }
}

export async function writeCredentials(io: Io, credentials: Credentials): Promise<void> {
  const path = credentialsPath(io);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  // `writeFile`'s mode only applies to a new file; an existing one keeps its permissions.
  await chmod(path, 0o600);
}

export async function clearCredentials(io: Io): Promise<boolean> {
  try {
    await rm(credentialsPath(io));
    return true;
  } catch {
    return false;
  }
}

export class ApiFailure extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * One request shape for every call: JSON in, JSON out, and a failure that carries the status so a
 * command can distinguish "you are not signed in" (fix: login) from "the service is down" (retry).
 */
export async function apiJson<T>(
  base: string,
  path: string,
  options: { method?: "GET" | "POST"; token?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.token !== undefined && options.token !== "") headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";

  const response = await fetch(`${base}${path}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text === "" ? null : JSON.parse(text);
  } catch {
    throw new ApiFailure(`${base}${path} did not answer JSON`, 502);
  }

  if (!response.ok) {
    const message =
      parsed !== null && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string"
        ? parsed.error
        : `HTTP ${response.status}`;
    throw new ApiFailure(message, response.status);
  }
  return parsed as T;
}

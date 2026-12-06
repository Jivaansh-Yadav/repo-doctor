/**
 * The Supabase scan. Migrations are read as statements, not as lines: an RLS policy and the table
 * it protects are usually a dozen lines apart, and `create table` inside a comment is not a table.
 */

import type { AddedLine, RuleContext } from "@repo-doctor/core";
import {
  isIgnored,
  maskSql,
  parseTableName,
  splitSql,
  SQL_PATTERNS,
  type TableName,
} from "@repo-doctor/core";
import { isLocalInfrastructure } from "../files.js";

export const SERVER_PATH =
  /(^|\/)(server|api|actions|middleware|jobs|workers)\/|\.server\.[cm]?[jt]sx?$|\/(route|middleware)\.[cm]?[jt]sx?$/i;
export const CLIENT_PATH = /\.(tsx|jsx)$|(^|\/)(components|hooks|pages|public)\//i;
export const CLIENT_NAME = /(^|\/)(client|browser)\.[cm]?[jt]sx?$/i;
export const USE_CLIENT = /^\s*["']use client["']/;
export const SERVICE_KEY_PATTERNS = [
  /\bSUPABASE_SERVICE_ROLE_KEY\b/,
  /\bservice_role\b/,
  /\bsb_secret_/,
];

/** Client code means "runs in the browser": the service key must never appear there. */
export function isClientFile(path: string, additions: readonly AddedLine[]): boolean {
  if (SERVER_PATH.test(path)) return false;
  if (additions.some((addition) => USE_CLIENT.test(addition.text))) return true;
  return CLIENT_PATH.test(path) || CLIENT_NAME.test(path);
}

export function isPublicTable(table: TableName, allowlist: readonly string[]): boolean {
  return allowlist.some((entry) => {
    const normalized = entry
      .toLowerCase()
      .trim()
      .replace(/^public\./, "")
      .replace(/"/g, "");
    return normalized === table.name || normalized === table.key;
  });
}

/** Regexes that only make sense in Postgres, so they live beside the scan that uses them. */
const CREATE_FUNCTION = /\bcreate\s+(?:or\s+replace\s+)?function\s+([A-Za-z_][\w$.]*)/i;
const SECURITY_DEFINER = /\bsecurity\s+definer\b/i;
/** `set search_path = ''` / `set search_path to public`: a definer function that pins its path. */
const SEARCH_PATH_PINNED = /\bset\s+search_path\s*(?:=|[\s\S]{0,4}?\bto\b)/i;
const CREATE_VIEW =
  /\bcreate\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?([A-Za-z_][\w$."]*)/i;
const SECURITY_INVOKER = /\bsecurity_invoker\s*=\s*(?:true|on|'true'|'on')\b/i;
const DISABLE_RLS =
  /\balter\s+table\s+(?:only\s+)?([A-Za-z_][\w$."]*)\s+disable\s+row\s+level\s+security/i;
const FUNCTION_SECTION = /^\s*\[\s*functions\.([A-Za-z0-9_."-]+)\s*\]/;
const VERIFY_JWT_OFF = /^\s*verify_jwt\s*=\s*false\b/i;
/**
 * A column that says each row belongs to a person, an account or a tenant. A table with one of
 * these holds rows a caller is supposed to see only their own of, which is what a policy is for.
 */
const OWNER_COLUMN =
  /(^|[\s,(])(user_id|owner_id|account_id|tenant_id|author_id|created_by|org_id|workspace_id|team_id|customer_id)\s/i;

export type SbaKind =
  | "rls-missing"
  | "policy-open"
  | "anon-grant"
  | "public-bucket"
  | "service-key-client"
  | "rls-disabled"
  | "definer-search-path"
  | "view-rls-bypass"
  | "edge-jwt-off";

export interface SbaHit {
  kind: SbaKind;
  file: string;
  line: number;
  table?: TableName;
  /** For a function — definer body or edge function — the name, when the source gave one. */
  fn?: string;
}

interface SqlHit {
  file: string;
  line: number;
  table?: TableName;
  /** The function name, for the two function-shaped kinds. */
  fn?: string;
  text: string;
  /** A `create table` whose columns say the rows belong to someone. */
  owns?: boolean;
  /** A policy that only permits reads. */
  readableOnly?: boolean;
}

const cache = new WeakMap<RuleContext, Promise<SbaHit[]>>();

async function scan(ctx: RuleContext): Promise<SbaHit[]> {
  const hits: SbaHit[] = [];
  const files = await ctx.view.files();

  const sqlPaths = files
    .map((info) => info.path)
    .filter(
      (path) =>
        path.toLowerCase().endsWith(".sql") &&
        // A schema under `test/` is a fixture the suite loads, not a migration that reaches a
        // database: `packages/core/postgrest-js/test/supabase/migrations` has no RLS anywhere and
        // is correct that way. See `isLocalInfrastructure`.
        !isLocalInfrastructure(path) &&
        !isIgnored(path, ctx.config.ignore.paths),
    );

  const rlsEnabled = new Set<string>();
  const createdTables: SqlHit[] = [];
  const openPolicies: SqlHit[] = [];
  const anonGrants: SqlHit[] = [];
  const publicBuckets: SqlHit[] = [];
  const rlsDisabled: SqlHit[] = [];
  const definers: SqlHit[] = [];
  const views: SqlHit[] = [];

  for (const path of sqlPaths) {
    const additions = await ctx.view.added(path);
    if (additions.length === 0) continue;
    const chunk = splitSql(additions);

    for (const statement of chunk.statements) {
      const text = statement.text;
      // Literals, dollar-quoted bodies and comments are not executed: matching inside them would
      // invent findings (a `create table` in a log message) or hide real ones.
      const sql = maskSql(text);

      const rls = SQL_PATTERNS.enableRls.exec(sql);
      if (rls?.[1]) rlsEnabled.add(parseTableName(rls[1]).key);

      const created = SQL_PATTERNS.createTable.exec(sql);
      if (created?.[1]) {
        createdTables.push({
          file: path,
          line: chunk.lineAt(statement.offset + created.index),
          table: parseTableName(created[1]),
          text,
          owns: OWNER_COLUMN.test(sql),
        });
      }

      const policy = SQL_PATTERNS.createPolicy.exec(sql);
      // `for select using (true)` shows every row; whether that is a catalogue or a leak depends on
      // the columns, which is decided below. A policy with no `for` means `all`, and that always
      // writes.
      const readableOnly = /\bfor\s+select\b/i.test(sql);
      if (policy?.[1] && SQL_PATTERNS.openPolicy.test(sql)) {
        openPolicies.push({
          file: path,
          line: chunk.lineAt(statement.offset + policy.index),
          table: parseTableName(policy[1]),
          text,
          readableOnly,
        });
      }

      const disabled = DISABLE_RLS.exec(sql);
      if (disabled?.[1]) {
        rlsDisabled.push({
          file: path,
          line: chunk.lineAt(statement.offset + disabled.index),
          table: parseTableName(disabled[1]),
          text,
        });
      }

      // A `security definer` function runs with its owner's rights, so a caller-influenced
      // search_path decides which `orders` the body resolves to. Pinning the path closes that.
      const fn = CREATE_FUNCTION.exec(sql);
      if (fn && SECURITY_DEFINER.test(sql) && !SEARCH_PATH_PINNED.test(sql)) {
        definers.push({
          file: path,
          line: chunk.lineAt(statement.offset + fn.index),
          fn: fn[1],
          text,
        });
      }

      // PostgREST exposes every view in `public`. A view is SECURITY INVOKER only when it says so,
      // so by default it runs as its owner and returns rows the caller's policies would hide.
      const view = CREATE_VIEW.exec(sql);
      if (view?.[1] && !SECURITY_INVOKER.test(sql)) {
        views.push({
          file: path,
          line: chunk.lineAt(statement.offset + view.index),
          table: parseTableName(view[1]),
          text,
        });
      }

      const grant = SQL_PATTERNS.grant.exec(sql);
      if (grant) {
        const privileges = grant[1] ?? "";
        const grantees = grant[3] ?? "";
        const writes = /\b(all|insert|update|delete|truncate)\b/i.test(privileges);
        const grantsAnon = /\banon\b/i.test(grantees);
        if (writes && grantsAnon) {
          anonGrants.push({ file: path, line: chunk.lineAt(statement.offset), text });
        }
      }

      if (SQL_PATTERNS.bucketInsert.test(sql) && /\bpublic\b/i.test(sql) && /\btrue\b/i.test(sql)) {
        publicBuckets.push({ file: path, line: chunk.lineAt(statement.offset), text });
      }
    }
  }

  // Row level security is a property of what PostgREST exposes. A table in a private schema
  // (`create schema internal`) is not reachable by the anon or authenticated role, so it is not
  // this rule's business. `public` is the only exposed schema, and the only one checked here.
  const exposed = (table: TableName | undefined): table is TableName =>
    table !== undefined && table.schema === "public";

  const seenTables = new Set<string>();
  /** What the change says about each table it creates, so a policy can be judged against it. */
  const tableOwners = new Map<string, boolean>();
  for (const hit of createdTables) {
    const table = hit.table;
    if (!exposed(table)) continue;
    if (hit.owns) tableOwners.set(table.key, true);
    else if (!tableOwners.has(table.key)) tableOwners.set(table.key, false);
    if (seenTables.has(table.key)) continue;
    seenTables.add(table.key);
    if (rlsEnabled.has(table.key)) continue;
    hits.push({ kind: "rls-missing", file: hit.file, line: hit.line, table });
  }

  for (const hit of rlsDisabled) {
    if (!exposed(hit.table)) continue;
    hits.push({ kind: "rls-disabled", file: hit.file, line: hit.line, table: hit.table });
  }

  for (const hit of definers) {
    hits.push({ kind: "definer-search-path", file: hit.file, line: hit.line, fn: hit.fn });
  }

  for (const hit of views) {
    if (!exposed(hit.table)) continue;
    hits.push({ kind: "view-rls-bypass", file: hit.file, line: hit.line, table: hit.table });
  }

  for (const hit of openPolicies) {
    // A read-only policy that shows every row is only reported when the rows belong to someone:
    // `documents` with an `owner_id` is a leak, `products` in a price list is a catalogue. A table
    // the change does not create is unknown, and unknown is not an acquittal — so only a table we
    // can see the columns of, and that has no owner column, is left alone.
    if (hit.readableOnly && hit.table && tableOwners.get(hit.table.key) === false) continue;
    hits.push({ kind: "policy-open", file: hit.file, line: hit.line, table: hit.table });
  }

  for (const hit of anonGrants) {
    hits.push({ kind: "anon-grant", file: hit.file, line: hit.line });
  }

  for (const hit of publicBuckets) {
    hits.push({ kind: "public-bucket", file: hit.file, line: hit.line });
  }

  // `supabase/config.toml` decides, per edge function, whether the gateway checks the caller's JWT
  // before the function runs. `verify_jwt = false` is a hole most people opened by copying a deploy
  // flag, and nothing else in the repository records it.
  for (const info of files) {
    if (!info.path.toLowerCase().endsWith(".toml")) continue;
    if (isLocalInfrastructure(info.path)) continue;
    if (isIgnored(info.path, ctx.config.ignore.paths)) continue;
    const additions = await ctx.view.added(info.path);
    let section: string | undefined;
    for (const addition of additions) {
      const header = FUNCTION_SECTION.exec(addition.text);
      if (header?.[1]) {
        section = header[1].replace(/^"|"$/g, "");
        continue;
      }
      if (/^\s*\[/.test(addition.text)) section = undefined;
      if (!VERIFY_JWT_OFF.test(addition.text)) continue;
      hits.push({ kind: "edge-jwt-off", file: info.path, line: addition.line, fn: section });
    }
  }

  for (const info of files) {
    if (isIgnored(info.path, ctx.config.ignore.paths)) continue;
    const additions = await ctx.view.added(info.path);
    if (additions.length === 0) continue;
    if (!isClientFile(info.path, additions)) continue;

    for (const addition of additions) {
      if (!SERVICE_KEY_PATTERNS.some((pattern) => pattern.test(addition.text))) continue;
      hits.push({ kind: "service-key-client", file: info.path, line: addition.line });
    }
  }

  return hits;
}

/** Every Supabase hit in this view, scanned once per context. */
export function scanSupabase(ctx: RuleContext): Promise<SbaHit[]> {
  const existing = cache.get(ctx);
  if (existing) return existing;
  const started = scan(ctx);
  cache.set(ctx, started);
  return started;
}

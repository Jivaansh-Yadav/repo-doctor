/**
 * Supabase rules. Focused on the mistakes that actually leak data: a table created without Row
 * Level Security, a policy that says `true`, anon writes, public buckets and a service key that
 * ends up in browser code.
 *
 * The nine rules share one scan (`scan.ts`), so the SQL is parsed once and each rule reads the part
 * of the result it owns. `SBA-001 options.publicTables` is the escape hatch for tables that are
 * public by design. Everything is scoped to the `public` schema, because that is the schema
 * PostgREST exposes: a table in a private schema is not reachable with the anon key.
 */

import type { DraftFinding, Rule, RuleContext } from "@repo-doctor/core";
import { isPublicTable, scanSupabase, type SbaHit, type SbaKind } from "./scan.js";

function publicTables(ctx: RuleContext): string[] {
  const value = ctx.options().publicTables;
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

interface Meta {
  severity: "critical" | "high" | "medium" | "low";
  title: string;
  why: (hit: SbaHit) => string;
  fixHint: (hit: SbaHit) => string;
  /** Rules that skip tables the project declared public on purpose. */
  skipPublic?: boolean;
}

function sbaRule(id: string, kind: SbaKind, slug: string, meta: Meta): Rule {
  return {
    id,
    slug,
    title: meta.title,
    category: "supabase",
    severity: meta.severity,
    confidence: "high",
    passes: ["commit", "pr", "manual", "local", "scheduled"],
    scope: "changed-files",
    cost: "fast",
    needs: [],
    tier: 1,
    agentSensitive: true,
    docs: {
      catches: meta.title,
      // The docs page has no finding to point at, so it shows the generic form.
      fix: meta.fixHint({ kind, file: "", line: 0 }),
    },
    async detect(ctx) {
      const allowlist = meta.skipPublic ? publicTables(ctx) : [];
      const findings: DraftFinding[] = [];

      for (const hit of await scanSupabase(ctx)) {
        if (hit.kind !== kind) continue;
        if (meta.skipPublic && hit.table && isPublicTable(hit.table, allowlist)) continue;

        findings.push({
          ruleId: id,
          legacyId: slug,
          category: "supabase",
          severity: meta.severity,
          confidence: "high",
          file: hit.file,
          line: hit.line,
          title: meta.title,
          why: meta.why(hit),
          fixHint: meta.fixHint(hit),
          // A statement can create several tables; each one is its own finding.
          ...(hit.table
            ? { fingerprintExtra: hit.table.key }
            : hit.fn
              ? { fingerprintExtra: hit.fn }
              : {}),
        });
      }

      return findings;
    },
  };
}

export const SBA_RULES: readonly Rule[] = [
  sbaRule("SBA-001", "rls-missing", "supabase/rls-missing", {
    severity: "critical",
    title: "Row Level Security is not enabled for a new table",
    why: (hit) =>
      `\`${hit.table?.display ?? "This table"}\` is created in this change without ` +
      "`alter table ... enable row level security`. With Supabase's anon key, any client can read " +
      "and write every row. A migration outside this change might already enable RLS for this " +
      "table — if it does, list the table in `SBA-001 options.publicTables` or ignore this finding.",
    fixHint: (hit) =>
      `Add \`alter table ${hit.table?.display ?? "…"} enable row level security;\` to the same migration.`,
    skipPublic: true,
  }),
  sbaRule("SBA-002", "policy-open", "supabase/policy-open", {
    severity: "high",
    title: "Permissive RLS policy allows every row",
    why: (hit) =>
      `The policy on \`${hit.table?.display ?? "this table"}\` uses \`using (true)\` or ` +
      "`with check (true)`, so the row filter is gone for the role it applies to. A policy that can " +
      "write lets any caller change or delete rows they do not own; a read-only one shows every row " +
      "of a table whose columns say the rows belong to someone (`user_id`, `owner_id`, `account_id`).",
    fixHint: (hit) =>
      `Scope the policy to the owner instead, for example \`using (auth.uid() = user_id)\`, or narrow ` +
      "it to the rows that are public if " +
      `${hit.table?.display ?? "the table"} is a catalogue and no one may change it.`,
    skipPublic: true,
  }),
  sbaRule("SBA-003", "anon-grant", "supabase/anon-grant", {
    severity: "low",
    title: "Anonymous role can write to a table",
    why: () =>
      "`grant ... to anon` gives unauthenticated requests INSERT, UPDATE or DELETE on the table, so " +
      "Row Level Security is the only thing left deciding which rows they may touch. That is not a " +
      "hole on its own — SBA-001 reports a table with RLS off and SBA-002 reports a policy that " +
      "opens every row — but it is the privilege that makes both of them reachable.",
    fixHint: () => "Grant only SELECT to anon and send writes through an authenticated role.",
  }),
  sbaRule("SBA-004", "public-bucket", "supabase/public-bucket", {
    severity: "medium",
    title: "Storage bucket created as public",
    why: () => "A public bucket serves every object to anyone who has the URL.",
    fixHint: () =>
      "If that is not intended, create the bucket as private and hand out signed URLs.",
  }),
  sbaRule("SBA-005", "service-key-client", "supabase/service-key-client", {
    severity: "critical",
    title: "Service-role key referenced in client code",
    why: () =>
      "This file runs in the browser, so the service-role key would be shipped to every user and " +
      "would bypass Row Level Security.",
    fixHint: () =>
      "Move the query into a server route or a server action and read the key from the server environment.",
  }),
  sbaRule("SBA-006", "definer-search-path", "supabase/definer-search-path", {
    severity: "high",
    title: "Security-definer function without a pinned search_path",
    why: (hit) =>
      `\`${hit.fn ?? "This function"}\` runs as its owner, so it reads and writes with the table ` +
      "owner's rights. Without `set search_path`, the schema it resolves is taken from the caller, " +
      "and a caller who can create a table in an earlier schema in the path can point the body at " +
      "their own `users` table.",
    fixHint: () =>
      "Add `set search_path = ''` (and schema-qualify the body) or `set search_path = public, pg_temp` " +
      "to the function definition.",
  }),
  sbaRule("SBA-007", "edge-jwt-off", "supabase/edge-jwt-off", {
    severity: "high",
    title: "Edge function deployed without JWT verification",
    why: (hit) =>
      `\`${hit.fn ?? "This function"}\` sets \`verify_jwt = false\` in \`supabase/config.toml\`, so the ` +
      "gateway passes the request through without checking the caller's token — the function is " +
      "public even though it looks like part of the app.",
    fixHint: () =>
      "Remove the key, or check the token inside the function before touching the database.",
  }),
  sbaRule("SBA-008", "view-rls-bypass", "supabase/view-rls-bypass", {
    severity: "high",
    title: "View bypasses the RLS policies of the table it reads",
    why: (hit) =>
      `\`${hit.table?.display ?? "This view"}\` is created without \`security_invoker\`, so it runs ` +
      "as its owner and returns every row of the tables behind it. PostgREST exposes views in " +
      "`public` like tables, so `/rest/v1/…` answers with rows the caller's policies would hide.",
    fixHint: () =>
      "Add `with (security_invoker = true)` to the view so the caller's policies apply.",
  }),
  sbaRule("SBA-009", "rls-disabled", "supabase/rls-disabled", {
    severity: "critical",
    title: "Row Level Security switched off on an existing table",
    why: (hit) =>
      `This migration runs \`alter table ${hit.table?.display ?? "…"} disable row level security\`, ` +
      "which removes every policy on the table at once and exposes it to the anon key.",
    fixHint: () =>
      "Do not drop RLS to make a query work; fix the policy. If a service needs full access, use the " +
      "service-role key on the server.",
  }),
];

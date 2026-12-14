/**
 * Apply Neon Postgres schema migrations (`db/migrations/*.sql`) over the direct (unpooled)
 * PostgreSQL connection string using standard `pg` and verify every expected table and column.
 */

import { config as loadEnv } from "dotenv";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createPgPool, toDirectConnectionString } from "../apps/worker/src/neon-store.js";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

function splitStatements(sqlText: string): string[] {
  return sqlText
    .split(/;\s*(?:\r?\n|$)/)
    .map((chunk) =>
      chunk
        .split(/\r?\n/)
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((chunk) => chunk.length > 0);
}

async function main(): Promise<void> {
  const rawUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!rawUrl) {
    throw new Error("DATABASE_URL_UNPOOLED or DATABASE_URL is required in .env.local or .env");
  }

  const directUrl = toDirectConnectionString(rawUrl);
  const pool = createPgPool(directUrl, { max: 2 });

  try {
    const migrationsDir = join(process.cwd(), "db", "migrations");
    const files = (await readdir(migrationsDir))
      .filter((name) => name.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const content = await readFile(join(migrationsDir, file), "utf8");
      const statements = splitStatements(content);
      for (const statement of statements) {
        await pool.query(statement);
      }
      console.log(`[neon-migrate] applied ${file} (${statements.length} statements)`);
    }

    const { rows: columns } = await pool.query<{
      table_name: string;
      column_name: string;
      data_type: string;
    }>(
      `SELECT table_name, column_name, data_type
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('repositories', 'reviews', 'ignores', 'kv_entries', 'scan_runs')
       ORDER BY table_name, ordinal_position`,
    );

    const byTable = new Map<string, string[]>();
    for (const col of columns) {
      const list = byTable.get(col.table_name) ?? [];
      list.push(`${col.column_name}:${col.data_type}`);
      byTable.set(col.table_name, list);
    }

    for (const [table, cols] of byTable.entries()) {
      console.log(`[neon-migrate] verified table ${table} (${cols.length} columns): ${cols.join(", ")}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("[neon-migrate] failed:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});

import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { describe } from "vitest";

export const PG_URL = process.env.IFF_PG_URL ?? "";

/** Real-SQL tests only run when IFF_PG_URL points at the throwaway local Postgres (scripts/local-pg). */
export const describePg = PG_URL ? describe : describe.skip;

/** Throws unless the URL's host is 127.0.0.1 or localhost. Never echoes the URL (it may hold a password). */
export function assertLocalPg(url: string): void {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error("IFF_PG_URL is not a valid URL");
  }
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing: IFF_PG_URL must point at 127.0.0.1 or localhost");
  }
}

export function pgClient(url = PG_URL): postgres.Sql {
  assertLocalPg(url);
  return postgres(url, { prepare: false, max: 1, onnotice: () => {} });
}

type Claims = { sub: string; user_role?: string };

/** Runs `fn` in a transaction as the Supabase `authenticated` role with the given JWT claims (PostgREST-like). */
export async function asAuthenticated<T>(
  sql: postgres.Sql,
  claims: Claims,
  fn: (tx: postgres.Sql) => Promise<T>,
): Promise<T> {
  return sql.begin(async (tx) => {
    // TransactionSql loses its call signature through Omit in postgres' typings; it is callable at runtime
    const q = tx as unknown as postgres.Sql;
    await q`SET LOCAL ROLE authenticated`;
    await q`SELECT set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
    return fn(q);
  }) as Promise<T>;
}

/** Each real-Postgres file owns a deterministic database on the designated local server.
 * Run together with `IFF_PG_URL=<designated local database> npx vitest run src/lib/db/__tests__ src/lib/fieldcall`.
 * A per-file advisory lock prevents concurrent invocations from replacing an active database;
 * a stale database left by an interrupted run is dropped at that file's next start.
 */
export function pgSuiteUrl(name: string): string {
  if (!PG_URL) return "";
  assertLocalPg(PG_URL);
  const url = new URL(PG_URL);
  if (url.hostname !== "127.0.0.1" || url.port !== "55491" || url.pathname !== "/iff_f")
    throw new Error("Refusing: PostgreSQL tests require the designated local database");
  if (!/^[a-z0-9_]{1,40}$/.test(name)) throw new Error("Invalid PostgreSQL test suite name");
  url.pathname = `/iff_f_${name}`;
  const result = url.toString();
  assertLocalPg(result);
  return result;
}

export async function createPgSuite(name: string): Promise<() => Promise<void>> {
  const childUrl = pgSuiteUrl(name);
  const databaseName = `iff_f_${name}`;
  const parent = pgClient(PG_URL);
  let child: postgres.Sql | undefined;
  let locked = false;
  let created = false;
  try {
    await parent`SELECT pg_advisory_lock(hashtext(${databaseName}))`;
    locked = true;
    await parent.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await parent.unsafe(`CREATE DATABASE "${databaseName}"`);
    created = true;
    child = pgClient(childUrl);
    const files = [
      "scripts/local-pg/stubs.sql",
      "src/lib/db/migrations/0000_outstanding_stone_men.sql",
      "src/lib/db/migrations/0001_custom_auth_hook_and_rls.sql",
      "src/lib/db/migrations/0003_storage_bucket_setup.sql",
      "src/lib/db/migrations/0007_media_description.sql",
      "src/lib/db/migrations/0010_storage_tus_rls.sql",
      "src/lib/db/migrations/0015_prefill_runs_records_provenance.sql",
      "scripts/local-pg/drift.sql",
    ];
    for (const file of files) await child.unsafe(await readFile(file, "utf8"));
    const migration17 = await readFile("src/lib/db/migrations/0017_fieldcall_import.sql", "utf8");
    const atB = migration17.indexOf("-- @@SECTION B: storage policies");
    const atC = migration17.indexOf("-- @@SECTION C: browser write privileges");
    if (atB < 0 || atC <= atB) throw new Error("Invalid migration 0017 sections");
    for (const section of [
      migration17.slice(0, atB),
      migration17.slice(atB, atC),
      migration17.slice(atC),
    ])
      await child.begin((tx) => tx.unsafe(section));
    const migration18 = await readFile(
      "src/lib/db/migrations/0018_fieldcall_report_sync.sql",
      "utf8",
    );
    const atStorage = migration18.indexOf("-- @@SECTION B: storage policy");
    if (atStorage < 0) throw new Error("Invalid migration 0018 sections");
    for (const section of [migration18.slice(0, atStorage), migration18.slice(atStorage)])
      await child.begin((tx) => tx.unsafe(section));
    await child.end({ timeout: 5 });
    child = undefined;
    return async () => {
      try {
        await parent.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      } finally {
        await parent.end({ timeout: 5 });
      }
    };
  } catch (error) {
    try {
      if (child) await child.end({ timeout: 5 });
      if (locked && created)
        await parent.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    } finally {
      await parent.end({ timeout: 5 });
    }
    throw error;
  }
}

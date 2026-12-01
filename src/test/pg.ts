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

export function pgClient(): postgres.Sql {
  assertLocalPg(PG_URL);
  return postgres(PG_URL, { prepare: false, max: 1, onnotice: () => {} });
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

/**
 * The migration and report-sync suites share the one designated local database.
 * Run together with `IFF_PG_URL=<local test database> npx vitest run src/lib/db/__tests__`.
 * An advisory lock serializes those files even when Vitest runs files in parallel. Each suite
 * restores the browser grants and storage policies it temporarily changes before releasing it.
 */
export async function isolatePgSuite(): Promise<() => Promise<void>> {
  const sql = pgClient();
  const tables = ["inspections", "inspection_media", "inspection_emails", "profiles"];
  const roles = ["anon", "authenticated"];
  const policyNames = [
    "inspection-media: authenticated select",
    "inspection-media: authenticated insert",
    "inspection-media: authenticated update",
    "inspection-media: authenticated delete",
  ];
  try {
    await sql`SELECT pg_advisory_lock(748211801)`;
    const grants = await sql`
      SELECT c.relname AS table_name, r.rolname AS role_name, a.privilege_type, a.is_grantable
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
      JOIN pg_roles r ON r.oid = a.grantee
      WHERE n.nspname = 'public' AND c.relname = ANY(${tables}) AND r.rolname = ANY(${roles})`;
    const policies = await sql`
      SELECT policyname, permissive, roles, cmd, qual, with_check FROM pg_policies
      WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = ANY(${policyNames})`;
    const ident = (value: string) => `"${value.replaceAll('"', '""')}"`;
    return async () => {
      try {
        await sql.begin(async (tx) => {
          for (const name of policyNames)
            await tx.unsafe(`DROP POLICY IF EXISTS ${ident(name)} ON storage.objects`);
          for (const p of policies) {
            const policyRoles = (p.roles as string[])
              .map((role) => (role === "public" ? "PUBLIC" : ident(role)))
              .join(", ");
            await tx.unsafe(
              `CREATE POLICY ${ident(p.policyname)} ON storage.objects AS ${p.permissive} FOR ${p.cmd} TO ${policyRoles}${p.qual ? ` USING (${p.qual})` : ""}${p.with_check ? ` WITH CHECK (${p.with_check})` : ""}`,
            );
          }
          for (const table of tables)
            for (const role of roles) {
              await tx.unsafe(
                `REVOKE ALL PRIVILEGES ON TABLE public.${ident(table)} FROM ${ident(role)}`,
              );
              for (const grant of grants.filter(
                (g) => g.table_name === table && g.role_name === role,
              )) {
                await tx.unsafe(
                  `GRANT ${grant.privilege_type} ON TABLE public.${ident(table)} TO ${ident(role)}${grant.is_grantable ? " WITH GRANT OPTION" : ""}`,
                );
              }
            }
        });
      } finally {
        await sql`SELECT pg_advisory_unlock(748211801)`;
        await sql.end({ timeout: 5 });
      }
    };
  } catch (error) {
    await sql.end({ timeout: 5 });
    throw error;
  }
}

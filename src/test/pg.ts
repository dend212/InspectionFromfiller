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
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`SET LOCAL ROLE authenticated`;
    await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
    return fn(tx);
  }) as Promise<T>;
}

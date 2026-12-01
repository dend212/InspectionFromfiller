#!/usr/bin/env bash
# Recreates a throwaway database on the local test Postgres and applies the repo's migrations to it
# (NOT 0017: the migration test applies that itself, twice).
#   scripts/local-pg/pg.sh start && scripts/local-pg/setup.sh iff_test
#   IFF_PG_URL=postgresql://postgres@127.0.0.1:55491/iff_test npx vitest run <pg test files>
set -euo pipefail
BIN=/opt/homebrew/opt/postgresql@15/bin
PORT="${LOCAL_PG_PORT:-55491}"
[[ "$PORT" =~ ^5549[1-9]$ ]] || { echo "LOCAL_PG_PORT must be 55491-55499" >&2; exit 2; }
HOST=127.0.0.1
if [ -n "${PGHOST:-}" ] && [ "$PGHOST" != "127.0.0.1" ]; then
  echo "Refusing: PGHOST must be 127.0.0.1 (got a different host)" >&2
  exit 2
fi
DB="${1:-iff_test}"
[[ "$DB" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "bad database name" >&2; exit 2; }
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
M="$ROOT/src/lib/db/migrations"
PSQL=("$BIN/psql" -h "$HOST" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q)
"${PSQL[@]}" -d postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB"
for f in "$ROOT/scripts/local-pg/stubs.sql" \
  "$M/0000_outstanding_stone_men.sql" \
  "$M/0001_custom_auth_hook_and_rls.sql" \
  "$M/0003_storage_bucket_setup.sql" \
  "$M/0007_media_description.sql" \
  "$M/0010_storage_tus_rls.sql" \
  "$M/0015_prefill_runs_records_provenance.sql" \
  "$ROOT/scripts/local-pg/drift.sql"; do
  "${PSQL[@]}" -d "$DB" -f "$f" >/dev/null
done
echo "ready: postgresql://postgres@$HOST:$PORT/$DB"

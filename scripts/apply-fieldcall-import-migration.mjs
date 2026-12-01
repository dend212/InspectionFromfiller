#!/usr/bin/env node
// Apply src/lib/db/migrations/0017_fieldcall_import.sql (phase D: Import from FieldCall).
//
// Local test database (the default target; no flag needed):
//   DATABASE_URL=postgresql://postgres@127.0.0.1:55491/iff_test node scripts/apply-fieldcall-import-migration.mjs
// Remote (orchestrator only, reviewed commit, off-peak, BEFORE pushing the phase D code):
//   node --env-file=.env.local scripts/apply-fieldcall-import-migration.mjs --remote
//
// The file has three sections split on the marker lines below; each runs in its own transaction, so a
// failure in B or C cannot roll back the sections before it. Every statement is idempotent.
// Connection: DATABASE_URL (the pooler) is preferred; DIRECT_URL is used only with --direct (or when
// DATABASE_URL is unset). --check-only runs the verification without applying anything.
// Exit codes: 0 ok, 1 error, 2 a check failed, 3 target not local without --remote,
// 4 section B or C failed to apply, 5 browser roles still hold a write privilege (or lost SELECT).
// This script never prints the connection string, user or password, only the hostname.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const MARKER_B = "-- @@SECTION B: storage policies";
const MARKER_C = "-- @@SECTION C: browser write privileges";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationPath = path.join(__dirname, "../src/lib/db/migrations/0017_fieldcall_import.sql");

// .trim(): a pulled .env.local can carry a trailing escaped newline that `--env-file` expands
const useDirect = process.argv.includes("--direct");
const checkOnly = process.argv.includes("--check-only");
const connectionString = (
  useDirect
    ? process.env.DIRECT_URL || process.env.DATABASE_URL
    : process.env.DATABASE_URL || process.env.DIRECT_URL
)?.trim();
if (!connectionString) {
  console.error("Missing DATABASE_URL (or DIRECT_URL)");
  process.exit(1);
}

let hostname;
try {
  hostname = new URL(connectionString).hostname;
} catch {
  console.error("DATABASE_URL is not a valid URL");
  process.exit(1);
}
const isLocal = hostname === "127.0.0.1" || hostname === "localhost";
if (!isLocal && !process.argv.includes("--remote")) {
  console.error("Refusing: target is not local. Pass --remote (orchestrator only).");
  process.exit(3);
}
console.log(isLocal ? "target: local" : `target: remote host ${hostname}`);

// A login or connection failure says only the error code and the host: the server's message can carry
// the database user name. Other errors keep their message (it is about the SQL, not the login).
const describeFailure = (err) => {
  const code = String(err?.code ?? "unknown");
  const loginOrConnection = /^(28|08)/.test(code) || !/^[0-9A-Z]{5}$/.test(code);
  return loginOrConnection
    ? `error code ${code}, host ${hostname}`
    : `SQLSTATE ${code}: ${err?.message ?? "no message"}`;
};

const file = await readFile(migrationPath, "utf8");
const once = (m) => {
  const at = file.indexOf(m);
  if (at < 0 || file.indexOf(m, at + 1) >= 0) {
    console.error("Migration file must contain each section marker exactly once");
    process.exit(1);
  }
  return at;
};
const [atB, atC] = [once(MARKER_B), once(MARKER_C)];
if (atB > atC) {
  console.error("Migration sections are out of order");
  process.exit(1);
}
const sectionA = file.slice(0, atB);
const sectionB = file.slice(atB, atC);
const sectionC = file.slice(atC);

const client = postgres(connectionString, { prepare: false, max: 1, onnotice: () => {} });

const fail = (message, detail) => {
  console.error(`FAIL: ${message}`, detail ?? "");
  process.exit(2);
};

try {
  if (checkOnly) {
    console.log("--check-only: nothing is applied, only verified");
  } else {
    console.log("Applying 0017 section A (tables and triggers) …");
    await client.begin((tx) => tx.unsafe(sectionA));
    console.log("  section A applied");

    for (const [label, sql] of [
      ["B (storage policies)", sectionB],
      ["C (browser write privileges)", sectionC],
    ]) {
      try {
        console.log(`Applying 0017 section ${label} …`);
        await client.begin((tx) => tx.unsafe(sql));
        console.log(`  section ${label[0]} applied`);
      } catch (err) {
        console.error(`Section ${label[0]} FAILED (${describeFailure(err)})`);
        console.error("The sections before it ARE applied and are safe on their own. Fix the cause and re-run (idempotent).");
        process.exit(4);
      }
    }
  }

  // 1. columns
  const cols = await client`
    SELECT table_name, column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public' AND (
      (table_name = 'inspections' AND column_name IN ('fcp_job_id','fcp_job_number','fcp_import_issues'))
      OR (table_name = 'inspection_media' AND column_name = 'source_ref'))`;
  const col = (t, c) => cols.find((r) => r.table_name === t && r.column_name === c);
  const expectCol = (t, c, type, nullable) => {
    const r = col(t, c);
    if (!r || r.data_type !== type || r.is_nullable !== nullable) fail(`${t}.${c} missing or wrong type/nullability`, r);
  };
  expectCol("inspections", "fcp_job_id", "uuid", "YES");
  expectCol("inspections", "fcp_job_number", "text", "YES");
  expectCol("inspections", "fcp_import_issues", "jsonb", "NO");
  if (!String(col("inspections", "fcp_import_issues").column_default).includes("'[]'")) {
    fail("inspections.fcp_import_issues default is not '[]'", col("inspections", "fcp_import_issues"));
  }
  expectCol("inspection_media", "source_ref", "text", "YES");
  console.log("  ✓ 4 columns (types, nullability, default)");

  // 2. unique, valid, non-partial indexes
  const idx = await client`
    SELECT i.indexname, i.indexdef, x.indisvalid, x.indisunique
    FROM pg_indexes i
    JOIN pg_class c ON c.relname = i.indexname
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = i.schemaname
    JOIN pg_index x ON x.indexrelid = c.oid
    WHERE i.schemaname = 'public' AND i.indexname IN ('uq_inspections_fcp_job_id','uq_inspection_media_source_ref')`;
  const expectIdx = (name, tail) => {
    const r = idx.find((x) => x.indexname === name);
    if (!r || !r.indisvalid || !r.indisunique || r.indexdef.includes(" WHERE ") || !r.indexdef.endsWith(tail)) {
      fail(`index ${name} missing, invalid, not unique or partial`, r && { indexdef: r.indexdef });
    }
  };
  expectIdx("uq_inspections_fcp_job_id", "(fcp_job_id)");
  expectIdx("uq_inspection_media_source_ref", "(inspection_id, source_ref)");
  console.log("  ✓ 2 unique, valid, non-partial indexes");

  // 3. triggers
  const trg = await client`
    SELECT tgname, tgenabled FROM pg_trigger
    WHERE NOT tgisinternal AND tgname IN ('trg_protect_inspection_server_columns','trg_protect_inspection_media_source_ref','trg_protect_profile_email')`;
  for (const name of [
    "trg_protect_inspection_server_columns",
    "trg_protect_inspection_media_source_ref",
    "trg_protect_profile_email",
  ]) {
    const r = trg.find((x) => x.tgname === name);
    if (!r || r.tgenabled !== "O") fail(`trigger ${name} missing or not enabled`, r);
  }
  console.log("  ✓ 3 triggers enabled");

  // 4. constraints
  const cons = await client`
    SELECT conname FROM pg_constraint
    WHERE conname IN ('inspections_fcp_job_number_len','inspections_fcp_import_issues_array','inspection_media_source_ref_len')`;
  if (cons.length !== 3) fail("expected 3 CHECK constraints", cons.map((c) => c.conname));
  console.log("  ✓ 3 CHECK constraints");

  // 5. storage policies
  const pols = await client`
    SELECT policyname, cmd, qual, with_check FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname LIKE 'inspection-media: authenticated %'`;
  const pol = (n) => pols.find((p) => p.policyname === `inspection-media: authenticated ${n}`);
  for (const n of ["insert", "select", "update", "delete"]) {
    const p = pol(n);
    if (!p) fail(`storage policy "${n}" missing`);
    if (!`${p.qual ?? ""} ${p.with_check ?? ""}`.includes("user_role")) fail(`storage policy "${n}" has no user_role check`);
  }
  if (!String(pol("insert").with_check).includes("reports/%")) fail("insert policy does not exclude reports/%");
  if (!String(pol("update").with_check).includes("reports/%") || !String(pol("update").qual).includes("reports/%")) fail("update policy does not exclude reports/%");
  if (!String(pol("delete").qual).includes("reports/%")) fail("delete policy does not exclude reports/%");
  console.log("  ✓ 4 storage policies (user_role required, reports/% excluded on writes)");

  // 6. browser roles: no write privilege, SELECT untouched
  const privRows = await client`
    SELECT r.rolname, t.tbl, p.priv, has_table_privilege(r.rolname, t.tbl, p.priv) AS has
    FROM (VALUES ('anon'), ('authenticated')) AS r(rolname)
    CROSS JOIN (VALUES ('public.inspections'), ('public.inspection_media')) AS t(tbl)
    CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE'), ('SELECT')) AS p(priv)`;
  const stillWritable = privRows.filter((r) => r.priv !== "SELECT" && r.has).map((r) => `${r.rolname} ${r.priv} ${r.tbl}`);
  if (stillWritable.length > 0) {
    console.error("FAIL: browser roles still hold write privileges:", stillWritable.join("; "));
    process.exit(5);
  }
  const lostSelect = privRows.filter((r) => r.priv === "SELECT" && !r.has).map((r) => `${r.rolname} ${r.tbl}`);
  if (lostSelect.length > 0) {
    console.error("FAIL: browser roles lost SELECT (the migration must not touch it):", lostSelect.join("; "));
    process.exit(5);
  }
  console.log("  ✓ write privileges removed from anon and authenticated on both tables; SELECT untouched");

  // 7. nothing linked yet
  const [{ linked }] = await client`SELECT count(*)::int AS linked FROM public.inspections WHERE fcp_job_id IS NOT NULL`;
  console.log(`  inspections with fcp_job_id set: ${linked} (expected 0 on first apply)`);

  console.log("\nVerification passed — migration 0017 applied and healthy.");
} catch (err) {
  console.error(`\nMIGRATION FAILED (${describeFailure(err)})`);
  process.exit(1);
} finally {
  await client.end({ timeout: 5 });
}

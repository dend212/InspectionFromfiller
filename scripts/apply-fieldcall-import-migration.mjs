#!/usr/bin/env node
// Apply src/lib/db/migrations/0017_fieldcall_import.sql (phase D: Import from FieldCall).
//
// Local test database (the default target; no flag needed):
//   DATABASE_URL=postgresql://postgres@127.0.0.1:55491/iff_test node scripts/apply-fieldcall-import-migration.mjs
// Remote (orchestrator only, reviewed commit, off-peak, BEFORE pushing the phase D code):
//   node --env-file=.env.local scripts/apply-fieldcall-import-migration.mjs --remote
//
// The file has two sections split on the marker line below; each runs in its own transaction, so a
// storage-permission failure in section B cannot roll back section A. Every statement is idempotent.
// This script never prints the connection string, user or password.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const MARKER = "-- @@SECTION B: storage policies";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationPath = path.join(__dirname, "../src/lib/db/migrations/0017_fieldcall_import.sql");

// .trim(): a pulled .env.local can carry a trailing escaped newline that `--env-file` expands
const connectionString = (process.env.DIRECT_URL || process.env.DATABASE_URL)?.trim();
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

const file = await readFile(migrationPath, "utf8");
const markerAt = file.indexOf(MARKER);
if (markerAt < 0 || file.indexOf(MARKER, markerAt + 1) >= 0) {
  console.error("Migration file must contain the section marker exactly once");
  process.exit(1);
}
const sectionA = file.slice(0, markerAt);
const sectionB = file.slice(markerAt);

const client = postgres(connectionString, { prepare: false, max: 1, onnotice: () => {} });

const fail = (message, detail) => {
  console.error(`FAIL: ${message}`, detail ?? "");
  process.exit(2);
};

try {
  console.log("Applying 0017 section A (tables and triggers) …");
  await client.begin((tx) => tx.unsafe(sectionA));
  console.log("  section A applied");

  try {
    console.log("Applying 0017 section B (storage policies) …");
    await client.begin((tx) => tx.unsafe(sectionB));
    console.log("  section B applied");
  } catch (err) {
    console.error(`Section B FAILED (SQLSTATE ${err?.code ?? "unknown"}): ${err?.message ?? "no message"}`);
    console.error("Section A IS applied and is safe on its own. Fix the cause and re-run (idempotent).");
    process.exit(4);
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
    WHERE NOT tgisinternal AND tgname IN ('trg_protect_inspection_server_columns','trg_protect_inspection_media_source_ref')`;
  for (const name of ["trg_protect_inspection_server_columns", "trg_protect_inspection_media_source_ref"]) {
    const r = trg.find((x) => x.tgname === name);
    if (!r || r.tgenabled !== "O") fail(`trigger ${name} missing or not enabled`, r);
  }
  console.log("  ✓ 2 triggers enabled");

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

  // 6. nothing linked yet
  const [{ linked }] = await client`SELECT count(*)::int AS linked FROM public.inspections WHERE fcp_job_id IS NOT NULL`;
  console.log(`  inspections with fcp_job_id set: ${linked} (expected 0 on first apply)`);

  console.log("\nVerification passed — migration 0017 applied and healthy.");
} catch (err) {
  console.error(`\nMIGRATION FAILED (SQLSTATE ${err?.code ?? "unknown"}): ${err?.message ?? "no message"}`);
  process.exit(1);
} finally {
  await client.end({ timeout: 5 });
}

#!/usr/bin/env node
// Applies migration 0018 in two short transactions. Use --remote only with owner approval.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationPath = path.join(__dirname, "../src/lib/db/migrations/0018_fieldcall_report_sync.sql");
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


const client = postgres(connectionString, { prepare: false, max: 1, onnotice: () => {} });
try {
  if (!checkOnly) {
    const file = await readFile(migrationPath, "utf8");
    const marker = "-- @@SECTION B: storage policy";
    const split = file.indexOf(marker);
    if (split < 0 || file.indexOf(marker, split + 1) !== -1) throw new Error("invalid migration sections");
    const sectionA = file.slice(0, split);
    const sectionB = file.slice(split);
    await client.begin((tx) => tx.unsafe(sectionA));
    await client.begin((tx) => tx.unsafe(sectionB));
    console.log("Migration 0018 applied");
  } else console.log("--check-only: nothing is applied, only verified");
  const cols = await client`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inspections' AND column_name LIKE 'fcp_report_sync_%'`;
  for (const [name, type] of [["fcp_report_sync_status", "text"], ["fcp_report_sync_error", "text"], ["fcp_report_sync_updated_at", "timestamp with time zone"]]) {
    if (!cols.some((c) => c.column_name === name && c.data_type === type && c.is_nullable === "YES")) {
      console.error(`FAIL: column ${name} missing or incorrect`); process.exitCode = 2; break;
    }
  }
  const cons = await client`SELECT conname FROM pg_constraint WHERE conrelid = 'public.inspections'::regclass AND conname IN ('inspections_fcp_report_sync_status_check', 'inspections_fcp_report_sync_error_len')`;
  if (cons.length !== 2) { console.error("FAIL: constraints missing"); process.exitCode = 2; }
  const privs = await client`SELECT r.role, p.priv, has_table_privilege(r.role, 'public.inspections', p.priv) AS has FROM (VALUES ('anon'), ('authenticated')) r(role) CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE')) p(priv)`;
  if (privs.some((r) => r.has)) { console.error("FAIL: browser privileges incorrect"); process.exitCode = 5; }
  const emailPrivs = await client`SELECT r.role, p.priv, has_table_privilege(r.role, 'public.inspection_emails', p.priv) AS has FROM (VALUES ('anon'), ('authenticated')) r(role) CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE')) p(priv)`;
  if (emailPrivs.some((r) => r.has)) { console.error("FAIL: email history browser write privileges remain"); process.exitCode = 5; }
  const pol = await client`SELECT cmd, roles, qual FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'inspection-media: authenticated select'`;
  const normalize = (value) => String(value ?? "").replace(/[\s()]/g, "");
  const expected = normalize("((bucket_id = 'inspection-media'::text) AND (name !~~ 'reports/%'::text) AND ((auth.jwt() ->> 'user_role'::text) = ANY (ARRAY['admin'::text, 'office_staff'::text, 'field_tech'::text])))");
  if (pol.length !== 1 || pol[0].cmd !== "SELECT" || pol[0].roles.length !== 1 || pol[0].roles[0] !== "authenticated" || normalize(pol[0].qual) !== expected) { console.error("FAIL: storage policy incorrect"); process.exitCode = 5; }
  if (!process.exitCode) console.log("Verification passed: columns, constraints, browser privileges and storage policy");
} catch (err) {
  console.error(`MIGRATION FAILED (${describeFailure(err)})`); process.exitCode = 1;
} finally { await client.end({ timeout: 5 }); }

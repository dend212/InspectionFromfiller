import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPgSuite, describePg, pgClient, pgSuiteUrl } from "@/test/pg";

const testUrl = pgSuiteUrl("migration_0018");

describePg("migration 0018", () => {
  let sql: postgres.Sql;
  let restore: (() => Promise<void>) | undefined;
  let ownsFixtures = false;
  const migration = () =>
    readFileSync("src/lib/db/migrations/0018_fieldcall_report_sync.sql", "utf8");
  beforeAll(async () => {
    restore = await createPgSuite("migration_0018");
    sql = pgClient(testUrl);
    const profiles = [
      "00000000-0000-4000-8000-000000000181",
      "00000000-0000-4000-8000-000000000183",
    ];
    const inspections = [
      "00000000-0000-4000-8000-000000000182",
      "00000000-0000-4000-8000-000000000184",
    ];
    const objects = [
      "reports/test/report.pdf",
      "reports/jobs/test/report.pdf",
      "f18test/photo.jpg",
      "f18writes/photo.jpg",
      "reports/f18writes/report.pdf",
      "reports/f18writes/other.pdf",
    ];
    if (
      (await sql`SELECT id FROM profiles WHERE id = ANY(${profiles})`).length ||
      (await sql`SELECT id FROM inspections WHERE id = ANY(${inspections})`).length ||
      (
        await sql`SELECT id FROM storage.objects WHERE bucket_id = 'inspection-media' AND name = ANY(${objects})`
      ).length
    )
      throw new Error("Reserved migration test fixtures are already in use");
    ownsFixtures = true;
    await sql.begin((tx) => tx.unsafe(migration()));
  }, 120_000);
  afterAll(async () => {
    try {
      if (sql && ownsFixtures) {
        const profiles = [
          "00000000-0000-4000-8000-000000000181",
          "00000000-0000-4000-8000-000000000183",
        ];
        await sql`DELETE FROM inspections WHERE inspector_id = ANY(${profiles})`;
        await sql`DELETE FROM profiles WHERE id = ANY(${profiles})`;
        await sql`DELETE FROM storage.objects WHERE bucket_id = 'inspection-media' AND name IN ('reports/test/report.pdf', 'reports/jobs/test/report.pdf', 'f18test/photo.jpg', 'f18writes/photo.jpg', 'reports/f18writes/report.pdf', 'reports/f18writes/other.pdf')`;
      }
    } finally {
      try {
        if (sql) await sql.end({ timeout: 5 });
      } finally {
        if (restore) await restore();
      }
    }
  }, 120_000);
  it("is idempotent and adds nullable status columns with constraints", async () => {
    await sql.begin((tx) => tx.unsafe(migration()));
    const cols =
      await sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'inspections' AND column_name LIKE 'fcp_report_sync_%' AND is_nullable = 'YES'`;
    expect(cols).toHaveLength(3);
    const checks =
      await sql`SELECT conname FROM pg_constraint WHERE conname IN ('inspections_fcp_report_sync_status_check', 'inspections_fcp_report_sync_error_len')`;
    expect(checks).toHaveLength(2);
  });
  it("enforces status and error limits and preserves browser write restrictions", async () => {
    const profile = "00000000-0000-4000-8000-000000000181";
    const inspection = "00000000-0000-4000-8000-000000000182";
    await sql`INSERT INTO profiles (id, full_name, email) VALUES (${profile}, 'Migration test', 'migration@example.test')`;
    await sql`INSERT INTO inspections (id, inspector_id) VALUES (${inspection}, ${profile})`;
    try {
      const [initial] =
        await sql`SELECT fcp_report_sync_status, fcp_report_sync_error, fcp_report_sync_updated_at FROM inspections WHERE id = ${inspection}`;
      expect(Object.values(initial)).toEqual([null, null, null]);
      for (const status of ["pending", "done", "failed", null]) {
        await sql`UPDATE inspections SET fcp_report_sync_status = ${status} WHERE id = ${inspection}`;
      }
      await expect(
        sql`UPDATE inspections SET fcp_report_sync_status = 'sent' WHERE id = ${inspection}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`UPDATE inspections SET fcp_report_sync_error = ${"x".repeat(401)} WHERE id = ${inspection}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql.begin(async (tx) => {
          const q = tx as unknown as postgres.Sql;
          await q`SET LOCAL ROLE authenticated`;
          await q`UPDATE inspections SET fcp_report_sync_status = 'done' WHERE id = ${inspection}`;
        }),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await sql`DELETE FROM inspections WHERE id = ${inspection}`;
      await sql`DELETE FROM profiles WHERE id = ${profile}`;
    }
  });
  it("excludes report objects for every browser role but keeps photos readable", async () => {
    await sql`INSERT INTO storage.objects (bucket_id, name) VALUES ('inspection-media', 'reports/test/report.pdf'), ('inspection-media', 'reports/jobs/test/report.pdf'), ('inspection-media', 'f18test/photo.jpg')`;
    try {
      for (const role of ["field_tech", "office_staff", "admin", ""]) {
        const rows = await sql.begin(async (tx) => {
          const q = tx as unknown as postgres.Sql;
          await q`SET LOCAL ROLE authenticated`;
          await q`SELECT set_config('request.jwt.claims', ${JSON.stringify({ user_role: role })}, true)`;
          return q`SELECT name FROM storage.objects WHERE name IN ('reports/test/report.pdf', 'reports/jobs/test/report.pdf', 'f18test/photo.jpg')`;
        });
        expect(rows.map((row) => row.name)).toEqual(role ? ["f18test/photo.jpg"] : []);
      }
    } finally {
      await sql`DELETE FROM storage.objects WHERE bucket_id = 'inspection-media' AND name IN ('reports/test/report.pdf', 'reports/jobs/test/report.pdf', 'f18test/photo.jpg')`;
    }
  });
  it("keeps browser writes outside reports and denies report updates and deletes", async () => {
    const photo = "f18writes/photo.jpg";
    const report = "reports/f18writes/report.pdf";
    const asTech = async (run: (q: postgres.Sql) => Promise<unknown>) =>
      sql.begin(async (tx) => {
        const q = tx as unknown as postgres.Sql;
        await q`SET LOCAL ROLE authenticated`;
        await q`SELECT set_config('request.jwt.claims', '{"user_role":"field_tech"}', true)`;
        return run(q);
      });
    await sql`INSERT INTO storage.objects (bucket_id, name) VALUES ('inspection-media', ${report})`;
    try {
      await asTech(
        (q) =>
          q`INSERT INTO storage.objects (bucket_id, name) VALUES ('inspection-media', ${photo})`,
      );
      await expect(
        asTech(
          (q) =>
            q`INSERT INTO storage.objects (bucket_id, name) VALUES ('inspection-media', 'reports/f18writes/other.pdf')`,
        ),
      ).rejects.toMatchObject({ code: "42501" });
      expect(
        await asTech(
          (q) => q`UPDATE storage.objects SET name = name WHERE name = ${report} RETURNING id`,
        ),
      ).toHaveLength(0);
      expect(
        await asTech((q) => q`DELETE FROM storage.objects WHERE name = ${report} RETURNING id`),
      ).toHaveLength(0);
      expect(
        await asTech((q) => q`DELETE FROM storage.objects WHERE name = ${photo} RETURNING id`),
      ).toHaveLength(1);
    } finally {
      await sql`DELETE FROM storage.objects WHERE bucket_id = 'inspection-media' AND name IN (${photo}, ${report})`;
    }
  });
  it("preserves existing inspection sync fields on reapplication", async () => {
    const profile = "00000000-0000-4000-8000-000000000183";
    const inspection = "00000000-0000-4000-8000-000000000184";
    await sql`INSERT INTO profiles (id, full_name, email) VALUES (${profile}, 'Existing row', 'existing@example.test')`;
    await sql`INSERT INTO inspections (id, inspector_id) VALUES (${inspection}, ${profile})`;
    try {
      await sql.begin((tx) => tx.unsafe(migration()));
      const [row] =
        await sql`SELECT fcp_report_sync_status, fcp_report_sync_error, fcp_report_sync_updated_at FROM inspections WHERE id = ${inspection}`;
      expect(Object.values(row)).toEqual([null, null, null]);
    } finally {
      await sql`DELETE FROM inspections WHERE id = ${inspection}`;
      await sql`DELETE FROM profiles WHERE id = ${profile}`;
    }
  });
  it("denies browser writes to email history while keeping select unchanged", async () => {
    for (const role of ["anon", "authenticated"]) {
      for (const privilege of ["INSERT", "UPDATE", "DELETE"]) {
        const [row] =
          await sql`SELECT has_table_privilege(${role}, 'public.inspection_emails', ${privilege}) AS has`;
        expect(row.has).toBe(false);
      }
    }
    await expect(
      sql.begin(async (tx) => {
        const q = tx as unknown as postgres.Sql;
        await q`SET LOCAL ROLE authenticated`;
        await q`INSERT INTO inspection_emails DEFAULT VALUES`;
      }),
    ).rejects.toMatchObject({ code: "42501" });
    const selectBefore =
      await sql`SELECT policyname, cmd, qual FROM pg_policies WHERE schemaname = 'public' AND tablename = 'inspection_emails' AND cmd IN ('SELECT', 'ALL') ORDER BY policyname`;
    await sql.begin((tx) => tx.unsafe(migration()));
    const selectAfter =
      await sql`SELECT policyname, cmd, qual FROM pg_policies WHERE schemaname = 'public' AND tablename = 'inspection_emails' AND cmd IN ('SELECT', 'ALL') ORDER BY policyname`;
    expect(selectAfter).toEqual(selectBefore);
    const [owner] =
      await sql`SELECT has_table_privilege(current_user, 'public.inspection_emails', 'INSERT') AS has`;
    expect(owner.has).toBe(true);
  });
  it("rejects inverted storage policies and does not require anon select", async () => {
    const run = () =>
      spawnSync("node", ["scripts/apply-fieldcall-report-sync-migration.mjs", "--check-only"], {
        env: { NODE_ENV: "test", PATH: process.env.PATH, DATABASE_URL: testUrl },
        encoding: "utf8",
      });
    const [selectGrant] =
      await sql`SELECT a.is_grantable FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a JOIN pg_roles r ON r.oid = a.grantee WHERE n.nspname = 'public' AND c.relname = 'inspections' AND r.rolname = 'anon' AND a.privilege_type = 'SELECT'`;
    await sql`REVOKE SELECT ON public.inspections FROM anon`;
    try {
      expect(run().status).toBe(0);
    } finally {
      if (selectGrant?.is_grantable)
        await sql`GRANT SELECT ON public.inspections TO anon WITH GRANT OPTION`;
      else if (selectGrant) await sql`GRANT SELECT ON public.inspections TO anon`;
    }
    // The suite restored this exact policy at setup and restores the prior policy after the suite.
    try {
      await sql`DROP POLICY "inspection-media: authenticated select" ON storage.objects`;
      await sql`CREATE POLICY "inspection-media: authenticated select" ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'inspection-media' AND name LIKE 'reports/%' AND (auth.jwt() ->> 'user_role') IN ('admin', 'office_staff', 'field_tech'))`;
      expect(run().status).toBe(5);
    } finally {
      await sql`DROP POLICY IF EXISTS "inspection-media: authenticated select" ON storage.objects`;
      await sql`CREATE POLICY "inspection-media: authenticated select" ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'inspection-media' AND name NOT LIKE 'reports/%' AND (auth.jwt() ->> 'user_role') IN ('admin', 'office_staff', 'field_tech'))`;
    }
  });
  it("separates inspection and storage work into two short transactions", () => {
    const file = migration();
    const marker = "-- @@SECTION B: storage policy";
    expect(file).toContain(marker);
    const [inspection, storage] = file.split(marker);
    expect(inspection).toContain("SET LOCAL lock_timeout = '5s'");
    expect(storage).toContain("SET LOCAL lock_timeout = '5s'");
    expect(inspection).not.toContain("DROP POLICY");
    const script = readFileSync("scripts/apply-fieldcall-report-sync-migration.mjs", "utf8");
    expect(script).toContain("client.begin((tx) => tx.unsafe(sectionA))");
    expect(script).toContain("client.begin((tx) => tx.unsafe(sectionB))");
  });
});

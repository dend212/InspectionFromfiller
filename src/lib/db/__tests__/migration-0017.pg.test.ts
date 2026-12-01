import { readFileSync } from "node:fs";
import path from "node:path";
import type postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { asAuthenticated, describePg, pgClient } from "@/test/pg";

const MARKER = "-- @@SECTION B: storage policies";
const file = readFileSync(
  path.join(process.cwd(), "src/lib/db/migrations/0017_fieldcall_import.sql"),
  "utf8",
);
const [sectionA, sectionB] = [
  file.slice(0, file.indexOf(MARKER)),
  file.slice(file.indexOf(MARKER)),
];

const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const TECH = "00000000-0000-4000-8000-0000000000b2";
const INSP = "00000000-0000-4000-8000-0000000000c3";
const JOB_1 = "11111111-1111-4111-8111-111111111111";
const JOB_2 = "22222222-2222-4222-8222-222222222222";

const techClaims = { sub: TECH, user_role: "field_tech" };
const adminClaims = { sub: ADMIN, user_role: "admin" };

async function applyBoth(sql: postgres.Sql) {
  await sql.begin((tx) => tx.unsafe(sectionA));
  await sql.begin((tx) => tx.unsafe(sectionB));
}

/** Runs fn and returns the Postgres SQLSTATE it fails with (or null when it succeeds). */
async function sqlstate(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    return (e as { code?: string }).code ?? "unknown";
  }
}

describePg("migration 0017 (real Postgres)", () => {
  const sql = pgClient();

  beforeAll(async () => {
    await applyBoth(sql);
    await sql`DELETE FROM storage.objects`;
    await sql`DELETE FROM inspection_media`;
    await sql`DELETE FROM inspections`;
    await sql`DELETE FROM user_roles`;
    await sql`DELETE FROM profiles`;
    await sql`INSERT INTO profiles (id, full_name, email) VALUES (${ADMIN}, 'Test Admin', 'admin@example.test'), (${TECH}, 'Test Tech', 'tech@example.test')`;
    await sql`INSERT INTO user_roles (user_id, role) VALUES (${ADMIN}, 'admin'), (${TECH}, 'field_tech')`;
    await sql`INSERT INTO inspections (id, inspector_id, form_data) VALUES (${INSP}, ${TECH}, '{"a":1}'::jsonb)`;
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("applies cleanly twice", async () => {
    await applyBoth(sql);
    await applyBoth(sql);
  });

  it("adds the four columns with the expected types, nullability and default", async () => {
    const rows = await sql`
      SELECT table_name, column_name, data_type, is_nullable, column_default
      FROM information_schema.columns WHERE table_schema = 'public'
        AND ((table_name = 'inspections' AND column_name IN ('fcp_job_id','fcp_job_number','fcp_import_issues'))
          OR (table_name = 'inspection_media' AND column_name = 'source_ref'))`;
    const by = Object.fromEntries(rows.map((r) => [`${r.table_name}.${r.column_name}`, r]));
    expect(by["inspections.fcp_job_id"]).toMatchObject({ data_type: "uuid", is_nullable: "YES" });
    expect(by["inspections.fcp_job_number"]).toMatchObject({
      data_type: "text",
      is_nullable: "YES",
    });
    expect(by["inspections.fcp_import_issues"]).toMatchObject({
      data_type: "jsonb",
      is_nullable: "NO",
    });
    expect(String(by["inspections.fcp_import_issues"].column_default)).toContain("'[]'");
    expect(by["inspection_media.source_ref"]).toMatchObject({
      data_type: "text",
      is_nullable: "YES",
    });
  });

  it("fcp_job_id: two NULLs coexist; a duplicate value fails with 23505", async () => {
    const a = "00000000-0000-4000-8000-0000000000d1";
    const b = "00000000-0000-4000-8000-0000000000d2";
    const c = "00000000-0000-4000-8000-0000000000d3";
    await sql`INSERT INTO inspections (id, inspector_id) VALUES (${a}, ${TECH}), (${b}, ${TECH})`;
    await sql`UPDATE inspections SET fcp_job_id = ${JOB_1} WHERE id = ${a}`;
    expect(
      await sqlstate(() => sql`UPDATE inspections SET fcp_job_id = ${JOB_1} WHERE id = ${b}`),
    ).toBe("23505");
    expect(
      await sqlstate(
        () =>
          sql`INSERT INTO inspections (id, inspector_id, fcp_job_id) VALUES (${c}, ${TECH}, ${JOB_1})`,
      ),
    ).toBe("23505");
    await sql`DELETE FROM inspections WHERE id IN (${a}, ${b}, ${c})`;
  });

  it("source_ref: NULLs coexist; duplicate (inspection_id, source_ref) fails 23505; ON CONFLICT DO NOTHING returns 0 rows the second time", async () => {
    await sql`INSERT INTO inspection_media (inspection_id, type, storage_path) VALUES (${INSP}, 'photo', 'p/1'), (${INSP}, 'photo', 'p/2')`;
    const ref = "fcp-item:33333333-3333-4333-8333-333333333333";
    await sql`INSERT INTO inspection_media (inspection_id, type, storage_path, source_ref) VALUES (${INSP}, 'photo', 'p/3', ${ref})`;
    expect(
      await sqlstate(
        () =>
          sql`INSERT INTO inspection_media (inspection_id, type, storage_path, source_ref) VALUES (${INSP}, 'photo', 'p/4', ${ref})`,
      ),
    ).toBe("23505");
    const again = await sql`
      INSERT INTO inspection_media (inspection_id, type, storage_path, source_ref) VALUES (${INSP}, 'photo', 'p/5', ${ref})
      ON CONFLICT (inspection_id, source_ref) DO NOTHING RETURNING id`;
    expect(again).toHaveLength(0);
    await sql`DELETE FROM inspection_media WHERE inspection_id = ${INSP}`;
  });

  it("owner role may set fcp_job_id, fcp_job_number, fcp_import_issues, workiz_job_id", async () => {
    await sql`UPDATE inspections SET fcp_job_id = ${JOB_2}, fcp_job_number = 'J1', fcp_import_issues = '[{"kind":"photo"}]'::jsonb, workiz_job_id = 'W1' WHERE id = ${INSP}`;
    const [row] =
      await sql`SELECT fcp_job_number, workiz_job_id FROM inspections WHERE id = ${INSP}`;
    expect(row).toMatchObject({ fcp_job_number: "J1", workiz_job_id: "W1" });
  });

  it("authenticated owner may update form_data on their draft (1 row)", async () => {
    const rows = await asAuthenticated(
      sql,
      techClaims,
      (tx) =>
        tx`UPDATE inspections SET form_data = '{"b":2}'::jsonb WHERE id = ${INSP} RETURNING id`,
    );
    expect(rows).toHaveLength(1);
  });

  const guarded: Array<[string, string]> = [
    ["fcp_job_id", `fcp_job_id = '${JOB_1}'`],
    ["fcp_job_number", "fcp_job_number = 'J999'"],
    ["fcp_import_issues", "fcp_import_issues = '[]'::jsonb"],
    ["workiz_job_id", "workiz_job_id = 'W999'"],
    ["finalized_pdf_path", "finalized_pdf_path = 'reports/x/y.pdf'"],
    ["customer_email", "customer_email = 'x@example.test'"],
  ];
  it.each(guarded)("authenticated owner may not change %s (42501)", async (_name, assignment) => {
    // fcp_import_issues was set to a non-empty array above, so setting it to [] is a real change
    const code = await sqlstate(() =>
      asAuthenticated(sql, techClaims, (tx) =>
        tx.unsafe(`UPDATE inspections SET ${assignment} WHERE id = '${INSP}'`),
      ),
    );
    expect(code).toBe("42501");
  });

  it("authenticated admin INSERT with fcp_job_id fails 42501; without server columns succeeds", async () => {
    const id1 = "00000000-0000-4000-8000-0000000000e1";
    const id2 = "00000000-0000-4000-8000-0000000000e2";
    expect(
      await sqlstate(() =>
        asAuthenticated(
          sql,
          adminClaims,
          (tx) =>
            tx`INSERT INTO inspections (id, inspector_id, fcp_job_id) VALUES (${id1}, ${ADMIN}, ${JOB_1})`,
        ),
      ),
    ).toBe("42501");
    await asAuthenticated(
      sql,
      adminClaims,
      (tx) => tx`INSERT INTO inspections (id, inspector_id) VALUES (${id2}, ${ADMIN})`,
    );
    await sql`DELETE FROM inspections WHERE id = ${id2}`;
  });

  it("authenticated INSERT into inspection_media with a source_ref fails 42501; without one succeeds", async () => {
    expect(
      await sqlstate(() =>
        asAuthenticated(
          sql,
          techClaims,
          (tx) =>
            tx`INSERT INTO inspection_media (inspection_id, type, storage_path, source_ref) VALUES (${INSP}, 'photo', 'q/1', 'fcp-item:x')`,
        ),
      ),
    ).toBe("42501");
    await asAuthenticated(
      sql,
      techClaims,
      (tx) =>
        tx`INSERT INTO inspection_media (inspection_id, type, storage_path) VALUES (${INSP}, 'photo', 'q/2')`,
    );
    await sql`DELETE FROM inspection_media WHERE inspection_id = ${INSP}`;
  });

  it("storage policies: tech may write inside an inspection folder but not under reports/; role claim required", async () => {
    const ok = `${INSP}/septic-tank/a.jpg`;
    const rep = `reports/${INSP}/report.pdf`;
    const ins = (name: string) => (tx: postgres.TransactionSql) =>
      (tx as unknown as postgres.Sql)`INSERT INTO storage.objects (bucket_id, name) VALUES ('inspection-media', ${name})`;

    await asAuthenticated(sql, techClaims, ins(ok));
    expect(await sqlstate(() => asAuthenticated(sql, techClaims, ins(rep)))).toBe("42501");
    expect(
      await sqlstate(() => asAuthenticated(sql, { sub: TECH }, ins(`${INSP}/septic-tank/b.jpg`))),
    ).toBe("42501");

    // a report object written by the table owner (service-role stand-in)
    await sql`INSERT INTO storage.objects (bucket_id, name) VALUES ('inspection-media', ${rep})`;

    // update / delete under reports/ touch zero rows (RLS hides them), while the tech's own object can be deleted
    const upd = await asAuthenticated(
      sql,
      techClaims,
      (tx) =>
        (tx as unknown as postgres.Sql)`UPDATE storage.objects SET name = name WHERE name = ${rep} RETURNING id`,
    );
    expect(upd).toHaveLength(0);
    const del = await asAuthenticated(
      sql,
      techClaims,
      (tx) =>
        (tx as unknown as postgres.Sql)`DELETE FROM storage.objects WHERE name = ${rep} RETURNING id`,
    );
    expect(del).toHaveLength(0);
    const still = await sql`SELECT 1 FROM storage.objects WHERE name = ${rep}`;
    expect(still).toHaveLength(1);

    // select works with a role claim, returns nothing without one
    const seen = await asAuthenticated(
      sql,
      techClaims,
      (tx) =>
        (tx as unknown as postgres.Sql)`SELECT name FROM storage.objects WHERE bucket_id = 'inspection-media'`,
    );
    expect(seen.length).toBeGreaterThanOrEqual(2);
    const unseen = await asAuthenticated(
      sql,
      { sub: TECH },
      (tx) =>
        (tx as unknown as postgres.Sql)`SELECT name FROM storage.objects WHERE bucket_id = 'inspection-media'`,
    );
    expect(unseen).toHaveLength(0);

    const delOwn = await asAuthenticated(
      sql,
      techClaims,
      (tx) =>
        (tx as unknown as postgres.Sql)`DELETE FROM storage.objects WHERE name = ${ok} RETURNING id`,
    );
    expect(delOwn).toHaveLength(1);
    await sql`DELETE FROM storage.objects`;
  });

  it("both triggers are enabled", async () => {
    const rows =
      await sql`SELECT tgname, tgenabled FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'trg_protect_inspection%'`;
    expect(rows.map((r) => r.tgname).sort()).toEqual([
      "trg_protect_inspection_media_source_ref",
      "trg_protect_inspection_server_columns",
    ]);
    for (const r of rows) expect(r.tgenabled).toBe("O");
  });
});

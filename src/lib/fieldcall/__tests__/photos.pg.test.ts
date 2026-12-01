import { drizzle } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import * as schema from "@/lib/db/schema";
import { createPgSuite, describePg, pgClient, pgSuiteUrl } from "@/test/pg";
import { insertFieldcallPhotoRow, listSourceRefs, sourceRefRowExists } from "../photo-store";

const testUrl = pgSuiteUrl("fieldcall_photos");

const TECH = "00000000-0000-4000-8000-0000000000b2";
const INSP = "00000000-0000-4000-8000-0000000000d4";
const OTHER_INSP = "00000000-0000-4000-8000-0000000000d5";
const REF_A = "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13";
const REF_B = "fcp-item:21489188-103d-4da9-8aeb-5135d1c0165a";

const row = (sourceRef: string, inspectionId = INSP) => ({
  inspectionId,
  type: "photo" as const,
  storagePath: `${inspectionId}/septic-tank/fcp-x-${sourceRef.slice(9, 17)}.jpg`,
  label: "septic-tank",
  description: "Inlet baffle: Present, working (FieldCall J260176)",
  sortOrder: 0,
  sourceRef,
});

// Needs migration 0017 applied in the target database (migration-0017.pg.test.ts does that; so does the apply script)
describePg("FieldCall photo rows (real Postgres)", () => {
  let sql: postgres.Sql;
  let drop: (() => Promise<void>) | undefined;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  beforeAll(async () => {
    drop = await createPgSuite("fieldcall_photos");
    sql = pgClient(testUrl);
    db = drizzle(sql, { schema });
    await sql`DELETE FROM inspection_media WHERE inspection_id IN (${INSP}, ${OTHER_INSP})`;
    await sql`DELETE FROM inspections WHERE id IN (${INSP}, ${OTHER_INSP})`;
    await sql`INSERT INTO profiles (id, full_name, email) VALUES (${TECH}, 'Test Tech', 'tech@example.test') ON CONFLICT (id) DO NOTHING`;
    await sql`INSERT INTO inspections (id, inspector_id, form_data) VALUES (${INSP}, ${TECH}, '{}'::jsonb), (${OTHER_INSP}, ${TECH}, '{}'::jsonb)`;
  }, 120_000);

  afterAll(async () => {
    try {
      if (sql) await sql.end({ timeout: 5 });
    } finally {
      if (drop) await drop();
    }
  }, 120_000);

  it("inserts once, then reports exists for the same (inspection, source_ref)", async () => {
    expect(await insertFieldcallPhotoRow(db, row(REF_A))).toBe("inserted");
    expect(await insertFieldcallPhotoRow(db, row(REF_A))).toBe("exists");
    const rows =
      await sql`SELECT count(*)::int AS n FROM inspection_media WHERE inspection_id = ${INSP} AND source_ref = ${REF_A}`;
    expect(rows[0].n).toBe(1);
  });

  it("a different source_ref on the same inspection inserts; the same ref on another inspection inserts", async () => {
    expect(await insertFieldcallPhotoRow(db, row(REF_B))).toBe("inserted");
    expect(await insertFieldcallPhotoRow(db, row(REF_A, OTHER_INSP))).toBe("inserted");
  });

  it("two racing inserts of the same ref give exactly one row", async () => {
    const REF_C = "fcp-item:a1b2c3d4-0001-4000-8000-000000000001";
    const results = await Promise.all([
      insertFieldcallPhotoRow(db, row(REF_C)),
      insertFieldcallPhotoRow(db, row(REF_C)),
    ]);
    expect(results.sort()).toEqual(["exists", "inserted"]);
  });

  it("sourceRefRowExists is true only for this inspection and this ref", async () => {
    expect(await sourceRefRowExists(db, INSP, REF_A)).toBe(true);
    expect(
      await sourceRefRowExists(db, INSP, "fcp-item:ffffffff-0000-4000-8000-000000000000"),
    ).toBe(false);
    expect(await sourceRefRowExists(db, OTHER_INSP, REF_B)).toBe(false);
  });

  it("listSourceRefs returns only this inspection's FieldCall refs", async () => {
    await sql`INSERT INTO inspection_media (inspection_id, type, storage_path, label) VALUES (${INSP}, 'photo', ${`${INSP}/septic-tank/manual.jpg`}, 'septic-tank')`;
    const refs = await listSourceRefs(db, INSP);
    expect(refs.has(REF_A)).toBe(true);
    expect(refs.has(REF_B)).toBe(true);
    expect([...refs].every((r) => r.startsWith("fcp-item:"))).toBe(true);
    const other = await listSourceRefs(db, OTHER_INSP);
    expect([...other]).toEqual([REF_A]);
  });

  it("the generated SQL names the non-partial unique index columns as the conflict target", async () => {
    const q = db
      .insert(schema.inspectionMedia)
      .values(row("fcp-item:ffffffff-ffff-4fff-8fff-ffffffffffff"))
      .onConflictDoNothing({
        target: [schema.inspectionMedia.inspectionId, schema.inspectionMedia.sourceRef],
      })
      .toSQL();
    expect(q.sql).toContain('on conflict ("inspection_id","source_ref") do nothing');
  });
});

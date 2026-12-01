import { drizzle } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { describePg, PG_URL, pgClient } from "@/test/pg";

// The store modules import the app's shared `db`; point it at the throwaway local Postgres
vi.mock("@/lib/db", async () => {
  if (!PG_URL) return { db: {} };
  const { default: pg } = await import("postgres");
  const { assertLocalPg } = await import("@/test/pg");
  assertLocalPg(PG_URL);
  return { db: drizzle(pg(PG_URL, { prepare: false, max: 4, onnotice: () => {} }), { schema }) };
});

import { onsiteRecordId } from "@/lib/prefill/sources";
import { replacePhotoIssues } from "../import-store";

const TECH = "00000000-0000-4000-8000-0000000000b2";
const INSP = "00000000-0000-4000-8000-0000000000f1";
const ITEM_IN = "89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13";
const ITEM_OUT = "21489188-103d-4da9-8aeb-5135d1c0165a";
const IN = "adeq.tank.inlet_baffle" as const;
const OUT = "adeq.tank.outlet_baffle" as const;
const NOW = "2026-12-01T10:00:00.000Z";

// Needs migration 0017 applied in the target database (migration-0017.pg.test.ts does that)
describePg("import-store against real Postgres", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = pgClient();
    await sql`INSERT INTO profiles (id, full_name, email) VALUES (${TECH}, 'Test Tech', 'tech@example.test') ON CONFLICT (id) DO NOTHING`;
    await sql`DELETE FROM inspection_media WHERE inspection_id = ${INSP}`;
    await sql`DELETE FROM inspections WHERE id = ${INSP}`;
    await sql`INSERT INTO inspections (id, inspector_id, form_data) VALUES (${INSP}, ${TECH}, '{}'::jsonb)`;
  });

  afterAll(async () => {
    await sql`DELETE FROM inspection_media WHERE inspection_id = ${INSP}`;
    await sql`DELETE FROM inspections WHERE id = ${INSP}`;
    await sql.end({ timeout: 5 });
  });

  const issuesOf = async () =>
    (await sql`SELECT fcp_import_issues AS i FROM inspections WHERE id = ${INSP}`)[0].i as Array<{
      kind: string;
      key?: string;
      reason?: string;
    }>;
  const refs = new Map([
    [IN, onsiteRecordId(ITEM_IN)],
    [OUT, onsiteRecordId(ITEM_OUT)],
  ]);

  describe("replacePhotoIssues with two copies that overlapped", () => {
    it("a slower copy's failure for a photo the faster copy already saved adds no issue, and clears the old one", async () => {
      await sql`UPDATE inspections SET fcp_import_issues = ${sql.json([{ kind: "photo", key: IN, reason: "still_copying", at: "t" }])} WHERE id = ${INSP}`;
      await sql`INSERT INTO inspection_media (inspection_id, type, storage_path, label, source_ref) VALUES (${INSP}, 'photo', ${`${INSP}/septic-tank/a.jpg`}, 'septic-tank', ${onsiteRecordId(ITEM_IN)})`;
      await replacePhotoIssues(
        INSP,
        [{ key: IN, status: "failed", reason: "store_failed" }],
        NOW,
        refs,
      );
      expect(await issuesOf()).toEqual([]);
    });

    it("a failure for a photo with no row still records its issue", async () => {
      await replacePhotoIssues(
        INSP,
        [{ key: OUT, status: "failed", reason: "store_failed" }],
        NOW,
        refs,
      );
      expect(await issuesOf()).toEqual([
        { kind: "photo", key: OUT, reason: "store_failed", at: NOW },
      ]);
    });

    it("the same call reports a mix correctly: row exists for inlet (failure ignored), none for outlet (recorded)", async () => {
      await sql`UPDATE inspections SET fcp_import_issues = '[]'::jsonb WHERE id = ${INSP}`;
      await replacePhotoIssues(
        INSP,
        [
          { key: IN, status: "failed", reason: "fetch_failed" },
          { key: OUT, status: "failed", reason: "expired" },
        ],
        NOW,
        refs,
      );
      expect(await issuesOf()).toEqual([{ kind: "photo", key: OUT, reason: "expired", at: NOW }]);
    });

    it("a row that belongs to ANOTHER inspection does not hide the failure", async () => {
      const OTHER = "00000000-0000-4000-8000-0000000000f2";
      await sql`DELETE FROM inspections WHERE id = ${OTHER}`;
      await sql`INSERT INTO inspections (id, inspector_id, form_data) VALUES (${OTHER}, ${TECH}, '{}'::jsonb)`;
      await sql`DELETE FROM inspection_media WHERE inspection_id = ${INSP}`;
      await sql`INSERT INTO inspection_media (inspection_id, type, storage_path, label, source_ref) VALUES (${OTHER}, 'photo', ${`${OTHER}/septic-tank/a.jpg`}, 'septic-tank', ${onsiteRecordId(ITEM_IN)})`;
      await sql`UPDATE inspections SET fcp_import_issues = '[]'::jsonb WHERE id = ${INSP}`;
      await replacePhotoIssues(
        INSP,
        [{ key: IN, status: "failed", reason: "store_failed" }],
        NOW,
        refs,
      );
      expect(await issuesOf()).toEqual([
        { kind: "photo", key: IN, reason: "store_failed", at: NOW },
      ]);
      await sql`DELETE FROM inspection_media WHERE inspection_id = ${OTHER}`;
      await sql`DELETE FROM inspections WHERE id = ${OTHER}`;
    });

    it("without the key-to-row map it behaves as before (every failure is recorded)", async () => {
      await sql`UPDATE inspections SET fcp_import_issues = '[]'::jsonb WHERE id = ${INSP}`;
      await replacePhotoIssues(INSP, [{ key: IN, status: "failed", reason: "undecodable" }], NOW);
      expect(await issuesOf()).toEqual([
        { kind: "photo", key: IN, reason: "undecodable", at: NOW },
      ]);
    });

    it("the row is looked up while the inspection is locked: a copy that inserts its row in between is seen", async () => {
      await sql`UPDATE inspections SET fcp_import_issues = '[]'::jsonb WHERE id = ${INSP}`;
      await sql`DELETE FROM inspection_media WHERE inspection_id = ${INSP}`;
      // The other copy holds the row lock while it inserts its photo row, then commits
      const other = sql.begin(async (tx) => {
        const q = tx as unknown as postgres.Sql;
        await q`SELECT id FROM inspections WHERE id = ${INSP} FOR UPDATE`;
        await new Promise((r) => setTimeout(r, 400));
        await q`INSERT INTO inspection_media (inspection_id, type, storage_path, label, source_ref) VALUES (${INSP}, 'photo', ${`${INSP}/septic-tank/b.jpg`}, 'septic-tank', ${onsiteRecordId(ITEM_IN)})`;
      });
      await new Promise((r) => setTimeout(r, 100));
      await replacePhotoIssues(
        INSP,
        [{ key: IN, status: "failed", reason: "store_failed" }],
        NOW,
        refs,
      );
      await other;
      expect(await issuesOf()).toEqual([]);
    });
  });
});

import { drizzle } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { createPgSuite, describePg, PG_URL, pgClient, pgSuiteUrl } from "@/test/pg";

// The store modules import the app's shared `db`; point it at the throwaway local Postgres
vi.mock("@/lib/db", async () => {
  if (!PG_URL) return { db: {} };
  const { default: pg } = await import("postgres");
  const { assertLocalPg } = await import("@/test/pg");
  const url = pgSuiteUrl("fieldcall_import_store");
  assertLocalPg(url);
  return { db: drizzle(pg(url, { prepare: false, max: 4, onnotice: () => {} }), { schema }) };
});

import { isUniqueViolation } from "@/lib/prefill/db-errors";
import { onsiteRecordId } from "@/lib/prefill/sources";
import {
  type FieldcallInspectionValues,
  findInspectionsByFcpJobIds,
  insertFieldcallInspection,
  loadInspectorCandidates,
  loadLinkedInspection,
  replacePhotoIssues,
  resolveInspector,
} from "../import-store";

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
  let drop: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    drop = await createPgSuite("fieldcall_import_store");
    sql = pgClient(pgSuiteUrl("fieldcall_import_store"));
    await sql`INSERT INTO profiles (id, full_name, email) VALUES (${TECH}, 'Test Tech', 'tech@example.test') ON CONFLICT (id) DO NOTHING`;
    await sql`DELETE FROM inspection_media WHERE inspection_id = ${INSP}`;
    await sql`DELETE FROM inspections WHERE id = ${INSP}`;
    await sql`INSERT INTO inspections (id, inspector_id, form_data) VALUES (${INSP}, ${TECH}, '{}'::jsonb)`;
  }, 120_000);
  afterAll(async () => {
    try {
      if (sql) await sql.end({ timeout: 5 });
    } finally {
      if (drop) await drop();
    }
  }, 120_000);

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

  // ------------------------------------------------------------------ item 10: the helpers on the real schema
  const ADMIN = "00000000-0000-4000-8000-0000000000a1";
  const BOTH = "00000000-0000-4000-8000-0000000000a2"; // admin AND field_tech: must be listed once
  const OFFICE = "00000000-0000-4000-8000-0000000000a3"; // office_staff only
  const NOROLE = "00000000-0000-4000-8000-0000000000a4"; // profile, no role at all
  const GHOST = "00000000-0000-4000-8000-0000000000a5"; // no profile
  const IDS = [ADMIN, BOTH, OFFICE, NOROLE];
  const JOB_A = "3f6ce4db-2fbc-4607-8cb6-69030e616d6b";
  const JOB_B = "9a6ce4db-2fbc-4607-8cb6-69030e616d6b";
  const JOB_C = "1a6ce4db-2fbc-4607-8cb6-69030e616d6b";

  const values = (over: Partial<FieldcallInspectionValues> = {}): FieldcallInspectionValues => ({
    inspectorId: TECH,
    status: "draft",
    formData: { facilityInfo: { facilityAddress: "4821 E Cactus Rd" } },
    fieldProvenance: {},
    facilityAddress: "4821 E Cactus Rd",
    facilityCity: "Scottsdale",
    facilityZip: "85254",
    facilityCounty: null,
    facilityName: null,
    customerEmail: null,
    customerName: null,
    apn: null,
    fcpJobId: JOB_A,
    fcpJobNumber: "J260176",
    fcpImportIssues: [{ kind: "photo", key: IN, reason: "still_copying", at: NOW }],
    ...over,
  });
  const cleanJobs = () =>
    sql`DELETE FROM inspections WHERE fcp_job_id IN (${JOB_A}, ${JOB_B}, ${JOB_C})`;

  describe("against the real schema", () => {
    beforeAll(async () => {
      await cleanJobs();
      await sql`DELETE FROM user_roles WHERE user_id IN ${sql(IDS)}`;
      await sql`DELETE FROM profiles WHERE id IN ${sql(IDS)}`;
      await sql`INSERT INTO profiles (id, full_name, email) VALUES
        (${ADMIN}, 'Zed Admin', 'zed@example.test'), (${BOTH}, 'Amy Both', 'amy@example.test'),
        (${OFFICE}, 'Olive Office', 'olive@example.test'), (${NOROLE}, 'Nora NoRole', 'nora@example.test')`;
      await sql`INSERT INTO user_roles (user_id, role) VALUES (${TECH}, 'field_tech') ON CONFLICT DO NOTHING`;
      await sql`INSERT INTO user_roles (user_id, role) VALUES
        (${ADMIN}, 'admin'), (${BOTH}, 'admin'), (${BOTH}, 'field_tech'), (${OFFICE}, 'office_staff')`;
    });
    afterAll(async () => {
      await cleanJobs();
      await sql`DELETE FROM user_roles WHERE user_id IN ${sql(IDS)}`;
      await sql`DELETE FROM profiles WHERE id IN ${sql(IDS)}`;
    });

    describe("insertFieldcallInspection under a real race", () => {
      it("two concurrent inserts for one FieldCall job id: exactly one row, the loser gets the unique violation, and the winner's draft is found", async () => {
        const results = await Promise.allSettled([
          insertFieldcallInspection(values({ inspectorId: TECH })),
          insertFieldcallInspection(values({ inspectorId: ADMIN })),
        ]);
        const won = results.filter((r) => r.status === "fulfilled");
        const lost = results.filter((r) => r.status === "rejected");
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        // Drizzle wraps the driver error; the helper the route uses still sees the unique violation
        expect(isUniqueViolation((lost[0] as PromiseRejectedResult).reason)).toBe(true);
        const rows = await sql`SELECT id FROM inspections WHERE fcp_job_id = ${JOB_A}`;
        expect(rows).toHaveLength(1);
        const winnerId = (won[0] as PromiseFulfilledResult<string>).value;
        expect(rows[0].id).toBe(winnerId);
        const found = await findInspectionsByFcpJobIds([JOB_A]);
        expect(found.map((r) => r.id)).toEqual([winnerId]);
      });
      it("stores every column the import sets, and the issues as a JSON array", async () => {
        const id = await insertFieldcallInspection(
          values({ fcpJobId: JOB_B, fcpJobNumber: "J2", customerEmail: "pat@example.test" }),
        );
        const [row] = await sql`SELECT * FROM inspections WHERE id = ${id}`;
        expect(row).toMatchObject({
          inspector_id: TECH,
          status: "draft",
          fcp_job_id: JOB_B,
          fcp_job_number: "J2",
          facility_city: "Scottsdale",
          customer_email: "pat@example.test",
        });
        expect(row.fcp_import_issues).toEqual([
          { kind: "photo", key: IN, reason: "still_copying", at: NOW },
        ]);
        expect(row.form_data).toEqual({ facilityInfo: { facilityAddress: "4821 E Cactus Rd" } });
      });
      it("a job number over 32 characters is refused by the database check (the mapper cuts it first)", async () => {
        await expect(
          insertFieldcallInspection(values({ fcpJobId: JOB_C, fcpJobNumber: "J".repeat(33) })),
        ).rejects.toBeTruthy();
      });
    });

    describe("findInspectionsByFcpJobIds", () => {
      it("returns the linked rows with id, inspector, status and job id", async () => {
        const rows = await findInspectionsByFcpJobIds([JOB_A, JOB_B, JOB_C]);
        expect(rows.map((r) => r.fcpJobId).sort()).toEqual([JOB_A, JOB_B].sort());
        const b = rows.find((r) => r.fcpJobId === JOB_B);
        expect(b).toMatchObject({ inspectorId: TECH, status: "draft" });
      });
      it("matches an upper-case id, ignores ids that are not UUIDs, and makes no query for none", async () => {
        const rows = await findInspectionsByFcpJobIds([
          JOB_B.toUpperCase(),
          "not-a-uuid",
          "'; DROP TABLE inspections; --",
        ]);
        expect(rows.map((r) => r.fcpJobId)).toEqual([JOB_B]);
        expect(await findInspectionsByFcpJobIds([])).toEqual([]);
        expect(await findInspectionsByFcpJobIds(["nope"])).toEqual([]);
      });
      it("never returns inspections that have no FieldCall link", async () => {
        expect(await findInspectionsByFcpJobIds([INSP])).toEqual([]);
      });
    });

    describe("loadInspectorCandidates", () => {
      it("lists admin and field_tech profiles once each, sorted by name; office_staff-only and role-less profiles are not listed", async () => {
        const list = await loadInspectorCandidates();
        const mine = list.filter((p) => IDS.includes(p.id));
        expect(mine.map((p) => p.fullName)).toEqual(["Amy Both", "Zed Admin"]);
        expect(list.filter((p) => p.id === BOTH)).toHaveLength(1);
        expect(list.some((p) => p.id === OFFICE || p.id === NOROLE)).toBe(false);
        const names = list.map((p) => p.fullName);
        expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
      });
    });

    describe("resolveInspector", () => {
      it("accepts a chosen admin, a chosen field_tech, and a person with both roles", async () => {
        expect(await resolveInspector(ADMIN)).toEqual({ id: ADMIN, fullName: "Zed Admin" });
        expect(await resolveInspector(TECH)).toMatchObject({ id: TECH });
        expect(await resolveInspector(BOTH)).toEqual({ id: BOTH, fullName: "Amy Both" });
      });
      it("the default inspector needs a role too: an office_staff-only default and a role-less default are refused", async () => {
        expect(await resolveInspector(OFFICE)).toBeNull();
        expect(await resolveInspector(NOROLE)).toBeNull();
      });
      it("refuses an unknown id", async () => {
        expect(await resolveInspector(GHOST)).toBeNull();
      });
    });

    describe("loadLinkedInspection", () => {
      it("returns the link columns and the issue list of an imported draft", async () => {
        const [b] = await findInspectionsByFcpJobIds([JOB_B]);
        const row = await loadLinkedInspection(b.id);
        expect(row).toEqual({
          id: b.id,
          inspectorId: TECH,
          status: "draft",
          fcpJobId: JOB_B,
          fcpJobNumber: "J2",
          fcpImportIssues: [{ kind: "photo", key: IN, reason: "still_copying", at: NOW }],
        });
      });
      it("returns an inspection without a link with null columns and an empty list, and null for a missing id", async () => {
        const row = await loadLinkedInspection(INSP);
        expect(row).toMatchObject({ id: INSP, fcpJobId: null, fcpJobNumber: null });
        expect(Array.isArray(row?.fcpImportIssues)).toBe(true);
        expect(await loadLinkedInspection("00000000-0000-4000-8000-0000000000ff")).toBeNull();
      });
    });
  });
});

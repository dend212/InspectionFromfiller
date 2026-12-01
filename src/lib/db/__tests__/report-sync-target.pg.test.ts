import type postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPgSuite, describePg, pgClient, pgSuiteUrl } from "@/test/pg";

const testUrl = pgSuiteUrl("report_sync_target");

describePg("report sync target query", () => {
  let sql: postgres.Sql;
  let restore: (() => Promise<void>) | undefined;
  let ownsFixtures = false;
  const oldDatabaseUrl = process.env.DATABASE_URL;
  const profile = "00000000-0000-4000-8000-000000000191";
  const id = "00000000-0000-4000-8000-000000000192";
  const completedAt = new Date("2026-01-01T12:00:00Z");
  beforeAll(async () => {
    restore = await createPgSuite("report_sync_target");
    sql = pgClient(testUrl);
    process.env.DATABASE_URL = testUrl;
    const reservedProfiles = await sql`SELECT id FROM profiles WHERE id = ${profile}`;
    const reservedInspections = await sql`SELECT id FROM inspections WHERE id = ${id}`;
    if (reservedProfiles.length || reservedInspections.length)
      throw new Error("Reserved report sync fixtures are already in use");
    ownsFixtures = true;
    await sql`INSERT INTO profiles (id, full_name, email) VALUES (${profile}, 'Original sender', 'sender@example.test')`;
    await sql`INSERT INTO inspections (id, inspector_id, completed_at) VALUES (${id}, ${profile}, ${completedAt})`;
  }, 120_000);
  afterAll(async () => {
    try {
      if (sql && ownsFixtures) {
        await sql`DELETE FROM inspection_emails WHERE inspection_id = ${id}`;
        await sql`DELETE FROM inspections WHERE id = ${id}`;
        await sql`DELETE FROM profiles WHERE id = ${profile}`;
      }
    } finally {
      if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = oldDatabaseUrl;
      try {
        if (sql) await sql.end({ timeout: 5 });
      } finally {
        if (restore) await restore();
      }
    }
  }, 120_000);
  it("selects only emails at or after finalization", async () => {
    const { loadReportSyncTarget } = await import("@/lib/fieldcall/report-sync");
    const sent = async (date: Date) => {
      await sql`DELETE FROM inspection_emails WHERE inspection_id = ${id}`;
      await sql`INSERT INTO inspection_emails (inspection_id, recipient_email, subject, sent_by, sent_at) VALUES (${id}, 'test@example.test', 'test', ${profile}, ${date})`;
    };
    await sent(new Date(completedAt.getTime() - 1000));
    expect((await loadReportSyncTarget(id))?.sentAt).toBeNull();
    await sent(completedAt);
    const equal = await loadReportSyncTarget(id);
    expect(equal?.sentByName).toBe("Original sender");
    expect(equal?.completedAt).toBeInstanceOf(Date);
    await sent(new Date(completedAt.getTime() + 1000));
    expect((await loadReportSyncTarget(id))?.sentAt).toBeTruthy();
  });
  it("persists sync outcomes against the same completed timestamp", async () => {
    const { loadReportSyncTarget, syncReportToFieldcall } = await import(
      "@/lib/fieldcall/report-sync"
    );
    await sql`UPDATE inspections SET fcp_job_id = ${id}, finalized_pdf_path = ${`reports/${id}/report.pdf`} WHERE id = ${id}`;
    const target = await loadReportSyncTarget(id);
    const row = {
      id,
      fcpJobId: id,
      finalizedPdfPath: `reports/${id}/report.pdf`,
      completedAt: target!.completedAt,
      facilityAddress: null,
    };
    await syncReportToFieldcall(
      {
        inspectionId: id,
        sentByName: "Office",
        expectedCompletedAt: target!.completedAt,
        deadline: Date.now() + 10000,
      },
      {
        load: async () => row,
        download: async () => new TextEncoder().encode("%PDF-test"),
        sign: async () => "https://example.test/test",
        put: async () => ({
          reportSentAt: "2026-01-01T00:00:00Z",
          alreadySent: false,
          pdf: "stored",
        }),
      },
    );
    const [actual] = await sql`SELECT fcp_report_sync_status FROM inspections WHERE id = ${id}`;
    expect(actual.fcp_report_sync_status).toBe("done");
    await sql`UPDATE inspections SET completed_at = completed_at + interval '1 minute', fcp_report_sync_status = NULL WHERE id = ${id}`;
    await syncReportToFieldcall(
      {
        inspectionId: id,
        sentByName: "Office",
        expectedCompletedAt: target!.completedAt,
        deadline: Date.now() + 10000,
      },
      {
        load: async () => row,
        download: async () => new TextEncoder().encode("%PDF-test"),
        sign: async () => "https://example.test/test",
        put: async () => ({
          reportSentAt: "2026-01-01T00:00:00Z",
          alreadySent: false,
          pdf: "stored",
        }),
      },
    );
    const [superseded] = await sql`SELECT fcp_report_sync_status FROM inspections WHERE id = ${id}`;
    expect(superseded.fcp_report_sync_status).toBeNull();
  });
  it("does not mark a reopened inspection pending", async () => {
    const { loadReportSyncTarget, markReportSyncPending } = await import(
      "@/lib/fieldcall/report-sync"
    );
    await sql`UPDATE inspections SET fcp_job_id = ${id}, finalized_pdf_path = ${`reports/${id}/report.pdf`}, completed_at = now(), fcp_report_sync_status = NULL WHERE id = ${id}`;
    const old = (await loadReportSyncTarget(id))!.completedAt;
    await sql`UPDATE inspections SET finalized_pdf_path = NULL, completed_at = NULL WHERE id = ${id}`;
    await markReportSyncPending(id, old);
    const [row] = await sql`SELECT fcp_report_sync_status FROM inspections WHERE id = ${id}`;
    expect(row.fcp_report_sync_status).toBeNull();
  });
  it("does not replace a completed sync with a later failure for the same finalization", async () => {
    const { loadReportSyncTarget, markReportSyncPending, syncReportToFieldcall } = await import(
      "@/lib/fieldcall/report-sync"
    );
    await sql`UPDATE inspections SET fcp_job_id = ${id}, finalized_pdf_path = ${`reports/${id}/report.pdf`}, completed_at = date_trunc('milliseconds', now()), fcp_report_sync_status = 'done' WHERE id = ${id}`;
    const target = (await loadReportSyncTarget(id))!;
    await markReportSyncPending(id, target.completedAt);
    await syncReportToFieldcall(
      {
        inspectionId: id,
        sentByName: "Office",
        expectedCompletedAt: target.completedAt,
        deadline: Date.now() + 10000,
      },
      {
        load: async () => ({
          id,
          fcpJobId: id,
          finalizedPdfPath: `reports/${id}/report.pdf`,
          completedAt: target.completedAt,
          facilityAddress: null,
        }),
        download: async () => {
          throw new Error("missing");
        },
      },
    );
    const [row] = await sql`SELECT fcp_report_sync_status FROM inspections WHERE id = ${id}`;
    expect(row.fcp_report_sync_status).toBe("done");
  });
});

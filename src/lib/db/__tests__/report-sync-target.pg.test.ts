import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.IFF_PG_URL;
const suite = url ? describe : describe.skip;
suite("report sync target query", () => {
  const sql = postgres(url || "", { max: 1 });
  const profile = "00000000-0000-4000-8000-000000000191";
  const id = "00000000-0000-4000-8000-000000000192";
  const completedAt = new Date("2026-01-01T12:00:00Z");
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    await sql`INSERT INTO profiles (id, full_name, email) VALUES (${profile}, 'Original sender', 'sender@example.test')`;
    await sql`INSERT INTO inspections (id, inspector_id, completed_at) VALUES (${id}, ${profile}, ${completedAt})`;
  });
  afterAll(async () => {
    await sql`DELETE FROM inspection_emails WHERE inspection_id = ${id}`;
    await sql`DELETE FROM inspections WHERE id = ${id}`;
    await sql`DELETE FROM profiles WHERE id = ${profile}`;
    await sql.end();
  });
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
});

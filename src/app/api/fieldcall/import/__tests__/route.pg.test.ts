import { drizzle } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { fullPayload, JOB_ID } from "@/lib/fieldcall/__tests__/fixtures";
import { ADEQ_KEYS } from "@/lib/fieldcall/contract";
import type { FieldcallPayloadResult } from "@/lib/fieldcall/schema";
import { createPgSuite, describePg, PG_URL, pgClient, pgSuiteUrl } from "@/test/pg";

// The real import store and the real database (the throwaway local Postgres); everything outside is faked
const h = vi.hoisted(() => ({
  getUser: vi.fn(),
  getUserRole: vi.fn(),
  getPayload: vi.fn(),
  copy: vi.fn(),
  after: vi.fn(),
  runPrefill: vi.fn(),
}));

vi.mock("@/lib/db", async () => {
  if (!PG_URL) return { db: {} };
  const { default: pg } = await import("postgres");
  const { assertLocalPg } = await import("@/test/pg");
  const url = pgSuiteUrl("fieldcall_import_route");
  assertLocalPg(url);
  return { db: drizzle(pg(url, { prepare: false, max: 6, onnotice: () => {} }), { schema }) };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({ auth: { getUser: h.getUser } }),
}));
vi.mock("@/lib/supabase/auth-helpers", () => ({ getUserRole: h.getUserRole }));
vi.mock("@/lib/fieldcall/config", () => ({
  getFieldcallConfig: () => ({
    defaultInspectorId: "00000000-0000-4000-8000-0000000000a1",
    base: "https://fcp.example.test",
    mediaOrigin: "https://media.example.test",
  }),
}));
vi.mock("@/lib/fieldcall/client", () => ({ getFieldcallPayload: h.getPayload }));
vi.mock("@/lib/fieldcall/photos", () => ({
  copyFieldcallPhotos: h.copy,
  createPhotoCopyDeps: () => ({}),
}));
vi.mock("@/lib/prefill/run-prefill", () => ({ runPrefill: h.runPrefill }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: h.after,
}));

import { __resetRateLimitForTests } from "@/lib/fieldcall/rate-limit";
import { POST } from "../route";

const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const OFFICE = "00000000-0000-4000-8000-0000000000a3";
const OFFICE_2 = "00000000-0000-4000-8000-0000000000a6";

const post = () =>
  new Request("http://localhost/api/fieldcall/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId: JOB_ID }),
  });

describePg("POST /api/fieldcall/import against real Postgres", () => {
  let sql: postgres.Sql;
  let drop: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    drop = await createPgSuite("fieldcall_import_route");
    sql = pgClient(pgSuiteUrl("fieldcall_import_route"));
    await sql`DELETE FROM inspections WHERE fcp_job_id = ${JOB_ID}`;
    await sql`DELETE FROM user_roles WHERE user_id IN (${ADMIN}, ${OFFICE}, ${OFFICE_2})`;
    await sql`DELETE FROM profiles WHERE id IN (${ADMIN}, ${OFFICE}, ${OFFICE_2})`;
    await sql`INSERT INTO profiles (id, full_name, email) VALUES
      (${ADMIN}, 'Daniel Endres', 'daniel@example.test'), (${OFFICE}, 'Olive Office', 'olive@example.test'),
      (${OFFICE_2}, 'Otto Office', 'otto@example.test')`;
    await sql`INSERT INTO user_roles (user_id, role) VALUES (${ADMIN}, 'admin'), (${OFFICE}, 'office_staff'), (${OFFICE_2}, 'office_staff')`;
  }, 120_000);
  afterAll(async () => {
    try {
      if (sql) await sql.end({ timeout: 5 });
    } finally {
      if (drop) await drop();
    }
  }, 120_000);

  beforeEach(async () => {
    vi.clearAllMocks();
    __resetRateLimitForTests();
    await sql`DELETE FROM inspections WHERE fcp_job_id = ${JOB_ID}`;
    h.getUserRole.mockResolvedValue("office_staff");
    h.copy.mockResolvedValue([
      { key: ADEQ_KEYS.inletBaffle, status: "copied" },
      { key: ADEQ_KEYS.outletBaffle, status: "copied" },
    ]);
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("two people importing the same job at once: one draft, the loser is answered with the winner's draft", async () => {
    // Both requests have passed the 'already imported?' check when either reaches FieldCall,
    // so both really try to INSERT; the unique index on fcp_job_id decides
    let arrived = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    h.getPayload.mockImplementation(async (): Promise<FieldcallPayloadResult> => {
      arrived += 1;
      if (arrived === 2) release();
      await gate;
      return {
        kind: "full",
        payload: fullPayload(),
        jobUrl: `https://fcp.example.test/jobs/${JOB_ID}`,
      };
    });
    h.getUser
      .mockResolvedValueOnce({
        data: {
          user: {
            id: OFFICE,
            email: "olive@example.test",
            email_confirmed_at: "2026-01-01T00:00:00Z",
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          user: {
            id: OFFICE_2,
            email: "otto@example.test",
            email_confirmed_at: "2026-01-01T00:00:00Z",
          },
        },
      });

    const [a, b] = await Promise.all([POST(post()), POST(post())]);
    expect(arrived).toBe(2);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const created = (a.status === 201 ? a : b) as Response;
    const existing = (a.status === 201 ? b : a) as Response;
    const winner = await created.json();
    const loser = await existing.json();

    expect(loser).toEqual({ existing: true, inspectionId: winner.inspectionId, status: "draft" });
    const rows = await sql`SELECT id, inspector_id FROM inspections WHERE fcp_job_id = ${JOB_ID}`;
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(winner.inspectionId);
    expect(rows[0].inspector_id).toBe(ADMIN); // the default inspector of record
    const runs =
      await sql`SELECT count(*)::int AS n FROM inspection_prefill_runs WHERE inspection_id = ${winner.inspectionId}`;
    expect(runs[0].n).toBe(1);
    // only the winner copied photos
    expect(h.copy).toHaveBeenCalledTimes(1);
  });

  it("a double click by one person: same outcome", async () => {
    h.getPayload.mockResolvedValue({
      kind: "full",
      payload: fullPayload(),
      jobUrl: `https://fcp.example.test/jobs/${JOB_ID}`,
    });
    h.getUser.mockResolvedValue({
      data: {
        user: {
          id: OFFICE,
          email: "olive@example.test",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
    });
    const results = await Promise.all([POST(post()), POST(post())]);
    const bodies = await Promise.all(results.map((r) => r.json()));
    const ids = new Set(bodies.map((b) => b.inspectionId));
    expect(ids.size).toBe(1);
    const rows = await sql`SELECT id FROM inspections WHERE fcp_job_id = ${JOB_ID}`;
    expect(rows).toHaveLength(1);
  });

  it("the stored draft carries the 'still copying' markers until the copy result replaces them", async () => {
    h.getPayload.mockResolvedValue({
      kind: "full",
      payload: fullPayload(),
      jobUrl: `https://fcp.example.test/jobs/${JOB_ID}`,
    });
    h.getUser.mockResolvedValue({
      data: {
        user: {
          id: OFFICE,
          email: "olive@example.test",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
    });
    let seen: unknown[] = [];
    h.copy.mockImplementation(async () => {
      // the function could be killed right here: this is what stays behind
      const [row] =
        await sql`SELECT fcp_import_issues AS i FROM inspections WHERE fcp_job_id = ${JOB_ID}`;
      seen = row.i;
      const [run] =
        await sql`SELECT count(*)::int AS n FROM inspection_prefill_runs r JOIN inspections i ON i.id = r.inspection_id WHERE i.fcp_job_id = ${JOB_ID}`;
      expect(run.n).toBe(1);
      return [
        { key: ADEQ_KEYS.inletBaffle, status: "copied" },
        { key: ADEQ_KEYS.outletBaffle, status: "copied" },
      ];
    });
    expect((await POST(post())).status).toBe(201);
    expect(seen.filter((i) => (i as { reason?: string }).reason === "still_copying")).toHaveLength(
      2,
    );
    const [after] =
      await sql`SELECT fcp_import_issues AS i FROM inspections WHERE fcp_job_id = ${JOB_ID}`;
    expect(after.i.some((i: { reason?: string }) => i.reason === "still_copying")).toBe(false);
  });
});

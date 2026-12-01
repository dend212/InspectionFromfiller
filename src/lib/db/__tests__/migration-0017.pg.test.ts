import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  asAuthenticated,
  assertLocalPg,
  createPgSuite,
  describePg,
  pgClient,
  pgSuiteUrl,
} from "@/test/pg";

const testUrl = pgSuiteUrl("migration_0017");

const MARKER_B = "-- @@SECTION B: storage policies";
const MARKER_C = "-- @@SECTION C: browser write privileges";
const file = readFileSync(
  path.join(process.cwd(), "src/lib/db/migrations/0017_fieldcall_import.sql"),
  "utf8",
);
const [sectionA, sectionB, sectionC] = [
  file.slice(0, file.indexOf(MARKER_B)),
  file.slice(file.indexOf(MARKER_B), file.indexOf(MARKER_C)),
  file.slice(file.indexOf(MARKER_C)),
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
  await sql.begin((tx) => tx.unsafe(sectionC));
}

/** A minimal environment for the apply script: nothing from the real one, so no real URL can leak in */
const scriptEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => ({
  NODE_ENV: "test",
  PATH: process.env.PATH ?? "",
  ...extra,
});

const TABLES = "public.inspections, public.inspection_media";
/** The two triggers are defence in depth; to test them on their own the browser roles get write grants back. */
async function grantBrowserWrites(sql: postgres.Sql) {
  await sql.unsafe(`GRANT INSERT, UPDATE, DELETE ON ${TABLES} TO anon, authenticated`);
}
async function revokeBrowserWrites(sql: postgres.Sql) {
  await sql.begin((tx) => tx.unsafe(sectionC));
}
async function asAnon<T>(sql: postgres.Sql, fn: (tx: postgres.Sql) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    const q = tx as unknown as postgres.Sql;
    await q`SET LOCAL ROLE anon`;
    return fn(q);
  }) as Promise<T>;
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
  // describePg still runs this body when skipped, so the client is created lazily in beforeAll
  let sql: postgres.Sql;
  let restore: (() => Promise<void>) | undefined;
  let ownsFixtures = false;

  beforeAll(async () => {
    restore = await createPgSuite("migration_0017");
    sql = pgClient(testUrl);
    const reservedProfiles = await sql`SELECT id FROM profiles WHERE id IN (${ADMIN}, ${TECH})`;
    const reservedObjects =
      await sql`SELECT id FROM storage.objects WHERE bucket_id = 'inspection-media' AND name IN (${`${INSP}/septic-tank/a.jpg`}, ${`reports/${INSP}/report.pdf`})`;
    if (reservedProfiles.length || reservedObjects.length)
      throw new Error("Reserved migration test fixtures are already in use");
    ownsFixtures = true;
    await applyBoth(sql);
    await sql`INSERT INTO profiles (id, full_name, email) VALUES (${ADMIN}, 'Test Admin', 'admin@example.test'), (${TECH}, 'Test Tech', 'tech@example.test')`;
    await sql`INSERT INTO user_roles (user_id, role) VALUES (${ADMIN}, 'admin'), (${TECH}, 'field_tech')`;
    await sql`INSERT INTO inspections (id, inspector_id, form_data) VALUES (${INSP}, ${TECH}, '{"a":1}'::jsonb)`;
  }, 120_000);

  afterAll(async () => {
    try {
      if (sql && ownsFixtures) {
        await sql`DELETE FROM storage.objects WHERE bucket_id = 'inspection-media' AND name IN (${`${INSP}/septic-tank/a.jpg`}, ${`reports/${INSP}/report.pdf`})`;
        await sql`DELETE FROM inspection_media WHERE inspection_id IN (SELECT id FROM inspections WHERE inspector_id IN (${ADMIN}, ${TECH}))`;
        await sql`DELETE FROM inspections WHERE inspector_id IN (${ADMIN}, ${TECH})`;
        await sql`DELETE FROM user_roles WHERE user_id IN (${ADMIN}, ${TECH})`;
        await sql`DELETE FROM profiles WHERE id IN (${ADMIN}, ${TECH})`;
      }
    } finally {
      try {
        if (sql) await sql.end({ timeout: 5 });
      } finally {
        if (restore) await restore();
      }
    }
  }, 120_000);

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

  describe("triggers on their own (browser write grants temporarily restored)", () => {
    beforeAll(() => grantBrowserWrites(sql));
    afterAll(() => revokeBrowserWrites(sql));

    it("authenticated owner may update form_data on their draft (1 row) once writes are granted back", async () => {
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

    it("authenticated UPDATE of source_ref never changes it: no UPDATE policy hides the row, and with a permissive policy the trigger refuses (42501)", async () => {
      const mid = "00000000-0000-4000-8000-0000000000f1";
      await sql`INSERT INTO inspection_media (id, inspection_id, type, storage_path, source_ref) VALUES (${mid}, ${INSP}, 'photo', 'sr/1', 'fcp-item:a')`;
      const upd = (tx: postgres.Sql) =>
        tx`UPDATE inspection_media SET source_ref = 'fcp-item:b' WHERE id = ${mid} RETURNING id`;

      // as shipped there is no UPDATE policy on inspection_media, so RLS hides the row
      expect(await asAuthenticated(sql, techClaims, upd)).toHaveLength(0);

      // with a deliberately permissive policy the trigger is what stops it
      await sql`CREATE POLICY tmp_media_update ON inspection_media FOR UPDATE TO authenticated USING (true) WITH CHECK (true)`;
      try {
        const err = await asAuthenticated(sql, techClaims, upd).then(
          () => null,
          (e) => e as { code?: string; message?: string },
        );
        expect(err?.code).toBe("42501");
        expect(err?.message).toContain("server-managed column");
      } finally {
        await sql`DROP POLICY tmp_media_update ON inspection_media`;
      }
      const [row] = await sql`SELECT source_ref FROM inspection_media WHERE id = ${mid}`;
      expect(row.source_ref).toBe("fcp-item:a");
      await sql`DELETE FROM inspection_media WHERE id = ${mid}`;
    });

    it("anon is blocked by the trigger when it tries to set a server column", async () => {
      const err = await asAnon(
        sql,
        (tx) =>
          tx`INSERT INTO inspections (id, inspector_id, fcp_job_id) VALUES ('00000000-0000-4000-8000-0000000000f2', ${TECH}, ${JOB_1})`,
      ).catch((e) => e as { code?: string; message?: string });
      expect((err as { code?: string }).code).toBe("42501");
    });
  });

  it("storage policies: tech may write inside an inspection folder but not under reports/; role claim required", async () => {
    const ok = `${INSP}/septic-tank/a.jpg`;
    const rep = `reports/${INSP}/report.pdf`;
    const ins = (name: string) => (tx: postgres.Sql) =>
      tx`INSERT INTO storage.objects (bucket_id, name) VALUES ('inspection-media', ${name})`;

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
      (tx) => tx`UPDATE storage.objects SET name = name WHERE name = ${rep} RETURNING id`,
    );
    expect(upd).toHaveLength(0);
    const del = await asAuthenticated(
      sql,
      techClaims,
      (tx) => tx`DELETE FROM storage.objects WHERE name = ${rep} RETURNING id`,
    );
    expect(del).toHaveLength(0);
    const still = await sql`SELECT 1 FROM storage.objects WHERE name = ${rep}`;
    expect(still).toHaveLength(1);

    // select works with a role claim, returns nothing without one
    const seen = await asAuthenticated(
      sql,
      techClaims,
      (tx) => tx`SELECT name FROM storage.objects WHERE bucket_id = 'inspection-media'`,
    );
    expect(seen.length).toBeGreaterThanOrEqual(2);
    const unseen = await asAuthenticated(
      sql,
      { sub: TECH },
      (tx) => tx`SELECT name FROM storage.objects WHERE bucket_id = 'inspection-media'`,
    );
    expect(unseen).toHaveLength(0);

    const delOwn = await asAuthenticated(
      sql,
      techClaims,
      (tx) => tx`DELETE FROM storage.objects WHERE name = ${ok} RETURNING id`,
    );
    expect(delOwn).toHaveLength(1);
    await sql`DELETE FROM storage.objects WHERE bucket_id = 'inspection-media' AND name IN (${ok}, ${rep})`;
  });

  describe("section C: the browser roles have no write privileges on the two tables", () => {
    const tables = ["inspections", "inspection_media"];
    const privs = ["INSERT", "UPDATE", "DELETE"];

    it.each(
      tables.flatMap((t) => privs.map((p) => [t, p] as const)),
    )("anon and authenticated do not hold %s %s", async (t, p) => {
      for (const role of ["anon", "authenticated"]) {
        const [r] = await sql`SELECT has_table_privilege(${role}, ${`public.${t}`}, ${p}) AS has`;
        expect(r.has).toBe(false);
      }
    });

    it("SELECT is untouched for anon and authenticated", async () => {
      for (const t of tables) {
        for (const role of ["anon", "authenticated"]) {
          const [r] =
            await sql`SELECT has_table_privilege(${role}, ${`public.${t}`}, 'SELECT') AS has`;
          expect(r.has).toBe(true);
        }
      }
    });

    const permissionDenied = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
        return null;
      } catch (e) {
        const err = e as { code?: string; message?: string };
        return `${err.code}:${err.message}`;
      }
    };

    it("authenticated INSERT, UPDATE and DELETE on inspections fail with permission denied", async () => {
      const id = "00000000-0000-4000-8000-0000000000aa";
      for (const run of [
        (tx: postgres.Sql) =>
          tx`INSERT INTO inspections (id, inspector_id) VALUES (${id}, ${ADMIN})`,
        (tx: postgres.Sql) => tx`UPDATE inspections SET form_data = '{}'::jsonb WHERE id = ${INSP}`,
        (tx: postgres.Sql) => tx`DELETE FROM inspections WHERE id = ${INSP}`,
      ]) {
        const r = await permissionDenied(() => asAuthenticated(sql, adminClaims, run));
        expect(r).toMatch(/^42501:permission denied for table inspections/);
      }
    });

    it("a forged storage_path insert, an update and an upsert on inspection_media fail with permission denied", async () => {
      const forged = (tx: postgres.Sql) =>
        tx`INSERT INTO inspection_media (inspection_id, type, storage_path) VALUES (${INSP}, 'photo', 'reports/other/report.pdf')`;
      const upsert = (tx: postgres.Sql) =>
        tx`INSERT INTO inspection_media (inspection_id, type, storage_path, source_ref) VALUES (${INSP}, 'photo', 'x/1', NULL)
           ON CONFLICT (inspection_id, source_ref) DO UPDATE SET storage_path = 'reports/other/report.pdf'`;
      const upd = (tx: postgres.Sql) => tx`UPDATE inspection_media SET storage_path = 'x/2'`;
      const del = (tx: postgres.Sql) => tx`DELETE FROM inspection_media`;
      for (const run of [forged, upsert, upd, del]) {
        const r = await permissionDenied(() => asAuthenticated(sql, techClaims, run));
        expect(r).toMatch(/^42501:permission denied for table inspection_media/);
      }
      expect(
        await sql`SELECT 1 FROM inspection_media WHERE storage_path LIKE 'reports/%'`,
      ).toHaveLength(0);
    });

    it("anon cannot write either table", async () => {
      const r1 = await permissionDenied(() =>
        asAnon(
          sql,
          (tx) =>
            tx`INSERT INTO inspection_media (inspection_id, type, storage_path) VALUES (${INSP}, 'photo', 'z/1')`,
        ),
      );
      const r2 = await permissionDenied(() =>
        asAnon(sql, (tx) => tx`UPDATE inspections SET form_data = '{}'::jsonb`),
      );
      expect(r1).toMatch(/^42501:permission denied/);
      expect(r2).toMatch(/^42501:permission denied/);
    });

    it("authenticated can still SELECT what the policies allow, and only that", async () => {
      const own = await asAuthenticated(sql, techClaims, (tx) => tx`SELECT id FROM inspections`);
      expect(own.map((r) => r.id)).toContain(INSP);
      const other = await asAuthenticated(
        sql,
        { sub: "00000000-0000-4000-8000-0000000000ee", user_role: "field_tech" },
        (tx) => tx`SELECT id FROM inspections`,
      );
      expect(other).toHaveLength(0);
      const office = await asAuthenticated(
        sql,
        { sub: "00000000-0000-4000-8000-0000000000ef", user_role: "office_staff" },
        (tx) => tx`SELECT id FROM inspections`,
      );
      expect(office.map((r) => r.id)).toContain(INSP);
    });

    it("the owner role and the service role can still write", async () => {
      const id = "00000000-0000-4000-8000-0000000000ab";
      await sql`INSERT INTO inspections (id, inspector_id) VALUES (${id}, ${TECH})`;
      await sql`UPDATE inspections SET form_data = '{"o":1}'::jsonb WHERE id = ${id}`;
      await sql.begin(async (tx) => {
        const q = tx as unknown as postgres.Sql;
        await q`SET LOCAL ROLE service_role`;
        await q`INSERT INTO inspection_media (inspection_id, type, storage_path) VALUES (${id}, 'photo', 's/1')`;
        await q`UPDATE inspection_media SET storage_path = 's/2' WHERE inspection_id = ${id}`;
        await q`DELETE FROM inspection_media WHERE inspection_id = ${id}`;
      });
      await sql`DELETE FROM inspections WHERE id = ${id}`;
    });

    it("every section starts with a 5 s lock timeout", () => {
      for (const sec of [sectionA, sectionB, sectionC]) {
        const firstStatement = sec
          .split("\n")
          .filter((l) => l.trim() && !l.trim().startsWith("--"))[0];
        expect(firstStatement).toBe("SET LOCAL lock_timeout = '5s';");
      }
    });

    it("the apply script runs twice against the local database, passes its own checks and prints no URL", () => {
      const run = () =>
        spawnSync("node", ["scripts/apply-fieldcall-import-migration.mjs"], {
          cwd: process.cwd(),
          env: scriptEnv({ DATABASE_URL: testUrl }),
          encoding: "utf8",
        });
      for (let i = 0; i < 2; i++) {
        const r = run();
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout).toContain("target: local");
        expect(r.stdout).toContain("Verification passed");
        expect(r.stdout).toContain("write privileges removed");
        expect(r.stdout + r.stderr).not.toContain(testUrl);
      }
    }, 60_000);

    it("the apply script exits 5 when a browser role holds a write privilege again, and 0 once restored", async () => {
      await grantBrowserWrites(sql);
      try {
        const r = spawnSync(
          "node",
          ["scripts/apply-fieldcall-import-migration.mjs", "--check-only"],
          {
            cwd: process.cwd(),
            env: scriptEnv({ DATABASE_URL: testUrl }),
            encoding: "utf8",
          },
        );
        expect(r.status).toBe(5);
      } finally {
        await revokeBrowserWrites(sql);
      }
    }, 60_000);

    it("a login failure prints only the error code and the host, never the database user (fix round 3, item 6c)", () => {
      const url = new URL(testUrl);
      url.username = "no_such_role_zq7";
      assertLocalPg(url.toString());
      const r = spawnSync(
        "node",
        ["scripts/apply-fieldcall-import-migration.mjs", "--check-only"],
        {
          cwd: process.cwd(),
          env: scriptEnv({ DATABASE_URL: url.toString() }),
          encoding: "utf8",
        },
      );
      expect(r.status).not.toBe(0);
      const out = `${r.stdout}${r.stderr}`;
      expect(out).not.toContain("no_such_role_zq7");
      expect(out).toMatch(/error code 28/);
      expect(out).toContain("127.0.0.1");
    }, 60_000);

    it("the apply script prefers DATABASE_URL over DIRECT_URL unless --direct is passed", () => {
      const env = scriptEnv({
        DATABASE_URL: testUrl,
        DIRECT_URL: "postgresql://x:y@db.example.supabase.co:5432/postgres",
      });
      const pooled = spawnSync(
        "node",
        ["scripts/apply-fieldcall-import-migration.mjs", "--check-only"],
        {
          cwd: process.cwd(),
          env,
          encoding: "utf8",
        },
      );
      expect(pooled.status).toBe(0);
      const direct = spawnSync(
        "node",
        ["scripts/apply-fieldcall-import-migration.mjs", "--check-only", "--direct"],
        { cwd: process.cwd(), env, encoding: "utf8" },
      );
      expect(direct.status).toBe(3);
      expect(direct.stderr).not.toContain("x:y");
    }, 60_000);
  });

  describe("profiles.email cannot be changed from a browser session", () => {
    it("authenticated may not change their own email (42501) and the row is unchanged", async () => {
      const code = await sqlstate(() =>
        asAuthenticated(
          sql,
          techClaims,
          (tx) => tx`UPDATE profiles SET email = 'admin@example.test' WHERE id = ${TECH}`,
        ),
      );
      expect(code).toBe("42501");
      const [row] = await sql`SELECT email FROM profiles WHERE id = ${TECH}`;
      expect(row.email).toBe("tech@example.test");
    });

    it("an email change mixed into a wider UPDATE is refused as a whole", async () => {
      const code = await sqlstate(() =>
        asAuthenticated(
          sql,
          techClaims,
          (tx) =>
            tx`UPDATE profiles SET full_name = 'Renamed', email = 'other@example.test' WHERE id = ${TECH}`,
        ),
      );
      expect(code).toBe("42501");
      const [row] = await sql`SELECT full_name FROM profiles WHERE id = ${TECH}`;
      expect(row.full_name).toBe("Test Tech");
    });

    it("authenticated may still change other columns and re-save the same email", async () => {
      const rows = await asAuthenticated(
        sql,
        techClaims,
        (tx) =>
          tx`UPDATE profiles SET full_name = 'Test Tech', phone = '555-0100', email = 'tech@example.test' WHERE id = ${TECH} RETURNING id`,
      );
      expect(rows).toHaveLength(1);
      await sql`UPDATE profiles SET phone = NULL WHERE id = ${TECH}`;
    });

    it("anon is refused too when it reaches the row (write grant restored for the test)", async () => {
      await sql.unsafe("GRANT SELECT, UPDATE ON public.profiles TO anon");
      await sql.unsafe(
        "CREATE POLICY tmp_anon_profiles ON public.profiles FOR ALL TO anon USING (true)",
      );
      try {
        const code = await sqlstate(() =>
          asAnon(sql, (tx) => tx`UPDATE profiles SET email = 'x@example.test' WHERE id = ${TECH}`),
        );
        expect(code).toBe("42501");
      } finally {
        await sql.unsafe("DROP POLICY tmp_anon_profiles ON public.profiles");
        await sql.unsafe("REVOKE SELECT, UPDATE ON public.profiles FROM anon");
      }
    });

    it("the table owner (server code over the pooler) and the service role may change it", async () => {
      await sql`UPDATE profiles SET email = 'tech2@example.test' WHERE id = ${TECH}`;
      await sql.begin(async (tx) => {
        const q = tx as unknown as postgres.Sql;
        await q`SET LOCAL ROLE service_role`;
        await q`UPDATE profiles SET email = 'tech@example.test' WHERE id = ${TECH}`;
      });
      const [row] = await sql`SELECT email FROM profiles WHERE id = ${TECH}`;
      expect(row.email).toBe("tech@example.test");
    });

    it("the trigger is enabled and the apply script knows it", async () => {
      const [t] =
        await sql`SELECT tgenabled FROM pg_trigger WHERE NOT tgisinternal AND tgname = 'trg_protect_profile_email'`;
      expect(t?.tgenabled).toBe("O");
      expect(
        readFileSync(
          path.join(process.cwd(), "scripts/apply-fieldcall-import-migration.mjs"),
          "utf8",
        ),
      ).toContain("trg_protect_profile_email");
    });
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

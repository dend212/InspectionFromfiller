-- =============================================================================
-- Migration 0017: Import from FieldCall (phase D)
--   A. inspections: fcp_job_id (unique), fcp_job_number, fcp_import_issues;
--      inspection_media: source_ref (unique per inspection, non-partial: used as the
--      ON CONFLICT arbiter); triggers that stop anon/authenticated (PostgREST) from
--      setting or changing server-managed columns, and from changing profiles.email
--      (FieldCall "jobs I was on" no longer trusts it, but nothing in the app lets a browser write it).
--   B. storage.objects policies for the inspection-media bucket: every policy now
--      requires an app role claim, and browser writes may not touch reports/%.
--   C. REVOKE INSERT, UPDATE, DELETE on inspections and inspection_media from anon and authenticated:
--      every app write goes through Drizzle as the table owner, never through PostgREST. SELECT is untouched.
-- APPLY TO THE REMOTE BEFORE PUSHING THE PHASE D CODE (push main = prod):
--   node --env-file=.env.local scripts/apply-fieldcall-import-migration.mjs --remote
-- Idempotent. B and C each run in their own transaction; if one fails, the earlier ones stay applied (safe).
-- Each section starts with a 5 s lock timeout so it gives up instead of queueing behind a long query.
-- =============================================================================

-- @@SECTION A: tables and triggers
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.inspections
  ADD COLUMN IF NOT EXISTS fcp_job_id uuid,
  ADD COLUMN IF NOT EXISTS fcp_job_number text,
  ADD COLUMN IF NOT EXISTS fcp_import_issues jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inspections_fcp_job_number_len') THEN
    ALTER TABLE public.inspections ADD CONSTRAINT inspections_fcp_job_number_len
      CHECK (fcp_job_number IS NULL OR length(fcp_job_number) <= 32);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inspections_fcp_import_issues_array') THEN
    ALTER TABLE public.inspections ADD CONSTRAINT inspections_fcp_import_issues_array
      CHECK (jsonb_typeof(fcp_import_issues) = 'array');
  END IF;
END $$;

-- NULLs never conflict, so every existing (non-FieldCall) inspection is unaffected
CREATE UNIQUE INDEX IF NOT EXISTS uq_inspections_fcp_job_id ON public.inspections (fcp_job_id);

ALTER TABLE public.inspection_media ADD COLUMN IF NOT EXISTS source_ref text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inspection_media_source_ref_len') THEN
    ALTER TABLE public.inspection_media ADD CONSTRAINT inspection_media_source_ref_len
      CHECK (source_ref IS NULL OR length(source_ref) <= 64);
  END IF;
END $$;
-- Non-partial on purpose: Postgres only uses a partial index as an ON CONFLICT arbiter when the
-- statement repeats its predicate, which Drizzle's onConflictDoNothing does not do
CREATE UNIQUE INDEX IF NOT EXISTS uq_inspection_media_source_ref
  ON public.inspection_media (inspection_id, source_ref);

-- Server code connects as the table owner (Drizzle over the pooler) and is never blocked.
-- PostgREST runs as anon/authenticated: it may not set these columns on INSERT nor change them on UPDATE.
CREATE OR REPLACE FUNCTION public.protect_inspection_server_columns() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.fcp_job_id IS NOT NULL OR NEW.fcp_job_number IS NOT NULL
         OR NEW.fcp_import_issues IS DISTINCT FROM '[]'::jsonb OR NEW.workiz_job_id IS NOT NULL
         OR NEW.finalized_pdf_path IS NOT NULL OR NEW.customer_email IS NOT NULL THEN
        RAISE EXCEPTION 'server-managed column' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.fcp_job_id IS DISTINCT FROM OLD.fcp_job_id OR NEW.fcp_job_number IS DISTINCT FROM OLD.fcp_job_number
       OR NEW.fcp_import_issues IS DISTINCT FROM OLD.fcp_import_issues OR NEW.workiz_job_id IS DISTINCT FROM OLD.workiz_job_id
       OR NEW.finalized_pdf_path IS DISTINCT FROM OLD.finalized_pdf_path OR NEW.customer_email IS DISTINCT FROM OLD.customer_email THEN
      RAISE EXCEPTION 'server-managed column' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_protect_inspection_server_columns ON public.inspections;
CREATE TRIGGER trg_protect_inspection_server_columns BEFORE INSERT OR UPDATE ON public.inspections
  FOR EACH ROW EXECUTE FUNCTION public.protect_inspection_server_columns();

CREATE OR REPLACE FUNCTION public.protect_inspection_media_source_ref() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND (
       (TG_OP = 'INSERT' AND NEW.source_ref IS NOT NULL)
    OR (TG_OP = 'UPDATE' AND NEW.source_ref IS DISTINCT FROM OLD.source_ref)) THEN
    RAISE EXCEPTION 'server-managed column' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_protect_inspection_media_source_ref ON public.inspection_media;
CREATE TRIGGER trg_protect_inspection_media_source_ref BEFORE INSERT OR UPDATE ON public.inspection_media
  FOR EACH ROW EXECUTE FUNCTION public.protect_inspection_media_source_ref();

-- profiles.email: the "Users update own profile" policy lets a signed-in user write their own row through
-- PostgREST. No app code does (profile writes are Drizzle as the table owner, user create/delete use the
-- service role), so a browser session may not change the email. Other columns stay writable.
CREATE OR REPLACE FUNCTION public.protect_profile_email() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'server-managed column' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_protect_profile_email ON public.profiles;
CREATE TRIGGER trg_protect_profile_email BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_email();

-- @@SECTION B: storage policies
SET LOCAL lock_timeout = '5s';

-- Report PDFs (reports/%) are written only by the service role (finalize: src/lib/storage/pdf-storage.ts:29-34,
-- jobs: src/lib/jobs/finalize.ts:134-135). Browser uploads (photo signed-upload URLs bypass RLS; TUS video uploads
-- use the user's JWT) never write under reports/. Every policy now also requires an app role claim.
DROP POLICY IF EXISTS "Authenticated users can upload inspection media" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can view inspection media" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can delete inspection media" ON storage.objects;
DROP POLICY IF EXISTS "inspection-media: authenticated insert" ON storage.objects;
DROP POLICY IF EXISTS "inspection-media: authenticated select" ON storage.objects;
DROP POLICY IF EXISTS "inspection-media: authenticated update" ON storage.objects;
DROP POLICY IF EXISTS "inspection-media: authenticated delete" ON storage.objects;

CREATE POLICY "inspection-media: authenticated insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'inspection-media' AND name NOT LIKE 'reports/%'
              AND (auth.jwt() ->> 'user_role') IN ('admin', 'office_staff', 'field_tech'));
CREATE POLICY "inspection-media: authenticated select" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'inspection-media' AND (auth.jwt() ->> 'user_role') IN ('admin', 'office_staff', 'field_tech'));
CREATE POLICY "inspection-media: authenticated update" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'inspection-media' AND name NOT LIKE 'reports/%'
         AND (auth.jwt() ->> 'user_role') IN ('admin', 'office_staff', 'field_tech'))
  WITH CHECK (bucket_id = 'inspection-media' AND name NOT LIKE 'reports/%'
              AND (auth.jwt() ->> 'user_role') IN ('admin', 'office_staff', 'field_tech'));
CREATE POLICY "inspection-media: authenticated delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'inspection-media' AND name NOT LIKE 'reports/%'
         AND (auth.jwt() ->> 'user_role') IN ('admin', 'office_staff', 'field_tech'));

-- @@SECTION C: browser write privileges
SET LOCAL lock_timeout = '5s';

-- The app never writes these two tables through a user-scoped Supabase client or the REST API (checked by
-- searching src and scripts); all writes are Drizzle over the pooler as the table owner. The browser roles
-- therefore get no write privilege at all, so RLS policies and the two triggers above become a second layer.
-- The table owner (postgres) and service_role are not affected; SELECT stays as the RLS policies allow it.
REVOKE INSERT, UPDATE, DELETE ON public.inspections, public.inspection_media FROM anon, authenticated;

-- =============================================================================
-- ROLLBACK NOTE (owner-approved only, and only after the phase D code is reverted).
-- Not runnable as written: every line is commented out on purpose.
-- =============================================================================
-- DROP TRIGGER IF EXISTS trg_protect_profile_email ON public.profiles;  DROP FUNCTION IF EXISTS public.protect_profile_email();
-- DROP TRIGGER IF EXISTS trg_protect_inspection_media_source_ref ON public.inspection_media;
-- DROP FUNCTION IF EXISTS public.protect_inspection_media_source_ref();
-- DROP TRIGGER IF EXISTS trg_protect_inspection_server_columns ON public.inspections;
-- DROP FUNCTION IF EXISTS public.protect_inspection_server_columns();
-- DROP INDEX IF EXISTS public.uq_inspection_media_source_ref;  DROP INDEX IF EXISTS public.uq_inspections_fcp_job_id;
-- ALTER TABLE public.inspection_media DROP COLUMN IF EXISTS source_ref;
-- ALTER TABLE public.inspections DROP COLUMN IF EXISTS fcp_import_issues, DROP COLUMN IF EXISTS fcp_job_number, DROP COLUMN IF EXISTS fcp_job_id;
-- Browser write access (only if some future code needs it): GRANT INSERT, UPDATE, DELETE ON public.inspections, public.inspection_media TO authenticated;
-- Storage policies: re-run 0010_storage_tus_rls.sql.
-- Normally none of this is needed: the columns are additive and D0/old code ignores them.

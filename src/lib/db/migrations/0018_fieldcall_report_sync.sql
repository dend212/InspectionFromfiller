-- Migration 0018: FieldCall report write-back status (phase F). Additive and idempotent.
-- Apply before deploying phase F. Browser writes remain revoked by migration 0017.
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.inspections
  ADD COLUMN IF NOT EXISTS fcp_report_sync_status text,
  ADD COLUMN IF NOT EXISTS fcp_report_sync_error text,
  ADD COLUMN IF NOT EXISTS fcp_report_sync_updated_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inspections_fcp_report_sync_status_check') THEN
    ALTER TABLE public.inspections ADD CONSTRAINT inspections_fcp_report_sync_status_check
      CHECK (fcp_report_sync_status IS NULL OR fcp_report_sync_status IN ('pending', 'done', 'failed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inspections_fcp_report_sync_error_len') THEN
    ALTER TABLE public.inspections ADD CONSTRAINT inspections_fcp_report_sync_error_len
      CHECK (fcp_report_sync_error IS NULL OR length(fcp_report_sync_error) <= 400);
  END IF;
END $$;
REVOKE INSERT, UPDATE, DELETE ON public.inspection_emails FROM anon, authenticated;
-- @@SECTION B: storage policy
SET LOCAL lock_timeout = '5s';
DROP POLICY IF EXISTS "inspection-media: authenticated select" ON storage.objects;
CREATE POLICY "inspection-media: authenticated select" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'inspection-media' AND name NOT LIKE 'reports/%'
    AND (auth.jwt() ->> 'user_role') IN ('admin', 'office_staff', 'field_tech'));
-- Rollback requires owner approval: drop these columns and restore the 0017 SELECT policy.

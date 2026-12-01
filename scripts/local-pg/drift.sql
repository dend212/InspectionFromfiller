-- Production has this column but no migration file adds it (schema drift).
ALTER TABLE public.inspections ADD COLUMN IF NOT EXISTS apn text;

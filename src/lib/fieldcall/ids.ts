/**
 * The plain 8-4-4-4-12 hex form FieldCall itself uses (fsm-iff-c src/lib/integrations/iff/http.ts).
 * Not zod's z.uuid(), which also checks RFC version and variant bits.
 */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** FieldCall job_checklists.field_key format, at most 64 characters. */
export const FIELD_KEY_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,3}$/;

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

export const isFieldKey = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 64 && FIELD_KEY_RE.test(v);

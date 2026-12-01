import { z } from "zod";

/** The form has ~150 fields; 500 leaves room for per-tank array fields */
export const MAX_PROVENANCE_ENTRIES = 500;

/** Rendered as <a href> in the badge popover — only https:// and our own /api/ paths, never javascript:/data:/http: */
export function isSafeSourceUrl(url: string): boolean {
  return url.startsWith("https://") || url.startsWith("/api/");
}

const sourceUrlSchema = z
  .string()
  .max(2048)
  .refine(isSafeSourceUrl, {
    message: "sourceUrl must start with https:// or /api/",
  });

/** Max length of a string provenance value; the whole-map PATCH rejects anything longer */
export const PROVENANCE_VALUE_MAX_CHARS = 5000;

export const provenanceValueSchema = z.union([
  z.string().max(PROVENANCE_VALUE_MAX_CHARS),
  z.boolean(),
  z.array(z.string().max(500)).max(100),
]);

const provenanceEntryBaseSchema = z.object({
  source: z.enum(["assessor", "permit", "listing", "scan", "workiz", "fieldcall"]),
  state: z.enum(["prefilled", "suggested", "edited", "verified"]),
  kind: z.enum(["fill", "warning"]),
  value: provenanceValueSchema,
  confidence: z.number().min(0).max(1),
  explanation: z.string().max(500),
  warning: z.string().max(500).optional(),
  evidence: z.string().max(1000).optional(),
  sourceUrl: sourceUrlSchema.optional(),
  recordId: z.string().max(64).optional(),
  page: z.number().int().positive().optional(),
  runId: z.string().max(64).optional(),
  at: z.string().max(40),
});

/** `prior` is the entry an edited field had before a later run re-suggested it (one level only) */
export const provenanceEntrySchema = provenanceEntryBaseSchema.extend({
  prior: provenanceEntryBaseSchema.optional(),
});

/** Keys are react-hook-form dotted paths: "facilityInfo.waterSource", "septicTank.tanks.0.tankCapacity" */
const fieldPathKeySchema = z
  .string()
  .max(120)
  .regex(/^[A-Za-z][A-Za-z0-9_.]*$/, "Invalid field path");

export const fieldProvenanceSchema = z
  .record(fieldPathKeySchema, provenanceEntrySchema)
  .refine((map) => Object.keys(map).length <= MAX_PROVENANCE_ENTRIES, {
    message: `At most ${MAX_PROVENANCE_ENTRIES} provenance entries`,
  });

export const provenancePatchBodySchema = z.object({
  fieldProvenance: fieldProvenanceSchema,
});

export type ProvenancePatchBody = z.infer<typeof provenancePatchBodySchema>;

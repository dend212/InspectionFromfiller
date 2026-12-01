import { z } from "zod";
import { usableEmail } from "./email";
import { FieldcallError } from "./errors";
import { FIELD_KEY_RE, UUID_RE } from "./ids";
import { sanitiseDeep } from "./sanitise";

/**
 * Strict response schemas pinned to docs/contracts/adeq-onsite-v1.json (parity test:
 * schema-parity.test.ts). Unknown keys are rejected everywhere. Length caps are ours (the
 * contract file has none); they only make a hostile or broken response fail early.
 */
const uuid = z.string().regex(UUID_RE);
const nstr = (max: number) => z.string().max(max).nullable();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const iso = z.string().max(40);

export const fcpAddressSchema = z.strictObject({
  line1: nstr(200),
  line2: nstr(200),
  city: nstr(100),
  state: nstr(40),
  zip: nstr(20),
  useParcel: z.boolean().nullable(),
  apn: nstr(40),
});

export const fcpTechSchema = z.strictObject({
  userId: uuid,
  name: z.string().max(200),
  email: z.string().max(254),
  primary: z.boolean(),
});

const checklistKind = z.enum(["adeq_onsite", "legacy", "none"]);
const paymentKind = z.enum(["clear", "owed", "no_invoice"]);

export const fcpListJobSchema = z.strictObject({
  jobId: uuid,
  jobNumber: nstr(40),
  status: z.string().max(40),
  jobTypeName: z.string().max(200),
  inspectionDate: ymd.nullable(),
  customerName: nstr(200),
  serviceAddress: fcpAddressSchema,
  techs: z.array(fcpTechSchema).max(50),
  onSite: z.strictObject({
    checklist: checklistKind,
    requiredTotal: z.number().int().min(0),
    requiredDone: z.number().int().min(0),
    photos: z.number().int().min(0),
    finishedWithOverride: z.boolean(),
  }),
  report: z.strictObject({
    holdUntilPaid: z.boolean(),
    payment: paymentKind,
    balanceCents: z.number().int().nullable(),
  }),
});

export const fcpListSchema = z.strictObject({
  schemaVersion: z.literal(1),
  jobs: z.array(fcpListJobSchema).max(200),
  truncated: z.boolean(),
});

export const fcpOkPhotoSchema = z.strictObject({
  status: z.literal("ok"),
  mediaId: uuid,
  mimeType: z.string().max(100),
  sizeBytes: z.number().int().min(0).nullable(),
  url: z.string().max(4096),
  expiresAt: iso,
});
export const fcpRejectedPhotoSchema = z.strictObject({ status: z.literal("rejected") });
export const fcpMissingPhotoSchema = z.strictObject({ status: z.literal("missing") });
export const fcpPhotoSchema = z.union([
  z.null(),
  z.discriminatedUnion("status", [fcpOkPhotoSchema, fcpRejectedPhotoSchema, fcpMissingPhotoSchema]),
]);

export const fcpAnsweredSchema = z.strictObject({
  itemId: uuid,
  status: z.literal("answered"),
  value: z.string().max(20_000),
  valueLabel: z.string().max(20_000),
  answeredAt: iso.nullable(),
  answeredBy: nstr(200),
  photo: fcpPhotoSchema,
});
export const fcpUnansweredSchema = z.strictObject({
  itemId: uuid,
  status: z.literal("unanswered"),
  photo: fcpPhotoSchema,
});
export const fcpInvalidSchema = z.strictObject({
  itemId: uuid,
  status: z.literal("invalid"),
  reason: z.enum(["not_an_option", "out_of_range", "partial_number"]),
  photo: fcpPhotoSchema,
});
export const fcpAnswerSchema = z.discriminatedUnion("status", [
  fcpAnsweredSchema,
  fcpUnansweredSchema,
  fcpInvalidSchema,
]);

const answerKey = z
  .string()
  .max(64)
  .regex(FIELD_KEY_RE)
  .refine((k) => k.startsWith("adeq."), "not an adeq key");

export const fcpOnSiteSchema = z.strictObject({
  checklist: checklistKind,
  finishedWithOverride: z.boolean(),
  requiredMissing: z
    .array(
      z.strictObject({
        // The contract file types this as a plain string (never null).
        key: z.string().max(64),
        label: z.string().max(500),
        reasons: z.array(z.enum(["unchecked", "value", "photo"])).max(3),
      }),
    )
    .max(100),
  answers: z
    .record(answerKey, fcpAnswerSchema)
    .refine((m) => Object.keys(m).length <= 64, "too many answers"),
  legacyAnswers: z
    .array(
      z.strictObject({
        checklistName: z.string().max(200),
        label: z.string().max(500),
        value: nstr(20_000),
        completed: z.boolean(),
      }),
    )
    .max(200),
  unknownKeys: z.array(z.string().max(64)).max(64),
});

const jobSchema = z.strictObject({
  id: uuid,
  number: nstr(40),
  status: z.string().max(40),
  jobTypeName: z.string().max(200),
  inspectionDate: ymd.nullable(),
  url: z.string().max(2048),
  visits: z
    .array(
      z.strictObject({
        number: z.number().int(),
        status: z.string().max(40),
        completedAt: iso.nullable(),
        techNames: z.array(z.string().max(200)).max(20),
      }),
    )
    .max(20),
});
const customerSchema = z.strictObject({ name: nstr(200), email: nstr(254) });
const propertySchema = fcpAddressSchema.extend({ tankCount: z.number().int().nullable() });
const reportSchema = z.strictObject({
  needsReport: z.boolean(),
  holdUntilPaid: z.boolean(),
  payment: paymentKind,
  balanceCents: z.number().int().nullable(),
  sentAt: iso.nullable(),
});
const techsSchema = z.array(fcpTechSchema).max(50);

/** Pass 2: the parts every contract version must keep. Unknown top-level keys allowed. */
export const fcpHeaderSchema = z.looseObject({
  job: jobSchema,
  customer: customerSchema,
  property: propertySchema,
  techs: techsSchema,
  report: reportSchema,
});

export const fcpPayloadSchema = z.strictObject({
  schemaVersion: z.literal(1),
  contractVersion: z.literal(1),
  job: jobSchema,
  customer: customerSchema,
  property: propertySchema,
  techs: techsSchema,
  report: reportSchema,
  onSite: fcpOnSiteSchema,
});

export type FcpList = z.infer<typeof fcpListSchema>;
export type FcpListJob = z.infer<typeof fcpListJobSchema>;
export type FcpPayload = z.infer<typeof fcpPayloadSchema>;
export type FcpHeader = z.infer<typeof fcpHeaderSchema>;
export type FcpAnswer = z.infer<typeof fcpAnswerSchema>;
export type FcpPhoto = z.infer<typeof fcpPhotoSchema>;

export type FieldcallPayloadResult =
  | { kind: "full"; payload: FcpPayload; jobUrl: string | null }
  | { kind: "header_only"; header: FcpHeader; contractVersion: number; jobUrl: string | null };

/** Keeps `url` only when it is https and on the same origin as the API base. */
export function sameOriginUrl(url: string, apiBase: string): string | null {
  try {
    const u = new URL(url);
    const b = new URL(apiBase);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.origin === b.origin ? u.toString() : null;
  } catch {
    return null;
  }
}

const envelopeSchema = z.looseObject({
  schemaVersion: z.unknown(),
  contractVersion: z.unknown().optional(),
});

/** Every free-text string from FieldCall goes through the one sanitiser after validation (never the URLs) */
const SANITISE = {
  // URLs and email addresses are never rewritten (see email.ts)
  skipKeys: new Set(["url", "email"]),
  multilineKeys: new Set(["value", "valueLabel"]),
};
const cleaned = <T>(data: T): T => sanitiseDeep(data, SANITISE);

/** A tech email that is not plain ASCII and valid becomes "" (that tech can never be matched) */
function cleanTechs<T extends { techs: Array<{ email: string }> }>(data: T): T {
  return {
    ...data,
    techs: data.techs.map((t) => ({ ...t, email: usableEmail(t.email) ?? "" })),
  };
}

const clean = <T>(data: T): T => {
  const out = cleaned(data);
  const techs = (out as { techs?: unknown }).techs;
  if (Array.isArray(techs)) return cleanTechs(out as never);
  // the list: each job has its own techs
  const jobs = (out as { jobs?: unknown }).jobs;
  if (Array.isArray(jobs)) {
    return { ...out, jobs: jobs.map((j) => (Array.isArray(j?.techs) ? cleanTechs(j) : j)) } as T;
  }
  return out;
};

/** Only the count of issues is ever surfaced: zod messages can carry received values. */
function fail(code: "bad_response" | "contract_mismatch", issues = 0): never {
  throw new FieldcallError(code, undefined, issues);
}

export function parseFieldcallList(raw: unknown): FcpList {
  const env = envelopeSchema.safeParse(raw);
  if (!env.success) fail("bad_response", env.error.issues.length);
  if (env.data.schemaVersion !== 1) fail("contract_mismatch");
  const parsed = fcpListSchema.safeParse(raw);
  if (!parsed.success) fail("bad_response", parsed.error.issues.length);
  return clean(parsed.data);
}

/**
 * Pass 1: envelope; schemaVersion ≠ 1 → contract_mismatch. Pass 2: the header parts → bad_response.
 * Pass 3: onSite, only when contractVersion === 1 (a bad onSite is bad_response, never header_only).
 * A contractVersion other than 1 returns the header only.
 */
export function parseFieldcallPayload(raw: unknown, apiBase: string): FieldcallPayloadResult {
  const env = envelopeSchema.safeParse(raw);
  if (!env.success) fail("bad_response", env.error.issues.length);
  if (env.data.schemaVersion !== 1) fail("contract_mismatch");
  const contractVersion = env.data.contractVersion;
  if (typeof contractVersion !== "number" || !Number.isInteger(contractVersion)) {
    fail("bad_response", 1);
  }
  const header = fcpHeaderSchema.safeParse(raw);
  if (!header.success) fail("bad_response", header.error.issues.length);
  const jobUrl = sameOriginUrl(header.data.job.url, apiBase);
  const headerData = clean(header.data);
  if (contractVersion !== 1) {
    return { kind: "header_only", header: headerData, contractVersion, jobUrl };
  }
  const full = fcpPayloadSchema.safeParse(raw);
  if (!full.success) fail("bad_response", full.error.issues.length);
  return { kind: "full", payload: clean(full.data), jobUrl };
}

export const fcpReportStatusSchema = z.strictObject({
  needsReport: z.boolean(),
  holdUntilPaid: z.boolean(),
  payment: paymentKind,
  balanceCents: z.number().int().nullable(),
  sentAt: z.string().nullable(),
});
export const fcpReportPutResponseSchema = z.object({
  reportSentAt: z.string().refine((s) => !Number.isNaN(Date.parse(s))),
  alreadySent: z.boolean().optional(),
  pdf: z.enum(["stored", "too_large"]),
});
export type FcpReportStatus = z.infer<typeof fcpReportStatusSchema>;
export type FcpReportPutResult = z.infer<typeof fcpReportPutResponseSchema>;
export type FcpReportPutBody = {
  inspectionId: string;
  sentByName: string;
  pdf: { url: string; sha256: string; sizeBytes: number; filename: string };
};
export function parseFieldcallReportStatus(raw: unknown): FcpReportStatus {
  const parsed = fcpReportStatusSchema.safeParse(raw);
  if (!parsed.success) throw new FieldcallError("bad_response", 200, parsed.error.issues.length);
  return parsed.data;
}
export function parseFieldcallReportPut(raw: unknown): FcpReportPutResult {
  const parsed = fcpReportPutResponseSchema.safeParse(raw);
  if (!parsed.success) throw new FieldcallError("bad_response", 200, parsed.error.issues.length);
  return parsed.data;
}

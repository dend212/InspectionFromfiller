import type { AdeqKey } from "../contract";
import { ADEQ_KEYS } from "../contract";
import type { FcpAnswer, FcpListJob, FcpPayload, FcpPhoto } from "../schema";

export const JOB_ID = "3f6ce4db-2fbc-4607-8cb6-69030e616d6b";
export const TECH_ID = "cc1e7b77-139f-44ab-9002-b1a617fdf2ad";
export const MEDIA_INLET = "f6210058-d115-478e-9040-47a6099d09d3";
export const MEDIA_OUTLET = "3511156a-4844-41f5-997b-34952df787c4";

const ITEM_UUIDS = [
  "89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13",
  "21489188-103d-4da9-8aeb-5135d1c0165a",
  "96b394ec-6f27-45a3-8c2a-41cbe3892c8a",
  "650ef3bc-1ea3-4d94-b4a8-e74b7a381077",
  "a1b2c3d4-0001-4000-8000-000000000001",
  "a1b2c3d4-0002-4000-8000-000000000002",
  "a1b2c3d4-0003-4000-8000-000000000003",
  "a1b2c3d4-0004-4000-8000-000000000004",
  "a1b2c3d4-0005-4000-8000-000000000005",
  "a1b2c3d4-0006-4000-8000-000000000006",
  "a1b2c3d4-0007-4000-8000-000000000007",
];
export const ITEM_IDS = Object.fromEntries(
  Object.values(ADEQ_KEYS).map((k, i) => [k, ITEM_UUIDS[i]]),
) as Record<AdeqKey, string>;

export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/** Plain recursive merge; arrays and null replace wholesale. */
export function merge<T>(base: T, over?: DeepPartial<T>): T {
  if (over === undefined) return base;
  if (
    over === null ||
    typeof over !== "object" ||
    Array.isArray(over) ||
    base === null ||
    typeof base !== "object" ||
    Array.isArray(base)
  ) {
    return over as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    out[k] = merge(out[k], v as never);
  }
  return out as T;
}

export const FIXTURE_API_BASE = "https://fcp.example.test";
export const FIXTURE_MEDIA_ORIGIN = "https://media.example.test";

export function listJob(over?: DeepPartial<FcpListJob>): FcpListJob {
  return merge<FcpListJob>(
    {
      jobId: JOB_ID,
      jobNumber: "J260176",
      status: "complete",
      jobTypeName: "ADEQ Inspection",
      inspectionDate: "2026-12-11",
      customerName: "Pat Lopez",
      serviceAddress: {
        line1: "4821 E Cactus Rd",
        line2: null,
        city: "Scottsdale",
        state: "AZ",
        zip: "85254",
        useParcel: false,
        apn: "217-35-012",
      },
      techs: [{ userId: TECH_ID, name: "Mike Ruiz", email: "mike@example.test", primary: true }],
      onSite: {
        checklist: "adeq_onsite",
        requiredTotal: 11,
        requiredDone: 11,
        photos: 2,
        finishedWithOverride: false,
      },
      report: { holdUntilPaid: false, payment: "clear", balanceCents: null },
    },
    over,
  );
}

export function listResponse(jobs: FcpListJob[] = [listJob()], truncated = false) {
  return { schemaVersion: 1 as const, jobs, truncated };
}

export function okPhoto(
  mediaId: string,
  over?: Partial<Extract<FcpPhoto, { status: "ok" }>>,
): Extract<FcpPhoto, { status: "ok" }> {
  return {
    status: "ok",
    mediaId,
    mimeType: "image/jpeg",
    sizeBytes: 123_456,
    url: `${FIXTURE_MEDIA_ORIGIN}/storage/v1/object/sign/media/t/j/${mediaId}.jpg?token=TESTTOKEN`,
    expiresAt: "2026-12-11T18:10:00.000Z",
    ...over,
  };
}

export function answered(
  key: AdeqKey,
  value: string,
  valueLabel: string,
  photo: FcpPhoto = null,
): FcpAnswer {
  return {
    itemId: ITEM_IDS[key],
    status: "answered",
    value,
    valueLabel,
    answeredAt: "2026-12-11T17:00:00.000Z",
    answeredBy: "Mike Ruiz",
    photo,
  };
}

export function fullPayload(over?: DeepPartial<FcpPayload>): FcpPayload {
  const K = ADEQ_KEYS;
  return merge<FcpPayload>(
    {
      schemaVersion: 1,
      contractVersion: 1,
      job: {
        id: JOB_ID,
        number: "J260176",
        status: "complete",
        jobTypeName: "ADEQ Inspection",
        inspectionDate: "2026-12-11",
        url: `${FIXTURE_API_BASE}/jobs/${JOB_ID}`,
        visits: [
          {
            number: 1,
            status: "completed",
            completedAt: "2026-12-11T17:30:00.000Z",
            techNames: ["Mike Ruiz"],
          },
        ],
      },
      customer: { name: "Pat Lopez", email: "pat@example.test" },
      property: {
        line1: "4821 E Cactus Rd",
        line2: null,
        city: "Scottsdale",
        state: "AZ",
        zip: "85254",
        useParcel: false,
        apn: "217-35-012",
        tankCount: 1,
      },
      techs: [{ userId: TECH_ID, name: "Mike Ruiz", email: "mike@example.test", primary: true }],
      report: {
        needsReport: true,
        holdUntilPaid: false,
        payment: "clear",
        balanceCents: null,
        sentAt: null,
      },
      onSite: {
        checklist: "adeq_onsite",
        finishedWithOverride: false,
        requiredMissing: [],
        answers: {
          [K.sizeGallons]: answered(K.sizeGallons, "1000", "1000 gal"),
          [K.inletBaffle]: answered(
            K.inletBaffle,
            "present_not_operational",
            "Present, damaged or not working",
            okPhoto(MEDIA_INLET),
          ),
          [K.outletBaffle]: answered(
            K.outletBaffle,
            "present_operational",
            "Present, working",
            okPhoto(MEDIA_OUTLET),
          ),
          [K.effluentFilter]: answered(K.effluentFilter, "yes", "Yes"),
          [K.pumped]: answered(K.pumped, "yes", "Yes"),
          [K.flowTestDone]: answered(K.flowTestDone, "yes", "Yes"),
          [K.flowTestNotes]: answered(
            K.flowTestNotes,
            "Ran 150 gal, no surfacing.",
            "Ran 150 gal, no surfacing.",
          ),
          [K.tankCondition]: answered(
            K.tankCondition,
            "operational_with_concerns",
            "Operational with concerns",
          ),
          [K.drainfieldCondition]: answered(K.drainfieldCondition, "operational", "Operational"),
          [K.waterSource]: answered(K.waterSource, "municipal", "City or town water"),
          [K.notableConcerns]: answered(
            K.notableConcerns,
            "Second lid cracked.",
            "Second lid cracked.",
          ),
        },
        legacyAnswers: [],
        unknownKeys: [],
      },
    },
    over,
  );
}

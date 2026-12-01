import { z } from "zod";
import type {
  BAFFLE_CONDITIONS,
  CAPACITY_BASIS_OPTIONS,
  CONDITION_OPTIONS,
  WATER_SOURCES,
} from "@/lib/constants/inspection";
import {
  clipCodePoints,
  formatCity,
  formatStreet,
  formatZip,
  mapFreeText,
  unitOf,
} from "@/lib/import-text";
import { formatApn } from "@/lib/prefill/apn";
import { formatFullAddress, parseStreetAddress, prefillAddressSchema } from "@/lib/prefill/input";
import { isSecondaryKey, secondaryKey } from "@/lib/prefill/secondary";
import { onsiteRecordId } from "@/lib/prefill/sources";
import type {
  FieldProvenance,
  PrefillInput,
  ProvenanceEntry,
  ProvenanceValue,
} from "@/lib/prefill/types";
import { createEmptyTank, getDefaultFormValues } from "@/lib/validators/inspection";
import type { FieldcallImportIssue, FieldcallIssueKind } from "@/types/fieldcall-import";
import type { InspectionFormData } from "@/types/inspection";
import {
  ADEQ_KEYS,
  type AdeqKey,
  type FCP_BAFFLE_VALUES,
  type FCP_CONDITION_VALUES,
  FCP_SIZE,
  type FCP_WATER_VALUES,
  KNOWN_ADEQ_KEYS,
  PHOTO_KEYS,
} from "./contract";
import { formatPhoenixDateTime } from "./dates";
import { usableEmail } from "./email";
import { isFieldKey } from "./ids";
import type { FcpAnswer, FcpPayload, FcpPhoto, FieldcallPayloadResult } from "./schema";

/**
 * Pure: FieldCall payload → everything POST /api/fieldcall/import writes (spec 4.3 step 4, 4.4).
 * On-site answers are primary fills protected from later prefill runs (recordId `fcp-item:<id>`,
 * see isOnsiteEntry); header facts are ordinary 0.9 fills without a recordId. Only closed lookup
 * tables write form values. No logging here: callers log issue kinds and keys, never values.
 */

export type ImporterRole = "admin" | "office_staff" | "field_tech";
export type ImportFormData = InspectionFormData;

export interface PhotoTarget {
  key: (typeof PHOTO_KEYS)[number];
  itemId: string;
  photo: Extract<FcpPhoto, { status: "ok" }>;
  valueLabel: string | null;
}

export interface FieldcallImportPlan {
  formData: ImportFormData;
  fieldProvenance: FieldProvenance;
  /** Every path this plan set (form paths and `secondary.*` keys), for the token guard */
  writtenPaths: string[];
  columns: {
    facilityAddress: string | null;
    facilityCity: string | null;
    facilityZip: string | null;
    customerEmail: string | null;
    fcpJobId: string;
    fcpJobNumber: string | null;
  };
  prefillInput: PrefillInput | null;
  issues: FieldcallImportIssue[];
  photoTargets: PhotoTarget[];
  /** "Mike R., Ana P." for photo captions */
  techShortNames: string;
}

const ONSITE_CONFIDENCE = 1;
const HEADER_CONFIDENCE = 0.9;
const CHIP_CONFIDENCE = 0.6;
const MAX_ISSUES = 100;
const LABEL_MAX = 200;
const EMPLOYEE_MAX = 200;

const BASIS_EXPLANATION =
  "Set because the tech recorded the size on site. Change it to volume pumped or permit document if that applies.";
export const CAPACITY_NOT_DETERMINED_REASON = "Could not be determined on site";

type BaffleToken = (typeof BAFFLE_CONDITIONS)[number]["value"];
type ConditionToken = (typeof CONDITION_OPTIONS)[number]["value"];
type WaterToken = (typeof WATER_SOURCES)[number]["value"];

const BAFFLE_MAP = {
  present_operational: ["present", "operational"],
  present_not_operational: ["present", "not_operational"],
  not_present: ["not_present"],
  not_determined: ["not_determined"],
} satisfies Record<(typeof FCP_BAFFLE_VALUES)[number], ReadonlyArray<BaffleToken>>;

const CONDITION_MAP = {
  operational: "operational",
  operational_with_concerns: "operational_with_concerns",
  not_operational: "not_operational",
  not_determined: null,
} satisfies Record<(typeof FCP_CONDITION_VALUES)[number], ConditionToken | null>;

const WATER_MAP = {
  municipal: "municipal",
  private_company: "private_company",
  private_well: "private_well",
  shared_well: "shared_well",
  hauled_water: "hauled_water",
  not_determined: null,
} satisfies Record<(typeof FCP_WATER_VALUES)[number], WaterToken | null>;

const YES_NO = { yes: "yes", no: "no" } as const;
const FILTER_MAP = { yes: "present", no: "not_present" } as const;
const YES_NO_LABEL = { yes: "Yes", no: "No" } as const;

// Compile-time proof that the basis we write is a real option
const ESTIMATE_BASIS: (typeof CAPACITY_BASIS_OPTIONS)[number]["value"] = "estimate";
const NOT_DETERMINED_BASIS: (typeof CAPACITY_BASIS_OPTIONS)[number]["value"] = "not_determined";

const own = <T extends object>(table: T, key: string): key is Extract<keyof T, string> =>
  Object.hasOwn(table, key);

function buildPrefillAddressInput(
  rawLine1: string,
  city: string,
  zip: string | null,
): PrefillInput | null {
  const parsed = parseStreetAddress(formatStreet(rawLine1, ""));
  if (!parsed) return null;
  const address = { ...parsed, ...(city ? { city } : {}), ...(zip ? { zip } : {}) };
  const checked = prefillAddressSchema.safeParse({ ...address, full: formatFullAddress(address) });
  if (!checked.success) return null;
  return { address: checked.data, ...(zip ? { zipMustMatch: true } : {}) };
}

const clip = (s: string, n: number): string => clipCodePoints(s, n);

function shortName(full: string): string {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

/** De-duplicated, whitespace-normalised tech names in the order FieldCall sent them */
function distinctTechNames(techs: ReadonlyArray<{ name: string }>): string[] {
  const names: string[] = [];
  for (const tech of techs) {
    const name = tech.name.replace(/\s+/g, " ").trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** "Mike R., Ana P." for photo captions (the same text the import writes) */
export function techShortNamesOf(techs: ReadonlyArray<{ name: string }>): string {
  return distinctTechNames(techs).map(shortName).filter(Boolean).join(", ");
}

/**
 * The photos of a full payload that can be copied (status "ok"), in the order the mapper uses.
 * Photos with another status are reported as issues by the mapper, not copied.
 */
export function photoTargetsOf(result: FieldcallPayloadResult): PhotoTarget[] {
  if (result.kind !== "full") return [];
  const answers = result.payload.onSite.answers;
  const out: PhotoTarget[] = [];
  for (const key of PHOTO_KEYS) {
    const a = answers[key];
    const photo = a?.photo ?? null;
    if (!a || photo === null || photo.status !== "ok") continue;
    out.push({
      key,
      itemId: a.itemId,
      photo,
      valueLabel: a.status === "answered" ? clip(a.valueLabel, LABEL_MAX) : null,
    });
  }
  return out;
}

export function mapFieldcallJob(
  result: FieldcallPayloadResult,
  opts: { inspectorName: string; importerRole: ImporterRole; now: string },
): FieldcallImportPlan {
  const { now } = opts;
  const base = result.kind === "full" ? result.payload : result.header;
  const jobUrl = result.jobUrl;
  // The database keeps at most 32 characters of the job number (CHECK inspections_fcp_job_number_len)
  const JOB_NUMBER_MAX = 32;
  const rawJobNumber = base.job.number;
  const jobNumber = rawJobNumber ? clipCodePoints(rawJobNumber, JOB_NUMBER_MAX) : rawJobNumber;
  const numberText = jobNumber ? ` ${jobNumber}` : "";

  const formData = getDefaultFormValues(opts.inspectorName) as unknown as ImportFormData;
  formData.septicTank.tanks = [createEmptyTank()];
  const t0 = formData.septicTank.tanks[0];
  const fieldProvenance: FieldProvenance = {};
  const writtenPaths: string[] = [];
  const issues: FieldcallImportIssue[] = [];
  const photoTargets: PhotoTarget[] = [];

  const addIssue = (kind: FieldcallIssueKind, key?: string, reason?: string): void => {
    if (issues.some((i) => i.kind === kind && i.key === key)) return;
    issues.push({
      kind,
      ...(key && isFieldKey(key) ? { key } : key && kind === "non_az_state" ? { key } : {}),
      ...(reason ? { reason: clip(reason, 300) } : {}),
      at: now,
    });
  };

  const markWritten = (path: string): void => {
    if (!writtenPaths.includes(path)) writtenPaths.push(path);
  };

  // ---------------------------------------------------------------- on-site answers
  const onsiteEntry = (
    answer: Extract<FcpAnswer, { status: "answered" }>,
    value: ProvenanceValue,
    explanation: string,
    evidenceLabel?: string,
  ): ProvenanceEntry => ({
    source: "fieldcall",
    state: "prefilled",
    kind: "fill",
    confidence: ONSITE_CONFIDENCE,
    value,
    explanation: clip(explanation, 500),
    ...(evidenceLabel ? { evidence: clip(`Answer: "${evidenceLabel}"`, 1000) } : {}),
    recordId: onsiteRecordId(answer.itemId),
    ...(jobUrl ? { sourceUrl: jobUrl } : {}),
    at: now,
  });

  const onsiteExplanation = (a: Extract<FcpAnswer, { status: "answered" }>): string => {
    const when = a.answeredAt ? formatPhoenixDateTime(a.answeredAt) : "";
    return (
      "From the FieldCall on-site checklist" +
      (a.answeredBy?.trim() ? `, last answered by ${clip(a.answeredBy.trim(), 100)}` : "") +
      (when ? ` on ${when}` : "") +
      (jobNumber ? ` (${jobNumber})` : "")
    );
  };

  const warnOnly = (path: string, text: string): void => {
    fieldProvenance[path] = {
      source: "fieldcall",
      state: "suggested",
      kind: "warning",
      value: "",
      confidence: 1,
      explanation: text,
      at: now,
    };
  };

  if (result.kind === "full" && result.payload.onSite.checklist === "adeq_onsite") {
    const onSite = result.payload.onSite;
    const answers = onSite.answers as Record<string, FcpAnswer>;

    const answeredOf = (key: AdeqKey): Extract<FcpAnswer, { status: "answered" }> | null => {
      const a = answers[key];
      if (!a) {
        addIssue("missing_answer", key, "not_on_job");
        return null;
      }
      if (a.status === "unanswered") {
        addIssue("missing_answer", key, "unanswered");
        return null;
      }
      if (a.status === "invalid") {
        addIssue("invalid_answer", key, a.reason);
        return null;
      }
      return a;
    };
    const unknownValue = (key: AdeqKey): void => addIssue("unknown_value", key, "unknown_option");

    // Tank size (+ capacity basis)
    {
      const a = answeredOf(ADEQ_KEYS.sizeGallons);
      if (a) {
        const recordedAs = onsiteExplanation(a);
        if (a.value === FCP_SIZE.notDetermined) {
          t0.capacityBasis = NOT_DETERMINED_BASIS;
          t0.capacityNotDeterminedReason = CAPACITY_NOT_DETERMINED_REASON;
          fieldProvenance["septicTank.tanks.0.capacityBasis"] = onsiteEntry(
            a,
            NOT_DETERMINED_BASIS,
            recordedAs,
            "Can't tell",
          );
          fieldProvenance["septicTank.tanks.0.capacityNotDeterminedReason"] = onsiteEntry(
            a,
            CAPACITY_NOT_DETERMINED_REASON,
            recordedAs,
            "Can't tell",
          );
          markWritten("septicTank.tanks.0.capacityBasis");
          markWritten("septicTank.tanks.0.capacityNotDeterminedReason");
        } else {
          const n = /^\d{1,12}(\.\d{1,6})?$/.test(a.value) ? Number(a.value) : Number.NaN;
          if (Number.isInteger(n) && n >= FCP_SIZE.min && n <= FCP_SIZE.max) {
            t0.tankCapacity = String(n);
            t0.capacityBasis = ESTIMATE_BASIS;
            fieldProvenance["septicTank.tanks.0.tankCapacity"] = onsiteEntry(
              a,
              String(n),
              recordedAs,
              clip(a.valueLabel, LABEL_MAX),
            );
            fieldProvenance["septicTank.tanks.0.capacityBasis"] = onsiteEntry(
              a,
              ESTIMATE_BASIS,
              BASIS_EXPLANATION,
            );
            markWritten("septicTank.tanks.0.tankCapacity");
            markWritten("septicTank.tanks.0.capacityBasis");
          } else {
            addIssue("invalid_answer", ADEQ_KEYS.sizeGallons, "out_of_range");
          }
        }
      }
    }

    // Baffles
    const baffle = (
      key: AdeqKey,
      field: "inletBaffleCondition" | "outletBaffleCondition",
    ): void => {
      const a = answeredOf(key);
      if (!a) return;
      if (!own(BAFFLE_MAP, a.value)) {
        unknownValue(key);
        return;
      }
      const tokens = [...BAFFLE_MAP[a.value]];
      t0[field] = tokens;
      const path = `septicTank.tanks.0.${field}`;
      fieldProvenance[path] = onsiteEntry(
        a,
        tokens,
        onsiteExplanation(a),
        clip(a.valueLabel, LABEL_MAX),
      );
      markWritten(path);
    };
    baffle(ADEQ_KEYS.inletBaffle, "inletBaffleCondition");
    baffle(ADEQ_KEYS.outletBaffle, "outletBaffleCondition");

    // yes / no answers
    const yesNo = (
      key: AdeqKey,
      path: string,
      write: (v: "yes" | "no") => void,
      token: (v: "yes" | "no") => string,
    ): void => {
      const a = answeredOf(key);
      if (!a) return;
      if (!own(YES_NO, a.value)) {
        unknownValue(key);
        return;
      }
      const v = YES_NO[a.value];
      write(v);
      fieldProvenance[path] = onsiteEntry(a, token(v), onsiteExplanation(a), YES_NO_LABEL[v]);
      markWritten(path);
    };
    yesNo(
      ADEQ_KEYS.effluentFilter,
      "septicTank.tanks.0.effluentFilterPresent",
      (v) => {
        t0.effluentFilterPresent = FILTER_MAP[v];
      },
      (v) => FILTER_MAP[v],
    );
    yesNo(
      ADEQ_KEYS.pumped,
      "septicTank.tanksPumped",
      (v) => {
        formData.septicTank.tanksPumped = v;
      },
      (v) => v,
    );
    yesNo(
      ADEQ_KEYS.flowTestDone,
      "disposalWorks.hydraulicLoadTestPerformed",
      (v) => {
        formData.disposalWorks.hydraulicLoadTestPerformed = v;
      },
      (v) => v,
    );

    // Free text
    const freeText = (
      key: AdeqKey,
      path: string,
      write: (v: string) => void,
      dropNone: boolean,
    ): void => {
      const a = answeredOf(key);
      if (!a) return;
      const mapped = mapFreeText(a.value, { dropNoneAnswers: dropNone });
      if (!mapped.ok) return;
      write(mapped.value);
      fieldProvenance[path] = onsiteEntry(a, mapped.value, onsiteExplanation(a));
      markWritten(path);
    };
    freeText(
      ADEQ_KEYS.flowTestNotes,
      "disposalWorks.disposalWorksComments",
      (v) => {
        formData.disposalWorks.disposalWorksComments = v;
      },
      false,
    );
    freeText(
      ADEQ_KEYS.notableConcerns,
      "septicTank.septicTankComments",
      (v) => {
        formData.septicTank.septicTankComments = v;
      },
      true,
    );

    // Conditions and water source
    const condition = (
      key: AdeqKey,
      path: string,
      write: (v: ConditionToken) => void,
      warning: string,
    ): void => {
      const a = answeredOf(key);
      if (!a) return;
      if (!own(CONDITION_MAP, a.value)) {
        unknownValue(key);
        return;
      }
      const token = CONDITION_MAP[a.value];
      if (token === null) {
        warnOnly(path, warning);
        return;
      }
      write(token);
      fieldProvenance[path] = onsiteEntry(
        a,
        token,
        onsiteExplanation(a),
        clip(a.valueLabel, LABEL_MAX),
      );
      markWritten(path);
    };
    condition(
      ADEQ_KEYS.tankCondition,
      "facilityInfo.septicTankCondition",
      (v) => {
        formData.facilityInfo.septicTankCondition = v;
      },
      "Tech couldn't inspect the tank on site",
    );
    condition(
      ADEQ_KEYS.drainfieldCondition,
      "facilityInfo.disposalWorksCondition",
      (v) => {
        formData.facilityInfo.disposalWorksCondition = v;
      },
      "Tech couldn't inspect the drainfield on site",
    );
    {
      const a = answeredOf(ADEQ_KEYS.waterSource);
      if (a) {
        if (!own(WATER_MAP, a.value)) unknownValue(ADEQ_KEYS.waterSource);
        else {
          const token = WATER_MAP[a.value];
          if (token === null)
            warnOnly("facilityInfo.waterSource", "Tech couldn't tell the water source on site");
          else {
            formData.facilityInfo.waterSource = token;
            fieldProvenance["facilityInfo.waterSource"] = onsiteEntry(
              a,
              token,
              onsiteExplanation(a),
              clip(a.valueLabel, LABEL_MAX),
            );
            markWritten("facilityInfo.waterSource");
          }
        }
      }
    }

    // Keys the contract did not promise
    for (const key of Object.keys(answers)) {
      if (!KNOWN_ADEQ_KEYS.has(key)) addIssue("unknown_key", key);
    }
    for (const key of onSite.unknownKeys) addIssue("unknown_key", key);

    // Overrides and what FieldCall says is still missing
    if (onSite.finishedWithOverride) {
      addIssue("override", undefined, onSite.requiredMissing.map((m) => m.label).join("; "));
    }
    for (const m of onSite.requiredMissing) {
      const key = isFieldKey(m.key) ? m.key : undefined;
      if (m.reasons.includes("value") || m.reasons.includes("unchecked")) {
        addIssue("missing_answer", key, m.reasons.includes("value") ? "value" : "unchecked");
      }
      if (m.reasons.includes("photo")) addIssue("photo", key, "not_taken");
    }

    // Photo targets (the two baffle photos)
    for (const key of PHOTO_KEYS) {
      const a = answers[key];
      const photo = a?.photo ?? null;
      if (!a || photo === null) continue;
      if (photo.status === "ok") {
        photoTargets.push({
          key,
          itemId: a.itemId,
          photo,
          valueLabel: a.status === "answered" ? clip(a.valueLabel, LABEL_MAX) : null,
        });
      } else {
        addIssue("photo", key, photo.status);
      }
    }
    if (
      photoTargets.length === 2 &&
      photoTargets[0].photo.mediaId === photoTargets[1].photo.mediaId
    ) {
      addIssue("photo", ADEQ_KEYS.outletBaffle, "same_photo_both_baffles");
    }

    // More than one tank on the property
    if (typeof base.property.tankCount === "number" && base.property.tankCount > 1) {
      const text = `FieldCall lists ${base.property.tankCount} tanks at this property; the on-site answers are for the main tank.`;
      const path = "septicTank.tanks.0.tankCapacity";
      if (fieldProvenance[path])
        fieldProvenance[path] = { ...fieldProvenance[path], warning: text };
      else warnOnly(path, text);
    }
  } else if (result.kind === "full" && result.payload.onSite.checklist === "none") {
    addIssue("no_checklist");
  } else if (result.kind === "header_only") {
    addIssue("unsupported_contract", undefined, `contract v${result.contractVersion}`);
  }

  // ---------------------------------------------------------------- record facts
  const fact = (path: string, value: string, what: string): void => {
    fieldProvenance[path] = {
      source: "fieldcall",
      state: "prefilled",
      kind: "fill",
      confidence: HEADER_CONFIDENCE,
      value,
      explanation: clip(`FieldCall job${numberText} · ${what}`, 500),
      ...(jobUrl ? { sourceUrl: jobUrl } : {}),
      at: now,
    };
    markWritten(path);
  };
  const chip = (path: string, value: string, confidence: number, explanation: string): void => {
    const key = secondaryKey(path);
    fieldProvenance[key] = {
      source: "fieldcall",
      state: "suggested",
      kind: "fill",
      confidence,
      value,
      explanation: clip(explanation, 500),
      at: now,
    };
    markWritten(key);
  };

  const prop = base.property;
  const street = prop.line1 ? formatStreet(prop.line1, unitOf(prop.line2)) : "";
  if (street) {
    formData.facilityInfo.facilityAddress = street;
    fact("facilityInfo.facilityAddress", street, "service address");
  }
  const city = prop.city ? formatCity(prop.city) : "";
  if (city) {
    formData.facilityInfo.facilityCity = city;
    fact("facilityInfo.facilityCity", city, "city");
  }
  if (rawJobNumber && jobNumber !== rawJobNumber) addIssue("job_number_cut");
  const zip = prop.zip ? formatZip(prop.zip) : null;
  if (zip) {
    formData.facilityInfo.facilityZip = zip;
    fact("facilityInfo.facilityZip", zip, "ZIP");
  }
  const state = (prop.state ?? "").trim();
  if (state && !/^(az|arizona)$/i.test(state))
    addIssue("non_az_state", "facilityInfo.facilityState");
  formData.facilityInfo.facilityState = "AZ";

  const apn = formatApn(prop.apn);
  if (apn) {
    formData.facilityInfo.taxParcelNumber = apn;
    fact("facilityInfo.taxParcelNumber", apn, "parcel number");
  }
  if (base.job.inspectionDate) {
    formData.facilityInfo.dateOfInspection = base.job.inspectionDate;
    fact("facilityInfo.dateOfInspection", base.job.inspectionDate, "date of the completed visit");
  }

  const names = distinctTechNames(base.techs);
  if (names.length > 0) {
    let joined = "";
    for (const name of names) {
      const next = joined ? `${joined}, ${name}` : name;
      if (next.length > EMPLOYEE_MAX) break;
      joined = next;
    }
    if (joined) {
      formData.facilityInfo.employeeName = joined;
      fact("facilityInfo.employeeName", joined, "techs on the job");
    }
  }
  const techShortNames = names.map(shortName).filter(Boolean).join(", ");

  const customerName = (base.customer.name ?? "").replace(/\s+/g, " ").trim();
  if (customerName) {
    chip(
      "facilityInfo.sellerName",
      clip(customerName, 200),
      CHIP_CONFIDENCE,
      `FieldCall customer${jobNumber ? ` (${jobNumber})` : ""}. Often the agent or buyer; check before using.`,
    );
  }

  if (result.kind === "full" && result.payload.onSite.checklist === "legacy") {
    addIssue("legacy_checklist");
    const items = result.payload.onSite.legacyAnswers;
    if (items.length > 0) {
      const text = `Old FieldCall checklist: ${items
        .map((i) => `${i.label}: ${i.value ?? (i.completed ? "checked" : "blank")}`)
        .join("; ")}`;
      chip(
        "septicTank.septicTankComments",
        clip(text, 4000),
        CHIP_CONFIDENCE,
        `Old FieldCall checklist${jobNumber ? ` (${jobNumber})` : ""}`,
      );
    }
  }

  // An email is used exactly as sent or not at all (never cleaned or folded)
  const customerEmail = usableEmail(base.customer.email);
  if (base.customer.email && !customerEmail && opts.importerRole !== "field_tech") {
    addIssue("customer_email_unusable");
  }
  const columns: FieldcallImportPlan["columns"] = {
    facilityAddress: street || null,
    facilityCity: city || null,
    facilityZip: zip,
    customerEmail: opts.importerRole !== "field_tech" ? customerEmail : null,
    fcpJobId: base.job.id,
    fcpJobNumber: jobNumber,
  };

  // ---------------------------------------------------------------- prefill input
  const addressInput = prop.line1 ? buildPrefillAddressInput(prop.line1, city, zip) : null;
  const prefillInput: PrefillInput | null =
    prop.useParcel === true && apn ? { apn } : (addressInput ?? (apn ? { apn } : null));

  return {
    formData,
    fieldProvenance,
    writtenPaths,
    columns,
    prefillInput,
    issues: issues.slice(0, MAX_ISSUES),
    photoTargets,
    techShortNames,
  };
}

/** Non-secondary fill entries: the number the import toast reports */
export function countFilled(plan: FieldcallImportPlan): number {
  return Object.entries(plan.fieldProvenance).filter(
    ([key, entry]) => !isSecondaryKey(key) && entry.kind === "fill",
  ).length;
}

export type { FcpPayload };

import {
  BAFFLE_CONDITIONS,
  CAPACITY_BASIS_OPTIONS,
  CONDITION_OPTIONS,
  WATER_SOURCES,
} from "@/lib/constants/inspection";
import { formatApn } from "@/lib/prefill/apn";
import { getPath } from "@/lib/prefill/merge";
import { fieldProvenanceSchema } from "@/lib/prefill/provenance-schema";
import { isSecondaryKey } from "@/lib/prefill/secondary";
import { createEmptyTank, getDefaultFormValues } from "@/lib/validators/inspection";
import type { FieldcallImportIssue } from "@/types/fieldcall-import";
import { FCP_SIZE } from "./contract";
import { importFormSchema } from "./import-schema";
import {
  CAPACITY_NOT_DETERMINED_REASON,
  type FieldcallImportPlan,
  type ImportFormData,
} from "./map-job";

/**
 * Last line of defence between the mapper and the database: every value the mapper wrote must
 * pass an allowlist built from the IFF constants, or it is reset to its default and reported.
 * Several target fields are plain z.string() in the form schema, so importFormSchema alone would
 * not catch a wrong token there. Fails closed: a written path with no allowlist entry is rejected.
 */
export type PathCheck = (value: unknown) => boolean;

const oneOf = (options: ReadonlyArray<{ value: string }>): PathCheck => {
  const values = new Set(options.map((o) => o.value));
  return (v) => typeof v === "string" && values.has(v);
};
const among =
  (...values: string[]): PathCheck =>
  (v) =>
    typeof v === "string" && values.includes(v);
const text =
  (min: number, max: number): PathCheck =>
  (v) =>
    typeof v === "string" && v.length >= min && v.length <= max;

const baffleToken = oneOf(BAFFLE_CONDITIONS);
const baffleArray: PathCheck = (v) =>
  Array.isArray(v) &&
  v.length >= 1 &&
  v.length <= 3 &&
  new Set(v).size === v.length &&
  v.every((t) => baffleToken(t));

const capacity: PathCheck = (v) => {
  if (typeof v !== "string" || !/^\d{3,5}$/.test(v)) return false;
  const n = Number(v);
  return n >= FCP_SIZE.min && n <= FCP_SIZE.max;
};

const realYmd: PathCheck = (v) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

const T0 = "septicTank.tanks.0";

export const IMPORT_TOKEN_ALLOWLIST: Readonly<Record<string, PathCheck>> = {
  [`${T0}.tankCapacity`]: capacity,
  [`${T0}.capacityBasis`]: oneOf(CAPACITY_BASIS_OPTIONS),
  [`${T0}.capacityNotDeterminedReason`]: (v) => v === CAPACITY_NOT_DETERMINED_REASON,
  [`${T0}.inletBaffleCondition`]: baffleArray,
  [`${T0}.outletBaffleCondition`]: baffleArray,
  [`${T0}.effluentFilterPresent`]: among("present", "not_present"),
  "septicTank.tanksPumped": among("yes", "no"),
  "disposalWorks.hydraulicLoadTestPerformed": among("yes", "no"),
  "facilityInfo.septicTankCondition": oneOf(CONDITION_OPTIONS),
  "facilityInfo.disposalWorksCondition": oneOf(CONDITION_OPTIONS),
  "facilityInfo.waterSource": oneOf(WATER_SOURCES),
  "septicTank.septicTankComments": text(1, 4000),
  "disposalWorks.disposalWorksComments": text(1, 4000),
  "facilityInfo.facilityAddress": text(1, 200),
  "facilityInfo.facilityCity": text(1, 100),
  "facilityInfo.facilityZip": (v) => typeof v === "string" && /^\d{5}$/.test(v),
  "facilityInfo.taxParcelNumber": (v) => typeof v === "string" && formatApn(v) === v,
  "facilityInfo.dateOfInspection": realYmd,
  "facilityInfo.employeeName": text(1, 200),
  "secondary.facilityInfo.sellerName": text(1, 200),
  "secondary.septicTank.septicTankComments": text(1, 4000),
};

type Json = Record<string, unknown>;

function setPath(root: Json, path: string, value: unknown): void {
  const parts = path.split(".");
  let node: unknown = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (node === null || typeof node !== "object") return;
    node = (node as Json)[parts[i]];
  }
  if (node !== null && typeof node === "object") (node as Json)[parts[parts.length - 1]] = value;
}

/** Leaf map: objects and arrays of objects are walked; arrays of scalars are leaves */
function leaves(value: unknown, prefix: string, out: Map<string, string>): void {
  if (Array.isArray(value) && value.some((v) => v !== null && typeof v === "object")) {
    for (const [i, v] of value.entries()) leaves(v, `${prefix}.${i}`, out);
    return;
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Json))
      leaves(v, prefix ? `${prefix}.${k}` : k, out);
    return;
  }
  out.set(prefix, JSON.stringify(value));
}

const COLUMN_FOR_PATH: Record<string, keyof FieldcallImportPlan["columns"]> = {
  "facilityInfo.facilityAddress": "facilityAddress",
  "facilityInfo.facilityCity": "facilityCity",
  "facilityInfo.facilityZip": "facilityZip",
};

/**
 * Pure. Returns a new plan in which every written path that fails its check (or has no check) is
 * reset to the default value, its provenance entry and column removed, and a `token_rejected`
 * issue added. A form value that differs from the defaults without being listed in `writtenPaths`
 * is rejected the same way.
 */
export function assertImportTokens(plan: FieldcallImportPlan, now: string): FieldcallImportPlan {
  const out = structuredClone(plan);
  const defaults = getDefaultFormValues(
    plan.formData.facilityInfo.inspectorName,
  ) as unknown as ImportFormData;
  defaults.septicTank.tanks = [createEmptyTank()];
  const rejectedPaths: string[] = [];
  const reject = (path: string, reason: string): void => {
    if (rejectedPaths.includes(path)) return;
    rejectedPaths.push(path);
    const issue: FieldcallImportIssue = {
      kind: "token_rejected",
      key: path.slice(0, 120),
      reason,
      at: now,
    };
    out.issues.push(issue);
    if (isSecondaryKey(path)) {
      delete out.fieldProvenance[path];
    } else {
      setPath(out.formData as unknown as Json, path, getPath(defaults, path));
      delete out.fieldProvenance[path];
      const column = COLUMN_FOR_PATH[path];
      if (column) out.columns[column] = null as never;
    }
    out.writtenPaths = out.writtenPaths.filter((p) => p !== path);
  };

  for (const path of plan.writtenPaths) {
    const check = IMPORT_TOKEN_ALLOWLIST[path];
    if (!check) {
      reject(path, "path_not_allowed");
      continue;
    }
    const value = isSecondaryKey(path)
      ? plan.fieldProvenance[path]?.value
      : getPath(plan.formData, path);
    if (!check(value)) reject(path, "value_not_allowed");
  }

  // A size that was refused takes the basis that was set because of it along
  const sizeEntry = plan.fieldProvenance[`${T0}.tankCapacity`];
  const basisEntry = plan.fieldProvenance[`${T0}.capacityBasis`];
  if (
    rejectedPaths.includes(`${T0}.tankCapacity`) &&
    sizeEntry?.recordId &&
    basisEntry?.recordId === sizeEntry.recordId
  ) {
    reject(`${T0}.capacityBasis`, "dependent_of_rejected_size");
  }

  // Anything else that differs from the defaults was never recorded by the mapper
  const written = new Set(plan.writtenPaths);
  const want = new Map<string, string>();
  const have = new Map<string, string>();
  leaves(defaults, "", want);
  leaves(out.formData, "", have);
  for (const [path, json] of have) {
    if (want.get(path) !== json && !written.has(path)) reject(path, "path_not_recorded");
  }

  return out;
}

/** Throws Error("import_schema") (no details: they may carry values) unless both schemas accept the plan */
export function assertImportSchemas(plan: FieldcallImportPlan): void {
  if (!importFormSchema.safeParse(plan.formData).success) throw new Error("import_schema");
  if (!fieldProvenanceSchema.safeParse(plan.fieldProvenance).success)
    throw new Error("import_schema");
}

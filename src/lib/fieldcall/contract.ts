/**
 * Facts pinned to the FieldCall contract file docs/contracts/adeq-onsite-v1.json.
 * That file is a byte-for-byte copy of fsm-iff-c commit 2959f6fe; contract.test.ts fails if it
 * changes. To take a new contract: copy it, re-run the gates, update the hash here on purpose.
 */
export const ADEQ_CONTRACT_PATH = "docs/contracts/adeq-onsite-v1.json";
export const ADEQ_CONTRACT_SHA256 =
  "ba4bdcad54d6cca7828755ce8e5e83266e2169ca7fb94b8575961acd13683ae5";
export const FIELDCALL_SCHEMA_VERSION = 1;
export const ADEQ_CONTRACT_VERSION = 1;

export const ADEQ_KEYS = {
  sizeGallons: "adeq.tank.size_gallons",
  inletBaffle: "adeq.tank.inlet_baffle",
  outletBaffle: "adeq.tank.outlet_baffle",
  effluentFilter: "adeq.tank.effluent_filter_present",
  pumped: "adeq.tank.pumped",
  flowTestDone: "adeq.drainfield.flow_test_done",
  flowTestNotes: "adeq.drainfield.flow_test_notes",
  tankCondition: "adeq.overall.tank_condition",
  drainfieldCondition: "adeq.overall.drainfield_condition",
  waterSource: "adeq.overall.water_source",
  notableConcerns: "adeq.overall.notable_concerns",
} as const;
export type AdeqKey = (typeof ADEQ_KEYS)[keyof typeof ADEQ_KEYS];
export const KNOWN_ADEQ_KEYS: ReadonlySet<string> = new Set(Object.values(ADEQ_KEYS));

export const FCP_BAFFLE_VALUES = [
  "present_operational",
  "present_not_operational",
  "not_present",
  "not_determined",
] as const;
export const FCP_CONDITION_VALUES = [
  "operational",
  "operational_with_concerns",
  "not_operational",
  "not_determined",
] as const;
export const FCP_WATER_VALUES = [
  "municipal",
  "private_company",
  "private_well",
  "shared_well",
  "hauled_water",
  "not_determined",
] as const;
export const FCP_SIZE = { min: 200, max: 10_000, notDetermined: "not_determined" } as const;
export const PHOTO_KEYS = [ADEQ_KEYS.inletBaffle, ADEQ_KEYS.outletBaffle] as const;

// FCP_REPORT_CONTRACT_COMMIT: 2ed2b994
export const REPORT_CONTRACT_PATH = "docs/contracts/iff-report-v1.json";
export const REPORT_CONTRACT_SHA256 =
  "e2db22481bc7b5e680b874d2304eb54ac573263e94e5a198566091051e6a5514";
export const REPORT_PATH_TEMPLATE = "/api/integrations/iff/v1/adeq-jobs/:id/report";
export const REPORT_PDF_STORED_MAX_BYTES = 26_214_400;

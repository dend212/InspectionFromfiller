import type { PermitDocumentKind } from "@/lib/ai/permit-extraction-schema";

/**
 * Where a prefilled value came from. Colours/labels in ./sources.ts. `workiz` is only ever
 * written by POST /api/workiz/import (primary address entries + `secondary.*` chips) — it is
 * never a run stage and never enters dedupeProposals. `fieldcall` is only ever written by
 * POST /api/fieldcall/import (on-site answers, header facts, chips); like `workiz` it is never a run stage.
 */
export type PrefillSource = "assessor" | "permit" | "listing" | "scan" | "workiz" | "fieldcall";

/** Lifecycle of a provenance entry for one field */
export type ProvenanceState = "prefilled" | "suggested" | "edited" | "verified";

export type ProvenanceValue = string | boolean | string[];

/** `fill` proposes a value; `warning` only carries a message (never writes a value) */
export type ProposalKind = "fill" | "warning";

export interface ProvenanceEntry {
  source: PrefillSource;
  state: ProvenanceState;
  kind: ProposalKind;
  /** The value we proposed (for `warning`, the empty string) */
  value: ProvenanceValue;
  /** 0–1 */
  confidence: number;
  /** One line shown in the popover, e.g. "Permit OW-17-00474 · Discharge Authorization p.1" */
  explanation: string;
  /** Verbatim quote from the source, if any */
  evidence?: string;
  /** Link to the source: Zillow URL, assessor page, or /api/inspections/{id}/records/{recordId}#page=N */
  sourceUrl?: string;
  recordId?: string;
  page?: number;
  runId?: string;
  /** ISO timestamp of when the entry was written/updated */
  at: string;
  /**
   * A caution attached to a filled/suggested/edited entry by a `warning` proposal for the same
   * path (e.g. the listing says "Sewer" while the assessor filled Residential). One provenance
   * slot per path, so the warning rides on the entry instead of replacing it; the amber line
   * under the field is dismissed on its own (`dismissWarning`).
   */
  warning?: string;
  /**
   * Only on a "suggested" entry that replaced an "edited" one: the user's entry as it was
   * before a later run proposed a different value. Dismissing the chip restores it
   * verbatim; accepting drops it. Never nested.
   */
  prior?: Omit<ProvenanceEntry, "prior">;
}

/** Keyed by dotted form field path, e.g. "septicTank.tankCapacity" */
export type FieldProvenance = Record<string, ProvenanceEntry>;

/** Which document a permit-stage proposal came from; lower `docRank` outranks higher (see DOC_CLASS_RANK) */
export interface ProposalAuthority {
  docRank: number;
  /**
   * ISO yyyy-mm-dd: the record's extracted issue date for permit-class kinds (DA / ATC), else its
   * EDMS doc date for transfer / abandonment kinds. Within one class the newer document wins;
   * absent = undated, which loses to any dated document of the same class.
   */
  docDate?: string;
}

/** What a prefill stage proposes for one field; the client merges these into the form */
export interface ProposedField {
  fieldPath: string;
  value: ProvenanceValue;
  kind: ProposalKind;
  /** `warning` is never proposed directly — a `kind: "warning"` proposal becomes one in merge */
  provenance: Omit<ProvenanceEntry, "state" | "value" | "at" | "kind" | "warning">;
  /**
   * Permit-stage record proposals only; absent elsewhere. An absent authority is the phase-2
   * EDMS index row: dedupe treats it as rank 0 (DA class) and never displaces it by date.
   */
  authority?: ProposalAuthority;
}

export type PrefillTrigger =
  | "apn_lookup"
  | "manual"
  | "webhook"
  | "workiz_import"
  | "fieldcall_import";
export type PrefillRunStatus = "queued" | "running" | "awaiting_selection" | "done" | "failed";
export type StageStatus = "pending" | "running" | "done" | "not_found" | "error" | "skipped";

export interface StageLink {
  label: string;
  url: string;
}

export interface PrefillStage {
  status: StageStatus;
  startedAt?: string;
  finishedAt?: string;
  /** One line for the tile, e.g. "2 permits found" / "No Zillow listing found for 8911 E Cave Creek Rd" */
  summary?: string;
  error?: string;
  links: StageLink[];
}

export interface PrefillStages {
  assessor: PrefillStage;
  listing: PrefillStage;
  permits: PrefillStage;
}

export interface PrefillAddress {
  streetNumber: string;
  streetName: string;
  streetDir?: string;
  city?: string;
  zip?: string;
  /** Single-line address for the listing lookup, e.g. "8911 E Cave Creek Rd, Carefree, AZ 85377" */
  full?: string;
}

export interface PrefillInput {
  apn?: string;
  address?: PrefillAddress;
  subdivision?: string;
  lot?: string;
  /**
   * Set only by Import from Workiz when the job carried a valid 5-digit ZIP: the assessor
   * address lookup must match that ZIP instead of falling back to the first row (spec §5.4).
   * Manual runs never set it.
   */
  zipMustMatch?: boolean;
}

export type PermitArchive = "edms_env" | "edms_eplpav";

/**
 * A permit document we might extract from. `key` is stable across searches
 * (EDMS document IDs are ephemeral and are never persisted).
 */
export interface PermitCandidate {
  /** `${archive}:${permitNumber}:${docType}:${docDate ?? ""}` */
  key: string;
  archive: PermitArchive;
  permitNumber: string;
  docType: string;
  docDate?: string;
  description?: string;
  streetAddress?: string;
  city?: string;
  zip?: string;
  subdivision?: string;
  lot?: string;
  apn?: string;
  score: number;
}

export type ExtractionStatus = "pending" | "done" | "skipped" | "failed";

export interface InspectionRecordDTO {
  id: string;
  source: PermitArchive;
  permitNumber: string;
  docType: string;
  docDate: string | null;
  description: string | null;
  pageCount: number | null;
  sizeBytes: number | null;
  selected: boolean;
  extractionStatus: ExtractionStatus;
  extractionError: string | null;
  isAbandonment: boolean;
  /** What the model read the document to be; null until it has been read (`other` = could not tell) */
  documentKind: PermitDocumentKind | null;
  /** Auth-gated route that 302s to a signed URL */
  downloadUrl: string;
}

export interface PrefillRunDTO {
  id: string;
  inspectionId: string;
  trigger: PrefillTrigger;
  status: PrefillRunStatus;
  input: PrefillInput;
  stages: PrefillStages;
  proposals: ProposedField[];
  candidates: PermitCandidate[];
  error: string | null;
  appliedAt: string | null;
  createdAt: string;
  finishedAt: string | null;
  records: InspectionRecordDTO[];
}

/** Values at or above this confidence fill the field directly; below → suggestion chip */
export const PREFILL_FILL_THRESHOLD = 0.75;
/** Handwritten facts below this confidence are re-asked on the stronger model */
export const HANDWRITING_ESCALATION_THRESHOLD = 0.6;
/** Max prefill runs per inspection per rolling hour */
export const MAX_PREFILL_RUNS_PER_HOUR = 3;
/** Max permit documents extracted per run */
export const MAX_DOCUMENTS_PER_RUN = 3;
/** Skip documents larger than this (bytes) — Claude request cap is 32 MB */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

export function emptyStages(): PrefillStages {
  const s = (): PrefillStage => ({ status: "pending", links: [] });
  return { assessor: s(), listing: s(), permits: s() };
}

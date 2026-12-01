/**
 * Wire types for the FieldCall import. Lives in src/types (not src/lib/fieldcall) so client
 * components can import it without touching server modules.
 */
import type { InspectionMatchResult } from "@/types/inspection-matches";

export type FieldcallIssueKind =
  | "missing_answer"
  | "invalid_answer"
  | "unknown_value"
  | "unknown_key"
  | "token_rejected"
  | "photo"
  | "legacy_checklist"
  | "no_checklist"
  | "override"
  | "unsupported_contract"
  | "non_az_state"
  | "job_number_cut"
  | "customer_email_unusable";

export type FieldcallPhotoReason =
  | "rejected"
  | "missing"
  | "not_taken"
  | "bad_url"
  | "expired"
  | "fetch_failed"
  | "too_large"
  | "heic_unsupported"
  | "unsupported_format"
  | "undecodable"
  | "store_failed"
  | "same_photo_both_baffles"
  /** FieldCall no longer has this photo or its answer at all (a retry found nothing to copy) */
  | "gone"
  /** written with the draft before the copy starts; replaced by the copy result. Seen only if the import was cut short */
  | "still_copying";

/**
 * One thing that could not be imported. `key` is an `adeq.*` key or a form path (token_rejected);
 * `reason` (<= 300 chars) holds only codes or contract labels, never free text from FieldCall.
 */
export interface FieldcallImportIssue {
  kind: FieldcallIssueKind;
  key?: string;
  reason?: string;
  at: string;
}

export type FieldcallImporterRole = "admin" | "office_staff" | "field_tech";

export type FieldcallExisting =
  | { canOpen: true; inspectionId: string; status: string }
  | { canOpen: false };

export interface FieldcallJobRow {
  jobId: string;
  jobNumber: string | null;
  status: string;
  inspectionDate: string | null;
  street: string;
  city: string;
  techShortNames: string[];
  onSite: {
    checklist: "adeq_onsite" | "legacy" | "none";
    requiredTotal: number;
    requiredDone: number;
    photos: number;
    finishedWithOverride: boolean;
  };
  /** admin and office_staff only */
  payment?: { status: "clear" | "owed" | "no_invoice"; balanceCents: number | null };
  existing: FieldcallExisting | null;
  possibleMatches?: InspectionMatchResult;
  meIsOnJob: boolean;
}

export interface FieldcallJobsResponse {
  jobs: FieldcallJobRow[];
  fetchedAt: string;
  role: FieldcallImporterRole;
  truncated?: true;
  matchCheckFailed?: true;
  /** admin and office_staff only */
  inspectors?: Array<{ id: string; fullName: string }>;
  defaultInspectorId?: string;
  /** admin only, and only when less than 30 days away */
  keyExpiresAt?: string;
}

export type FieldcallRouteErrorCode =
  | "fieldcall_not_configured"
  | "fieldcall_auth_failed"
  | "fieldcall_rate_limited"
  | "fieldcall_unavailable"
  | "fieldcall_bad_response"
  | "fieldcall_contract_mismatch"
  | "fieldcall_job_not_found"
  | "not_importable"
  | "invalid_request"
  | "unsupported_media_type"
  | "payload_too_large"
  | "already_imported"
  | "not_on_job"
  | "email_mismatch"
  | "inspector_required"
  | "inspector_invalid"
  | "rate_limited"
  | "not_linked"
  | "no_pdf"
  | "not_sent"
  | "not_draft"
  | "internal";

export interface FieldcallErrorBody {
  error: string;
  code: FieldcallRouteErrorCode;
  retryAfterSeconds?: number;
}

export interface FieldcallImportCreated {
  inspectionId: string;
  existing: false;
  jobNumber: string | null;
  filled: number;
  photos: { copied: number; failed: number };
  issues: number;
  prefill:
    | { status: "started"; runId: string }
    | { status: "skipped"; reason: "address_unparseable" }
    | { status: "failed" };
}

export interface FieldcallImportExisting {
  inspectionId: string;
  existing: true;
  status: string;
}

export type FieldcallImportResponse = FieldcallImportCreated | FieldcallImportExisting;

export interface FieldcallPhotoRetryResponse {
  copied: number;
  already: number;
  failed: Array<{ key: string; reason: FieldcallPhotoReason }>;
}

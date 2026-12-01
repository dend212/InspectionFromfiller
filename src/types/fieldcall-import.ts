/**
 * Wire types for the FieldCall import. Lives in src/types (not src/lib/fieldcall) so client
 * components can import it without touching server modules.
 */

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
  | "non_az_state";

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
  | "same_photo_both_baffles";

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

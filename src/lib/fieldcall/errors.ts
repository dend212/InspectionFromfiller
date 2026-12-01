export type FieldcallErrorCode =
  | "rejected"
  | "not_configured"
  | "auth_failed"
  | "not_found"
  | "not_ready"
  | "rate_limited"
  | "unavailable"
  | "bad_response"
  | "contract_mismatch";

export class FieldcallError extends Error {
  readonly code: FieldcallErrorCode;
  readonly status?: number;
  /** Number of schema issues behind a bad_response / contract_mismatch; never their content. */
  readonly issueCount?: number;

  readonly fcpCode?: string;

  constructor(code: FieldcallErrorCode, status?: number, issueCount?: number, fcpCode?: string) {
    super(`FieldCall ${code}${status ? ` (HTTP ${status})` : ""}`);
    this.name = "FieldcallError";
    this.code = code;
    this.status = status;
    this.issueCount = issueCount;
    this.fcpCode =
      fcpCode && (FCP_ERROR_CODES as readonly string[]).includes(fcpCode) ? fcpCode : undefined;
  }
}

/**
 * FieldCall error codes (the `error` enum in the contract file). Used only to decide whether an
 * `error` value from a response body is safe to write to a log line.
 */
export const FCP_READ_ERROR_CODES = [
  "unauthorized",
  "wrong_key_scope",
  "creator_not_authorized",
  "rate_limited",
  "invalid_query",
  "invalid_job_id",
  "not_found",
  "not_ready",
  "internal_error",
] as const;

export const FCP_REPORT_ERROR_CODES = [
  "unauthorized",
  "wrong_key_scope",
  "creator_not_authorized",
  "rate_limited",
  "invalid_job_id",
  "invalid_request",
  "not_found",
  "not_ready",
  "job_not_finished",
  "job_cancelled",
  "pdf_url_not_allowed",
  "not_a_pdf",
  "hash_mismatch",
  "pdf_fetch_failed",
  "pdf_store_failed",
  "not_configured",
  "internal_error",
] as const;
export const FCP_ERROR_CODES: readonly string[] = [
  ...new Set([...FCP_READ_ERROR_CODES, ...FCP_REPORT_ERROR_CODES]),
];

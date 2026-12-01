import { NextResponse } from "next/server";
import type { FieldcallErrorBody, FieldcallRouteErrorCode } from "@/types/fieldcall-import";
import { FIELDCALL_ERROR_TEXT as TEXT } from "./error-copy";
import type { FieldcallError } from "./errors";

/** Fixed, plain-English messages only. Nothing from FieldCall or the database is ever forwarded. */
export const RATE_LIMIT_RETRY_AFTER_SECONDS = 60;

export function errorResponse(
  status: number,
  code: FieldcallRouteErrorCode,
  error: string,
  extra: { retryAfterSeconds?: number } = {},
): NextResponse<FieldcallErrorBody> {
  return NextResponse.json<FieldcallErrorBody>(
    { error, code, ...extra },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export function internalErrorResponse(): NextResponse<FieldcallErrorBody> {
  return errorResponse(500, "internal", "Something went wrong on our side. Try again in a minute.");
}

export function fieldcallErrorResponse(
  err: FieldcallError,
  context: "list" | "import" | "photos",
): NextResponse<FieldcallErrorBody> {
  switch (err.code) {
    case "not_configured":
      return errorResponse(503, "fieldcall_not_configured", TEXT.fieldcall_not_configured);
    case "auth_failed":
      return errorResponse(502, "fieldcall_auth_failed", TEXT.fieldcall_auth_failed);
    case "rate_limited":
      return errorResponse(503, "fieldcall_rate_limited", TEXT.fieldcall_rate_limited, {
        retryAfterSeconds: RATE_LIMIT_RETRY_AFTER_SECONDS,
      });
    case "bad_response":
      return errorResponse(502, "fieldcall_bad_response", TEXT.fieldcall_bad_response);
    case "contract_mismatch":
      return errorResponse(502, "fieldcall_contract_mismatch", TEXT.fieldcall_contract_mismatch);
    case "not_found":
      if (context === "list")
        return errorResponse(503, "fieldcall_unavailable", TEXT.fieldcall_unavailable);
      return errorResponse(404, "fieldcall_job_not_found", TEXT.fieldcall_job_not_found);
    case "not_ready":
      return errorResponse(422, "not_importable", TEXT.not_importable);
    default:
      return errorResponse(503, "fieldcall_unavailable", TEXT.fieldcall_unavailable);
  }
}

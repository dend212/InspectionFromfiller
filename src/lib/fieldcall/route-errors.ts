import { NextResponse } from "next/server";
import type { FieldcallErrorBody, FieldcallRouteErrorCode } from "@/types/fieldcall-import";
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

const UNAVAILABLE_TEXT =
  "FieldCall isn't answering right now. Try again in a minute, or create a blank inspection.";

export function fieldcallErrorResponse(
  err: FieldcallError,
  context: "list" | "import" | "photos",
): NextResponse<FieldcallErrorBody> {
  switch (err.code) {
    case "not_configured":
      return errorResponse(
        503,
        "fieldcall_not_configured",
        "FieldCall import isn't set up on this server yet.",
      );
    case "auth_failed":
      return errorResponse(
        502,
        "fieldcall_auth_failed",
        "FieldCall rejected the connection key. An admin needs to check the Inspection Form Filler key in FieldCall → Settings → API.",
      );
    case "rate_limited":
      return errorResponse(
        503,
        "fieldcall_rate_limited",
        "FieldCall is busy. Try again in a minute.",
        { retryAfterSeconds: RATE_LIMIT_RETRY_AFTER_SECONDS },
      );
    case "bad_response":
      return errorResponse(
        502,
        "fieldcall_bad_response",
        "FieldCall sent a response this app couldn't read.",
      );
    case "contract_mismatch":
      return errorResponse(
        502,
        "fieldcall_contract_mismatch",
        "FieldCall and this app disagree on the data format. Ask an admin to update the app.",
      );
    case "not_found":
      if (context === "list") return errorResponse(503, "fieldcall_unavailable", UNAVAILABLE_TEXT);
      return errorResponse(
        404,
        "fieldcall_job_not_found",
        "This job isn't available in FieldCall anymore.",
      );
    case "not_ready":
      return errorResponse(422, "not_importable", "This job isn't finished in FieldCall yet.");
    default:
      return errorResponse(503, "fieldcall_unavailable", UNAVAILABLE_TEXT);
  }
}

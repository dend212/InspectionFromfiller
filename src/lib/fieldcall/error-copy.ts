import type { FieldcallRouteErrorCode } from "@/types/fieldcall-import";

/**
 * What the screen says when FieldCall can't be reached or answers badly. Plain English, no codes.
 * Browser-safe: the routes use it for their `error` text and the picker for its messages, so the
 * two can never drift apart.
 */
export const FIELDCALL_ERROR_TEXT = {
  fieldcall_not_configured: "FieldCall import isn't set up on this server yet.",
  fieldcall_auth_failed:
    "FieldCall rejected the connection key. An admin needs to check the Inspection Form Filler key in FieldCall → Settings → API.",
  fieldcall_rate_limited: "FieldCall is busy. Try again in a minute.",
  fieldcall_unavailable:
    "FieldCall isn't answering right now. Try again in a minute, or create a blank inspection.",
  fieldcall_bad_response: "FieldCall sent a response this app couldn't read.",
  fieldcall_contract_mismatch:
    "FieldCall and this app disagree on the data format. Ask an admin to update the app.",
  fieldcall_job_not_found: "This job isn't available in FieldCall anymore.",
  not_importable: "This job isn't finished in FieldCall yet.",
  email_mismatch:
    "Your sign-in email and your profile email don't match, so FieldCall jobs can't be matched to you. Ask an admin.",
} satisfies Partial<Record<FieldcallRouteErrorCode, string>>;

export const SESSION_EXPIRED_TEXT = "Your session expired. Sign in again.";
export const ROLE_FORBIDDEN_TEXT = "Your role can't import from FieldCall.";
export const IMPORT_FAILED_TEXT = "Couldn't import this job. Try again.";

import { NextResponse } from "next/server";
import { FieldcallError } from "@/lib/fieldcall/errors";
import { UUID_RE } from "@/lib/fieldcall/ids";
import { loadLinkedInspection } from "@/lib/fieldcall/import-store";
import { retryFieldcallPhotos } from "@/lib/fieldcall/photo-retry";
import { takeToken } from "@/lib/fieldcall/rate-limit";
import { checkBodyHeaders } from "@/lib/fieldcall/read-json";
import { requireFieldcallImporter } from "@/lib/fieldcall/route-auth";
import {
  errorResponse,
  fieldcallErrorResponse,
  internalErrorResponse,
} from "@/lib/fieldcall/route-errors";
import { logDbError } from "@/lib/log-db-error";
import { checkInspectionAccess } from "@/lib/supabase/auth-helpers";
import { createClient } from "@/lib/supabase/server";
import type { FieldcallPhotoRetryResponse } from "@/types/fieldcall-import";

export const maxDuration = 120;

const NOT_LINKED = "This report wasn't imported from FieldCall.";

/**
 * POST /api/inspections/[id]/fieldcall/photos: try again to copy the baffle photos of an imported
 * draft. Role and ownership come from the session (checkInspectionAccess), only drafts, 10 a
 * minute per person. Photos already copied are skipped, so a double click changes nothing.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireFieldcallImporter();
  if (!auth.ok) return auth.response;
  // This route reads no body; one that is sent must still be JSON and small
  const refused = checkBodyHeaders(request);
  if (refused) return refused;
  if (!UUID_RE.test(id)) return errorResponse(404, "not_linked", NOT_LINKED);

  try {
    const inspection = await loadLinkedInspection(id);
    if (!inspection || !inspection.fcpJobId) return errorResponse(404, "not_linked", NOT_LINKED);

    const supabase = await createClient();
    const access = await checkInspectionAccess(supabase, auth.user.id, inspection.inspectorId);
    if (!access.allowed) {
      return NextResponse.json(
        { error: "You can't change this report." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (inspection.status !== "draft") {
      return errorResponse(
        409,
        "not_draft",
        "Photos can only be copied while the report is still a draft.",
      );
    }

    const token = takeToken(`fieldcall-photos:${auth.user.id}`, { max: 10, windowMs: 60_000 });
    if (!token.ok) {
      return errorResponse(429, "rate_limited", "Too many tries. Wait a minute.", {
        retryAfterSeconds: token.retryAfterSeconds,
      });
    }

    const result = await retryFieldcallPhotos({
      id: inspection.id,
      fcpJobId: inspection.fcpJobId,
      fcpJobNumber: inspection.fcpJobNumber,
      importIssues: inspection.fcpImportIssues,
    });
    return NextResponse.json<FieldcallPhotoRetryResponse>(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof FieldcallError) return fieldcallErrorResponse(err, "photos");
    logDbError("photo_retry", err, {}, "fieldcall-import");
    return internalErrorResponse();
  }
}

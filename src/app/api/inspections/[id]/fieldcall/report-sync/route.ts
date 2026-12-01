import { NextResponse } from "next/server";
import { UUID_RE } from "@/lib/fieldcall/ids";
import { takeToken } from "@/lib/fieldcall/rate-limit";
import { checkBodyHeaders } from "@/lib/fieldcall/read-json";
import {
  loadReportSyncTarget,
  markReportSyncPending,
  syncReportToFieldcall,
} from "@/lib/fieldcall/report-sync";
import { requireFieldcallImporter } from "@/lib/fieldcall/route-auth";
import { errorResponse, internalErrorResponse } from "@/lib/fieldcall/route-errors";
import { logDbError } from "@/lib/log-db-error";
export const maxDuration = 120;
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const requestStart = Date.now();
  const { id } = await params;
  const auth = await requireFieldcallImporter();
  if (!auth.ok) return auth.response;
  if (auth.role !== "admin" && auth.role !== "office_staff")
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  const refused = checkBodyHeaders(request);
  if (refused) return refused;
  const notLinked = () =>
    errorResponse(404, "not_linked", "This report wasn't imported from FieldCall.");
  if (!UUID_RE.test(id)) return notLinked();
  try {
    const target = await loadReportSyncTarget(id);
    if (!target?.fcpJobId) return notLinked();
    if (!target.finalizedPdfPath || !target.completedAt)
      return errorResponse(409, "no_pdf", "Finalize the report first.");
    if (!target.sentAt)
      return errorResponse(409, "not_sent", "Send the report to the customer first.");
    const token = takeToken(`fieldcall-report:${auth.user.id}`, { max: 10, windowMs: 60_000 });
    if (!token.ok)
      return errorResponse(429, "rate_limited", "Too many tries. Wait a minute.", {
        retryAfterSeconds: token.retryAfterSeconds,
      });
    await markReportSyncPending(id, target.completedAt);
    const outcome = await syncReportToFieldcall({
      inspectionId: id,
      sentByName: target.sentByName || "an office user",
      deadline: requestStart + 110_000,
      expectedCompletedAt: target.completedAt,
    });
    return NextResponse.json(
      { ...outcome, updatedAt: new Date().toISOString() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    logDbError("report_retry", err, {}, "fieldcall-report");
    return internalErrorResponse();
  }
}

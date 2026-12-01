import { NextResponse } from "next/server";
import { listFieldcallJobs } from "@/lib/fieldcall/client";
import { getFieldcallConfig } from "@/lib/fieldcall/config";
import { FIELDCALL_ERROR_TEXT } from "@/lib/fieldcall/error-copy";
import { FieldcallError } from "@/lib/fieldcall/errors";
import {
  type FcpLinkedRow,
  findInspectionsByFcpJobIds,
  loadInspectorCandidates,
  loadProfile,
} from "@/lib/fieldcall/import-store";
import { isOnJob, shortNames } from "@/lib/fieldcall/inspector";
import { takeToken } from "@/lib/fieldcall/rate-limit";
import {
  fieldTechEmail,
  requireFieldcallImporter,
  verifiedSessionEmail,
} from "@/lib/fieldcall/route-auth";
import {
  errorResponse,
  fieldcallErrorResponse,
  internalErrorResponse,
} from "@/lib/fieldcall/route-errors";
import { formatCity, formatStreet, formatZip, unitOf } from "@/lib/import-text";
import { findPossibleDuplicatesBatch } from "@/lib/inspection-matches/find";
import { PICKER_MATCH_LIMIT } from "@/lib/inspection-matches/match";
import { buildMatchQuery } from "@/lib/inspection-matches/normalize";
import { logDbError } from "@/lib/log-db-error";
import { formatApn } from "@/lib/prefill/apn";
import type {
  FieldcallExisting,
  FieldcallImporterRole,
  FieldcallJobRow,
  FieldcallJobsResponse,
} from "@/types/fieldcall-import";
import type { InspectionMatchResult } from "@/types/inspection-matches";

// FieldCall has its own 15 s per attempt and at most 6 s of retry waiting; the DB work fits in the rest
export const maxDuration = 30;

const KEY_EXPIRY_WARNING_MS = 30 * 86_400_000;
const NO_STORE = { "Cache-Control": "no-store" };

function existingFor(
  jobId: string,
  links: FcpLinkedRow[],
  userId: string,
  role: FieldcallImporterRole,
): FieldcallExisting | null {
  const link = links.find((l) => l.fcpJobId.toLowerCase() === jobId.toLowerCase());
  if (!link) return null;
  // Same rule as checkInspectionAccess: the owner, admin and office staff may open it
  if (link.inspectorId === userId || role === "admin" || role === "office_staff") {
    return { canOpen: true, inspectionId: link.id, status: link.status };
  }
  return { canOpen: false };
}

/**
 * GET /api/fieldcall/jobs: finished ADEQ jobs waiting for a report. The role comes from the
 * session; a field tech only ever gets the jobs they were on, and no customer name, tech email,
 * payment, inspector list or key expiry. `existing` and `possibleMatches` are computed per request.
 */
export async function GET() {
  const auth = await requireFieldcallImporter();
  if (!auth.ok) return auth.response;
  const { user, role } = auth;

  // A field tech is matched to jobs by an email that BOTH their confirmed session and their own
  // profile (set by an admin) carry; if they differ or either is missing they see no FieldCall jobs
  // (office staff and admins: the plain confirmed session email, only for the "on this job" flag)
  let sessionEmail: string | null = verifiedSessionEmail(user);
  if (role === "field_tech") {
    let profile: Awaited<ReturnType<typeof loadProfile>>;
    try {
      profile = await loadProfile(user.id);
    } catch (err) {
      logDbError("jobs_profile", err, {}, "fieldcall-import");
      return internalErrorResponse();
    }
    sessionEmail = fieldTechEmail(user, profile?.email);
    if (!sessionEmail) {
      return errorResponse(403, "email_mismatch", FIELDCALL_ERROR_TEXT.email_mismatch);
    }
  }

  const token = takeToken(`fieldcall-list:${user.id}`, { max: 10, windowMs: 60_000 });
  if (!token.ok) {
    return errorResponse(429, "rate_limited", "Too many refreshes. Wait a minute.", {
      retryAfterSeconds: token.retryAfterSeconds,
    });
  }

  let fetched: Awaited<ReturnType<typeof listFieldcallJobs>>;
  try {
    fetched = await listFieldcallJobs();
  } catch (err) {
    if (err instanceof FieldcallError) return fieldcallErrorResponse(err, "list");
    // Only the class name: the message could carry text from the response
    const name = err instanceof Error ? err.name : "unknown";
    console.error(`[fieldcall] job list failed: ${name}`);
    return internalErrorResponse();
  }
  const { list, keyExpiresAt } = fetched;
  const defaultInspectorId = getFieldcallConfig()?.defaultInspectorId ?? null;

  // A field tech's rows are cut down BEFORE anything else is looked up for them
  const jobs = list.jobs.filter((job) => role !== "field_tech" || isOnJob(sessionEmail, job.techs));

  const matchLookup = findPossibleDuplicatesBatch(
    jobs.map((job) => ({
      key: job.jobId,
      query: buildMatchQuery({
        facilityAddress: formatStreet(
          job.serviceAddress.line1 ?? "",
          unitOf(job.serviceAddress.line2),
        ),
        facilityCity: formatCity(job.serviceAddress.city ?? ""),
        facilityZip: formatZip(job.serviceAddress.zip ?? "") ?? "",
        taxParcelNumber: formatApn(job.serviceAddress.apn) ?? "",
      }),
      excludeFcpJobIds: [job.jobId],
    })),
    { userId: user.id, privileged: role !== "field_tech" },
    { limit: PICKER_MATCH_LIMIT },
  ).catch((err: unknown) => {
    logDbError("jobs_match_lookup", err, {}, "fieldcall-import");
    return null;
  });

  let links: FcpLinkedRow[];
  let candidates: Array<{ id: string; fullName: string }> = [];
  let possible: Map<string, InspectionMatchResult> | null;
  try {
    [links, candidates, possible] = await Promise.all([
      findInspectionsByFcpJobIds(jobs.map((job) => job.jobId)),
      role === "field_tech" ? Promise.resolve([]) : loadInspectorCandidates(),
      matchLookup,
    ]);
  } catch (err) {
    logDbError("jobs_existing_lookup", err, {}, "fieldcall-import");
    return internalErrorResponse();
  }

  const rows: FieldcallJobRow[] = jobs.map((job) => {
    const found = possible?.get(job.jobId);
    return {
      jobId: job.jobId,
      jobNumber: job.jobNumber,
      status: job.status,
      inspectionDate: job.inspectionDate,
      street: formatStreet(job.serviceAddress.line1 ?? "", unitOf(job.serviceAddress.line2)),
      city: formatCity(job.serviceAddress.city ?? ""),
      techShortNames: shortNames(job.techs.map((t) => t.name)),
      onSite: { ...job.onSite },
      ...(role !== "field_tech"
        ? { payment: { status: job.report.payment, balanceCents: job.report.balanceCents } }
        : {}),
      existing: existingFor(job.jobId, links, user.id, role),
      ...(found && found.matches.length + found.hiddenCount > 0 ? { possibleMatches: found } : {}),
      meIsOnJob: isOnJob(sessionEmail, job.techs),
    };
  });

  const body: FieldcallJobsResponse = {
    jobs: rows,
    fetchedAt: new Date().toISOString(),
    role,
    ...(list.truncated ? { truncated: true as const } : {}),
    ...(possible === null ? { matchCheckFailed: true as const } : {}),
    ...(role !== "field_tech"
      ? {
          inspectors: candidates,
          ...(defaultInspectorId && candidates.some((c) => c.id === defaultInspectorId)
            ? { defaultInspectorId }
            : {}),
        }
      : {}),
  };
  if (role === "admin" && keyExpiresAt) {
    const t = Date.parse(keyExpiresAt);
    if (Number.isFinite(t) && t - Date.now() < KEY_EXPIRY_WARNING_MS)
      body.keyExpiresAt = keyExpiresAt;
  }
  return NextResponse.json(body, { headers: NO_STORE });
}

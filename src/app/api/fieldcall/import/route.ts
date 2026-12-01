import { after, NextResponse } from "next/server";
import { z } from "zod";
import { getFieldcallPayload } from "@/lib/fieldcall/client";
import { getFieldcallConfig } from "@/lib/fieldcall/config";
import { CUSTOMER_EMAIL_PROVENANCE_KEY, customerEmailEntry } from "@/lib/fieldcall/customer-email";
import { FIELDCALL_ERROR_TEXT } from "@/lib/fieldcall/error-copy";
import { FieldcallError } from "@/lib/fieldcall/errors";
import { UUID_RE } from "@/lib/fieldcall/ids";
import {
  type FcpLinkedRow,
  findInspectionsByFcpJobIds,
  insertFieldcallInspection,
  loadProfile,
  replacePhotoIssues,
  resolveInspector,
} from "@/lib/fieldcall/import-store";
import { chooseInspector, isOnJob } from "@/lib/fieldcall/inspector";
import { countFilled, mapFieldcallJob, photoTargetsOf } from "@/lib/fieldcall/map-job";
import { applyPhotoResults, sourceRefsOf } from "@/lib/fieldcall/photo-issues";
import { retryFieldcallPhotos } from "@/lib/fieldcall/photo-retry";
import {
  copyFieldcallPhotos,
  createPhotoCopyDeps,
  type PhotoCopyResult,
} from "@/lib/fieldcall/photos";
import { takeToken } from "@/lib/fieldcall/rate-limit";
import { readJsonBody } from "@/lib/fieldcall/read-json";
import { fieldTechEmail, requireFieldcallImporter } from "@/lib/fieldcall/route-auth";
import {
  errorResponse,
  fieldcallErrorResponse,
  internalErrorResponse,
} from "@/lib/fieldcall/route-errors";
import { assertImportSchemas, assertImportTokens } from "@/lib/fieldcall/token-guard";
import { logDbError } from "@/lib/log-db-error";
import { isUniqueViolation } from "@/lib/prefill/db-errors";
import { runPrefill } from "@/lib/prefill/run-prefill";
import { createRun } from "@/lib/prefill/run-store";
import { sanitizeProvenance } from "@/lib/prefill/sanitize-provenance";
import type {
  FieldcallImportCreated,
  FieldcallImportExisting,
  FieldcallImporterRole,
  FieldcallImportIssue,
} from "@/types/fieldcall-import";

// Photos are copied before the answer (up to 20 s each, in parallel); the records lookup continues
// in after() with a 240 s budget. Same as the prefill route and the Workiz import
export const maxDuration = 300;

// Not exported: a route module may only export Next.js route fields
const importBodySchema = z.strictObject({
  jobId: z.string().regex(UUID_RE),
  inspectorId: z.string().regex(UUID_RE).optional(),
});

const SCOPE = "fieldcall-import";

/** A job number goes into a log line only when it looks like one */
const logJob = (n: string | null | undefined): string =>
  n && /^[A-Za-z0-9._-]{1,40}$/.test(n) ? n : "-";

/** 200 when the caller may open it (checkInspectionAccess rule), else 409 with no id */
function existingResponse(link: FcpLinkedRow, userId: string, role: FieldcallImporterRole) {
  const canOpen = link.inspectorId === userId || role === "admin" || role === "office_staff";
  if (!canOpen) {
    return errorResponse(
      409,
      "already_imported",
      "This FieldCall job was already imported by another inspector.",
    );
  }
  // Photos that are missing get another try after the answer is sent (decision 9), but only while
  // the photo-retry allowance (the same one as the Retry photos button) has room
  const retryAllowed =
    link.status === "draft" &&
    takeToken(`fieldcall-photos:${userId}`, { max: 10, windowMs: 60_000 }).ok;
  if (retryAllowed) {
    after(() =>
      retryFieldcallPhotos({
        id: link.id,
        fcpJobId: link.fcpJobId,
        fcpJobNumber: link.fcpJobNumber,
        importIssues: link.importIssues,
      }).then(
        () => undefined,
        (err: unknown) => {
          console.error(
            `[${SCOPE}] photo retry failed reason=${err instanceof Error ? err.name : "unknown"}`,
          );
        },
      ),
    );
  }
  return NextResponse.json<FieldcallImportExisting>(
    { inspectionId: link.id, existing: true, status: link.status },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * POST /api/fieldcall/import  { jobId, inspectorId? }
 * Creates a draft from a finished FieldCall ADEQ job. Order matters: role (session) → body →
 * existing draft → inspector → FieldCall → field-tech scope → map + safety guard → one INSERT
 * (the unique fcp_job_id index makes a double click or a second tab harmless) → photos → prefill.
 * Nothing is written before the checks pass. DB errors are logged with logDbError only.
 */
export async function POST(request: Request) {
  const auth = await requireFieldcallImporter();
  if (!auth.ok) return auth.response;
  const { user, role } = auth;

  const limit = takeToken(`fieldcall-import:${user.id}`, { max: 10, windowMs: 60_000 });
  if (!limit.ok) {
    return errorResponse(
      429,
      "rate_limited",
      "Too many imports at once. Wait a minute and try again.",
      { retryAfterSeconds: limit.retryAfterSeconds },
    );
  }

  // A field tech is matched to jobs by an email that BOTH their confirmed session and their own
  // profile (set by an admin) carry; if they differ or either is missing they cannot import
  let sessionEmail: string | null = null;
  let techProfile: Awaited<ReturnType<typeof loadProfile>> = null;
  if (role === "field_tech") {
    try {
      techProfile = await loadProfile(user.id);
    } catch (err) {
      logDbError("profile", err, {}, SCOPE);
      return internalErrorResponse();
    }
    sessionEmail = fieldTechEmail(user, techProfile?.email);
    if (!sessionEmail) {
      return errorResponse(403, "email_mismatch", FIELDCALL_ERROR_TEXT.email_mismatch);
    }
  }

  // Content type and size are checked before anything is parsed
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = importBodySchema.safeParse(body.value);
  if (!parsed.success) {
    return errorResponse(
      400,
      "invalid_request",
      "Something was wrong with that request. Reload the page and try again.",
    );
  }
  const { jobId, inspectorId: requestedId } = parsed.data;
  let jobNumber: string | null = null;

  try {
    // 1. Already imported? Answered before any FieldCall call
    const before = await findInspectionsByFcpJobIds([jobId]);
    if (before[0]) return existingResponse(before[0], user.id, role);

    // 2. Inspector of record (all of this before FieldCall is called)
    const defaultInspectorId = getFieldcallConfig()?.defaultInspectorId ?? null;
    const choice = chooseInspector({ role, userId: user.id, requestedId, defaultInspectorId });
    if (choice.kind === "not_allowed") {
      return errorResponse(
        400,
        "invalid_request",
        "Something was wrong with that request. Reload the page and try again.",
      );
    }
    if (choice.kind === "required") {
      return errorResponse(422, "inspector_required", "Choose the inspector of record.");
    }
    const profile =
      role === "field_tech"
        ? techProfile
        : choice.kind === "self"
          ? await loadProfile(user.id)
          : null;
    let inspector: { id: string; fullName: string };
    if (choice.kind === "chosen") {
      const resolved = await resolveInspector(choice.id);
      if (!resolved && choice.id === defaultInspectorId) {
        // Names the setting, never its value
        console.error(
          `[${SCOPE}] default inspector is not a profile with an inspector role env=FIELDCALL_DEFAULT_INSPECTOR_ID`,
        );
        return errorResponse(
          422,
          "inspector_invalid",
          "The default inspector isn't set up correctly. Ask an admin.",
        );
      }
      if (!resolved) {
        return errorResponse(
          422,
          "inspector_invalid",
          "That person can't be the inspector of record.",
        );
      }
      inspector = resolved;
    } else {
      inspector = {
        id: user.id,
        fullName: profile?.fullName ?? user.user_metadata?.full_name ?? "",
      };
    }

    // 3. The job itself. Nothing has been written yet
    let result: Awaited<ReturnType<typeof getFieldcallPayload>>;
    try {
      result = await getFieldcallPayload(jobId);
    } catch (err) {
      if (err instanceof FieldcallError) return fieldcallErrorResponse(err, "import");
      throw err;
    }
    const header = result.kind === "full" ? result.payload : result.header;
    jobNumber = header.job.number;

    // 4. A field tech may only import a job they were on
    if (role === "field_tech" && !isOnJob(sessionEmail, header.techs)) {
      return errorResponse(403, "not_on_job", "You weren't on this job in FieldCall.");
    }

    // 5. Map, then the safety guard. Any failure here inserts nothing
    const now = new Date().toISOString();
    let plan: ReturnType<typeof mapFieldcallJob>;
    try {
      plan = assertImportTokens(
        mapFieldcallJob(result, { inspectorName: inspector.fullName, importerRole: role, now }),
        now,
      );
      const { map, dropped } = sanitizeProvenance(plan.fieldProvenance);
      plan.fieldProvenance = map;
      for (const path of dropped) {
        const issue: FieldcallImportIssue = {
          kind: "token_rejected",
          key: path.slice(0, 120),
          reason: "invalid_provenance",
          at: now,
        };
        plan.issues.push(issue);
      }
      assertImportSchemas(plan);
    } catch {
      console.error(`[${SCOPE}] guard failed job=${logJob(jobNumber)}`);
      return internalErrorResponse();
    }

    // The customer email (never for a field tech). Its provenance entry says it came from FieldCall, so
    // the email dialog only claims that for this address and not for one typed later. Added here, after
    // the guard and outside `plan`, so it is not counted among the filled fields
    const customerEmail = role === "field_tech" ? null : plan.columns.customerEmail;
    const storedProvenance = customerEmail
      ? {
          ...plan.fieldProvenance,
          [CUSTOMER_EMAIL_PROVENANCE_KEY]: customerEmailEntry(customerEmail, now),
        }
      : plan.fieldProvenance;

    // 6. The one INSERT. The unique index on fcp_job_id decides a race
    let inspectionId: string;
    try {
      inspectionId = await insertFieldcallInspection({
        inspectorId: inspector.id,
        status: "draft",
        formData: plan.formData,
        fieldProvenance: storedProvenance,
        facilityAddress: plan.columns.facilityAddress,
        facilityCity: plan.columns.facilityCity,
        facilityZip: plan.columns.facilityZip,
        facilityCounty: null,
        facilityName: null,
        customerEmail,
        // Left null: the wizard's first autosave fills it
        customerName: null,
        // The prefill run sets it
        apn: null,
        fcpJobId: plan.columns.fcpJobId,
        fcpJobNumber: plan.columns.fcpJobNumber,
        // "Photos still copying" is written WITH the draft: if the function is killed during the
        // copy, the draft shows Retry photos. The copy result replaces these markers below
        fcpImportIssues: [
          ...plan.issues,
          ...plan.photoTargets.map(
            (t): FieldcallImportIssue => ({
              kind: "photo",
              key: t.key,
              reason: "still_copying",
              at: now,
            }),
          ),
        ],
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const winner = await findInspectionsByFcpJobIds([jobId]);
        if (winner[0]) return existingResponse(winner[0], user.id, role);
      }
      logDbError("insert", err, {}, SCOPE);
      return internalErrorResponse();
    }

    // 7. Address-driven prefill (permits, assessor), continued after the answer is sent. The run is
    // created BEFORE the photos are copied: a function killed during the copy still leaves a lookup
    // record (a queued run that never started is failed as stale after 5 minutes, then can be re-run)
    let prefill: FieldcallImportCreated["prefill"];
    if (!plan.prefillInput) {
      prefill = { status: "skipped", reason: "address_unparseable" };
    } else {
      try {
        const runId = await createRun({
          inspectionId,
          trigger: "fieldcall_import",
          input: plan.prefillInput,
          createdBy: user.id,
        });
        after(() => runPrefill(runId));
        prefill = { status: "started", runId };
      } catch (err) {
        logDbError("create_run", err, {}, SCOPE);
        prefill = { status: "failed" };
      }
    }

    // 8. Photos. The draft already exists, so nothing here can lose it
    const targets = plan.photoTargets;
    let photoResults: PhotoCopyResult[] = [];
    if (targets.length > 0) {
      try {
        photoResults = await copyFieldcallPhotos(
          {
            inspectionId,
            jobNumber: plan.columns.fcpJobNumber,
            inspectionDate: header.job.inspectionDate,
            techShortNames: plan.techShortNames,
            targets,
          },
          createPhotoCopyDeps({
            refetchPhoto: async (key) => {
              const fresh = await getFieldcallPayload(jobId);
              return photoTargetsOf(fresh).find((t) => t.key === key)?.photo ?? null;
            },
          }),
        );
      } catch (err) {
        console.error(
          `[${SCOPE}] photo copy failed job=${logJob(jobNumber)} reason=${err instanceof Error ? err.name : "unknown"}`,
        );
        photoResults = targets.map((t) => ({
          key: t.key,
          status: "failed",
          reason: "store_failed",
        }));
      }
      try {
        await replacePhotoIssues(inspectionId, photoResults, now, sourceRefsOf(targets));
      } catch (err) {
        logDbError("photo_issues", err, {}, SCOPE);
      }
    }
    const finalIssues = applyPhotoResults(plan.issues, photoResults, now);
    const copied = photoResults.filter((r) => r.status !== "failed").length;
    const failed = photoResults.filter((r) => r.status === "failed").length;

    const filled = countFilled(plan);
    console.info(
      `[${SCOPE}] imported job=${logJob(jobNumber)} filled=${filled} photos=${copied}/${targets.length} issues=${finalIssues.length}`,
    );
    return NextResponse.json<FieldcallImportCreated>(
      {
        inspectionId,
        existing: false,
        jobNumber: plan.columns.fcpJobNumber,
        filled,
        photos: { copied, failed },
        issues: finalIssues.length,
        prefill,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    logDbError("import", err, {}, SCOPE);
    return internalErrorResponse();
  }
}

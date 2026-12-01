import "server-only";
import type {
  FieldcallImportIssue,
  FieldcallPhotoReason,
  FieldcallPhotoRetryResponse,
} from "@/types/fieldcall-import";
import { getFieldcallPayload } from "./client";
import { FieldcallError } from "./errors";
import { replacePhotoIssues } from "./import-store";
import { PHOTO_KEYS } from "./contract";
import { photoTargetsOf, techShortNamesOf } from "./map-job";
import { sourceRefsOf } from "./photo-issues";
import {
  copyFieldcallPhotos,
  createPhotoCopyDeps,
  type PhotoCopyDeps,
  type PhotoCopyResult,
} from "./photos";

export interface RetryDeps {
  getPayload: typeof getFieldcallPayload;
  copyDeps: (refetchPhoto: PhotoCopyDeps["refetchPhoto"]) => PhotoCopyDeps;
  recordIssues: (
    inspectionId: string,
    results: readonly PhotoCopyResult[],
    now: string,
    sourceRefs?: ReadonlyMap<string, string>,
  ) => Promise<void>;
  now: () => Date;
}

const defaultDeps: RetryDeps = {
  getPayload: getFieldcallPayload,
  copyDeps: (refetchPhoto) => createPhotoCopyDeps({ refetchPhoto }),
  recordIssues: replacePhotoIssues,
  now: () => new Date(),
};

/** What FieldCall now says about a photo that could not be copied */
function whyNotCopied(
  result: Awaited<ReturnType<typeof getFieldcallPayload>>,
  key: (typeof PHOTO_KEYS)[number],
): FieldcallPhotoReason {
  if (result.kind !== "full") return "gone";
  const status = result.payload.onSite.answers[key]?.photo?.status;
  return status === "rejected" || status === "missing" ? status : "gone";
}

/**
 * Fetches the job's payload again and copies the baffle photos that have no inspection_media row
 * yet (photos already copied are skipped by copyFieldcallPhotos), then updates the stored issue
 * list. Every baffle photo that still carries a "still copying" marker gets a result: copied,
 * already there, or a failure with the real reason (FieldCall's photo status, or "gone"), so a
 * marker can never outlive a retry. Throws FieldcallError for FieldCall failures and for a job whose
 * checklist this app cannot read (not_ready is reused for that, so the route answers "not
 * importable"); with markers to settle, a header-only answer settles them as "gone" instead.
 */
export async function retryFieldcallPhotos(
  inspection: {
    id: string;
    fcpJobId: string;
    fcpJobNumber: string | null;
    importIssues?: readonly FieldcallImportIssue[];
  },
  deps: RetryDeps = defaultDeps,
): Promise<FieldcallPhotoRetryResponse> {
  const result = await deps.getPayload(inspection.fcpJobId);
  const markers = new Set<string>(
    (inspection.importIssues ?? [])
      .filter((i) => i.kind === "photo" && i.reason === "still_copying" && i.key)
      .map((i) => i.key as string),
  );
  const markedKeys = PHOTO_KEYS.filter((k) => markers.has(k));
  if (result.kind !== "full" && markedKeys.length === 0) throw new FieldcallError("not_ready");
  const targets = photoTargetsOf(result);

  const refetchPhoto: PhotoCopyDeps["refetchPhoto"] = async (key) => {
    const fresh = await deps.getPayload(inspection.fcpJobId);
    return photoTargetsOf(fresh).find((t) => t.key === key)?.photo ?? null;
  };
  let results: PhotoCopyResult[] = [];
  if (result.kind === "full") {
    const base = result.payload;
    results = await copyFieldcallPhotos(
      {
        inspectionId: inspection.id,
        jobNumber: inspection.fcpJobNumber ?? base.job.number,
        inspectionDate: base.job.inspectionDate,
        techShortNames: techShortNamesOf(base.techs),
        targets,
      },
      deps.copyDeps(refetchPhoto),
    );
  }
  // a marker for a photo with no result gets the truth from FieldCall's own answer
  for (const key of markedKeys) {
    if (results.some((r) => r.key === key)) continue;
    results.push({ key, status: "failed", reason: whyNotCopied(result, key) });
  }
  await deps.recordIssues(inspection.id, results, deps.now().toISOString(), sourceRefsOf(targets));
  return {
    copied: results.filter((r) => r.status === "copied").length,
    already: results.filter((r) => r.status === "already").length,
    failed: results.flatMap((r) =>
      r.status === "failed" && r.reason ? [{ key: r.key, reason: r.reason }] : [],
    ),
  };
}

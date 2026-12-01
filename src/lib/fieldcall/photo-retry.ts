import "server-only";
import type { FieldcallPhotoRetryResponse } from "@/types/fieldcall-import";
import { getFieldcallPayload } from "./client";
import { FieldcallError } from "./errors";
import { replacePhotoIssues } from "./import-store";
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

/**
 * Fetches the job's payload again and copies the baffle photos that have no inspection_media row
 * yet (photos already copied are skipped by copyFieldcallPhotos), then updates the stored issue
 * list. Throws FieldcallError for FieldCall failures and for a job whose checklist this app
 * cannot read (not_ready is reused for that, so the route answers "not importable").
 */
export async function retryFieldcallPhotos(
  inspection: { id: string; fcpJobId: string; fcpJobNumber: string | null },
  deps: RetryDeps = defaultDeps,
): Promise<FieldcallPhotoRetryResponse> {
  const result = await deps.getPayload(inspection.fcpJobId);
  if (result.kind !== "full") throw new FieldcallError("not_ready");
  const targets = photoTargetsOf(result);
  const base = result.payload;

  const refetchPhoto: PhotoCopyDeps["refetchPhoto"] = async (key) => {
    const fresh = await deps.getPayload(inspection.fcpJobId);
    return photoTargetsOf(fresh).find((t) => t.key === key)?.photo ?? null;
  };
  const results = await copyFieldcallPhotos(
    {
      inspectionId: inspection.id,
      jobNumber: inspection.fcpJobNumber ?? base.job.number,
      inspectionDate: base.job.inspectionDate,
      techShortNames: techShortNamesOf(base.techs),
      targets,
    },
    deps.copyDeps(refetchPhoto),
  );
  await deps.recordIssues(inspection.id, results, deps.now().toISOString(), sourceRefsOf(targets));
  return {
    copied: results.filter((r) => r.status === "copied").length,
    already: results.filter((r) => r.status === "already").length,
    failed: results.flatMap((r) =>
      r.status === "failed" && r.reason ? [{ key: r.key, reason: r.reason }] : [],
    ),
  };
}

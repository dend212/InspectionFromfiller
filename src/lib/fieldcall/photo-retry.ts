import "server-only";
import { onsiteRecordId } from "@/lib/prefill/sources";
import type {
  FieldcallImportIssue,
  FieldcallPhotoReason,
  FieldcallPhotoRetryResponse,
} from "@/types/fieldcall-import";
import { getFieldcallPayload } from "./client";
import { PHOTO_KEYS } from "./contract";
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

/** What FieldCall now says about a photo that could not be copied */
function whyNotCopied(
  result: Awaited<ReturnType<typeof getFieldcallPayload>>,
  key: (typeof PHOTO_KEYS)[number],
): FieldcallPhotoReason {
  if (result.kind !== "full") return "gone";
  const status = result.payload.onSite.answers[key]?.photo?.status;
  return status === "rejected" || status === "missing" ? status : "gone";
}

/** photo key -> source_ref for the given keys whose checklist answer is still in the payload */
function answerSourceRefs(
  result: Awaited<ReturnType<typeof getFieldcallPayload>>,
  keys: readonly (typeof PHOTO_KEYS)[number][],
): Map<string, string> {
  const refs = new Map<string, string>();
  if (result.kind !== "full") return refs;
  for (const key of keys) {
    const itemId = result.payload.onSite.answers[key]?.itemId;
    if (itemId) refs.set(key, onsiteRecordId(itemId));
  }
  return refs;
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
  // built only for a full payload: a header-only answer has nothing to copy or look up
  const copyDeps = result.kind === "full" ? deps.copyDeps(refetchPhoto) : null;
  let results: PhotoCopyResult[] = [];
  if (result.kind === "full" && copyDeps) {
    const base = result.payload;
    results = await copyFieldcallPhotos(
      {
        inspectionId: inspection.id,
        jobNumber: inspection.fcpJobNumber ?? base.job.number,
        inspectionDate: base.job.inspectionDate,
        techShortNames: techShortNamesOf(base.techs),
        targets,
      },
      copyDeps,
    );
  }
  // A marker for a photo that was not a copy target (FieldCall no longer offers it). Its copy may
  // already be stored from an earlier import or retry: that is done, not gone. The row is found by
  // the photo's source_ref, built from the checklist item id that FieldCall still sends.
  const sourceRefs = sourceRefsOf(targets);
  const leftOver = markedKeys.filter((k) => !results.some((r) => r.key === k));
  const itemRefs = answerSourceRefs(result, leftOver);
  for (const [key, ref] of itemRefs) sourceRefs.set(key, ref);
  const stored =
    copyDeps && itemRefs.size > 0 ? await copyDeps.existingRefs(inspection.id) : new Set<string>();
  // a marker for a photo with no result gets the truth from FieldCall's own answer
  for (const key of leftOver) {
    const ref = itemRefs.get(key);
    if (ref && stored.has(ref)) {
      results.push({ key, status: "already" });
      continue;
    }
    results.push({ key, status: "failed", reason: whyNotCopied(result, key) });
  }
  await deps.recordIssues(inspection.id, results, deps.now().toISOString(), sourceRefs);
  return {
    copied: results.filter((r) => r.status === "copied").length,
    already: results.filter((r) => r.status === "already").length,
    failed: results.flatMap((r) =>
      r.status === "failed" && r.reason ? [{ key: r.key, reason: r.reason }] : [],
    ),
  };
}

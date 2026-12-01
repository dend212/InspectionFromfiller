import { onsiteRecordId } from "@/lib/prefill/sources";
import type { FieldcallImportIssue } from "@/types/fieldcall-import";
import type { PhotoCopyResult } from "./photos";

export const MAX_IMPORT_ISSUES = 100;

/**
 * Photo issues a copy attempt can settle: its own failure reasons, plus the two FieldCall statuses
 * ("rejected", "missing") that a fresh photo target supersedes. Everything else is a fact about the
 * job that a copy does not change ("same photo for both baffles", "photo not taken") and is kept.
 */
const REPLACED_BY_A_COPY_RESULT: ReadonlySet<string> = new Set([
  "rejected",
  "missing",
  "bad_url",
  "expired",
  "fetch_failed",
  "too_large",
  "heic_unsupported",
  "unsupported_format",
  "undecodable",
  "store_failed",
  "still_copying",
  "gone",
]);

/**
 * Pure. Applies photo copy results to an issue list: copy-outcome issues for the photos in
 * `results` are dropped (a copied photo needs none, a failed one gets its newest reason; notes like
 * "same photo for both baffles" and "not taken" stay), failures are appended
 * once per (key, reason), and the list is capped. Shared by the import route and the DB update.
 */
export function applyPhotoResults(
  issues: readonly FieldcallImportIssue[],
  results: readonly PhotoCopyResult[],
  now: string,
): FieldcallImportIssue[] {
  const touched = new Set<string>(results.map((r) => r.key));
  const next = issues.filter(
    (i) =>
      !(
        i.kind === "photo" &&
        i.key !== undefined &&
        touched.has(i.key) &&
        REPLACED_BY_A_COPY_RESULT.has(i.reason ?? "")
      ),
  );
  for (const r of results) {
    if (r.status !== "failed" || !r.reason) continue;
    const reason = r.reason;
    if (next.some((i) => i.kind === "photo" && i.key === r.key && i.reason === reason)) continue;
    next.push({ kind: "photo", key: r.key, reason, at: now });
  }
  return next.slice(0, MAX_IMPORT_ISSUES);
}

/** photo key -> the inspection_media.source_ref its copy is stored under */
export function sourceRefsOf(
  targets: ReadonlyArray<{ key: string; itemId: string }>,
): Map<string, string> {
  return new Map(targets.map((t) => [t.key, onsiteRecordId(t.itemId)]));
}

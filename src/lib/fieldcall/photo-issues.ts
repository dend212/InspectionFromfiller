import type { FieldcallImportIssue } from "@/types/fieldcall-import";
import type { PhotoCopyResult } from "./photos";

export const MAX_IMPORT_ISSUES = 100;

/**
 * Pure. Applies photo copy results to an issue list: issues for the photos in `results` are
 * dropped (a copied photo needs none, a failed one gets its newest reason), failures are appended
 * once per (key, reason), and the list is capped. Shared by the import route and the DB update.
 */
export function applyPhotoResults(
  issues: readonly FieldcallImportIssue[],
  results: readonly PhotoCopyResult[],
  now: string,
): FieldcallImportIssue[] {
  const touched = new Set<string>(results.map((r) => r.key));
  const next = issues.filter(
    (i) => !(i.kind === "photo" && i.key !== undefined && touched.has(i.key)),
  );
  for (const r of results) {
    if (r.status !== "failed" || !r.reason) continue;
    const reason = r.reason;
    if (next.some((i) => i.kind === "photo" && i.key === r.key && i.reason === reason)) continue;
    next.push({ kind: "photo", key: r.key, reason, at: now });
  }
  return next.slice(0, MAX_IMPORT_ISSUES);
}

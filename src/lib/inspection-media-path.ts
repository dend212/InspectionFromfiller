const MAX_PATH_LENGTH = 300;

/**
 * True when `path` is an object inside this inspection's folder: `${inspectionId}/…`, ≤300 chars,
 * no ".." or "." segment, no empty segment, no backslash, no "%", no control characters.
 */
export function isInspectionStoragePath(inspectionId: string, path: unknown): path is string {
  if (typeof path !== "string" || path.length > MAX_PATH_LENGTH) return false;
  if (path.includes("\\") || path.includes("%")) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  const segments = path.split("/");
  if (segments.length < 2 || segments[0] !== inspectionId) return false;
  return segments.every((s) => s !== "" && s !== "." && s !== "..");
}

/** A section label safe to use as a path segment: /^[A-Za-z0-9 _-]{1,40}$/ after trim, else `fallback`. */
export function safeSectionLabel(label: unknown, fallback: "photo" | "video"): string {
  if (typeof label !== "string") return fallback;
  const trimmed = label.trim();
  return /^[A-Za-z0-9 _-]{1,40}$/.test(trimmed) ? trimmed : fallback;
}

/**
 * The extension of an upload's file name, for a path the server builds: lower-case letters and
 * digits, 1 to 10 of them, taken only after a dot; anything else (a slash, a dot-dot, spaces,
 * non-ASCII, nothing after the dot, no dot at all) gives `fallback`.
 */
export function safeFileExtension(fileName: unknown, fallback: string): string {
  if (typeof fileName !== "string") return fallback;
  const parts = fileName.split(".");
  if (parts.length < 2) return fallback;
  const ext = (parts.pop() ?? "").toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : fallback;
}

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GENERATED_FILE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9]{1,16}$/i;

/**
 * True when `path` is exactly what `POST /api/jobs/[id]/media/upload-url` hands out for this job:
 *   general:        jobs/<jobId>/general/<uuid>.<ext>
 *   checklist_item: jobs/<jobId>/items/<checklistItemId>/<uuid>.<ext>
 * Nothing else is accepted (no other job, no reports/, no dot segments, no escapes).
 */
export function isJobMediaPath(
  jobId: string,
  path: unknown,
  bucket: "general" | "checklist_item",
  checklistItemId?: string | null,
): path is string {
  if (typeof path !== "string" || path.length > MAX_PATH_LENGTH) return false;
  if (path.includes("\\") || path.includes("%")) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  const segments = path.split("/");
  if (segments[0] !== "jobs" || segments[1] !== jobId) return false;
  const file = segments[segments.length - 1];
  if (!GENERATED_FILE.test(file)) return false;
  if (bucket === "general") {
    return segments.length === 4 && segments[2] === "general";
  }
  return (
    segments.length === 5 &&
    segments[2] === "items" &&
    !!checklistItemId &&
    segments[3] === checklistItemId &&
    UUID_SEGMENT.test(segments[3])
  );
}

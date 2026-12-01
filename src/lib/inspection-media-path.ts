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

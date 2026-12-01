import type { FieldProvenance, ProvenanceEntry } from "@/lib/prefill/types";

/**
 * Server-side check for the browser's whole-map provenance PATCH (spec: a signed-in editor must not be
 * able to forge an "On site" entry or point its link anywhere). FieldCall entries are created only by the
 * import, so against the map stored in the database:
 *  - a FieldCall entry (or a FieldCall `prior` parked behind another entry) may exist in the new map only
 *    where the stored map holds a FieldCall entry for the same path (itself or as its prior) with the same
 *    recordId and the same kind: it may be kept, removed, verified, edited, dismissed or restored, never created;
 *  - its `sourceUrl` must be absent or on the configured FieldCall origin.
 * Entries from other sources are not looked at. Pure; never logs.
 */
export type ProvenanceCheck = { ok: true } | { ok: false; path: string };

function itemsOf(entry: ProvenanceEntry | undefined): ProvenanceEntry[] {
  if (!entry) return [];
  return entry.prior ? [entry, entry.prior] : [entry];
}

function onOrigin(url: string | undefined, origin: string | null): boolean {
  if (url === undefined) return true;
  if (!origin) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password && u.origin === origin;
  } catch {
    return false;
  }
}

export function checkFieldcallProvenance(
  stored: FieldProvenance | null | undefined,
  incoming: FieldProvenance,
  fieldcallOrigin: string | null,
): ProvenanceCheck {
  const storedMap = stored ?? {};
  for (const [path, entry] of Object.entries(incoming)) {
    const storedFieldcall = itemsOf(storedMap[path]).filter((e) => e.source === "fieldcall");
    for (const item of itemsOf(entry)) {
      if (item.source !== "fieldcall") continue;
      const counterpart = storedFieldcall.find(
        (s) => s.recordId === item.recordId && s.kind === item.kind,
      );
      if (!counterpart) return { ok: false, path };
      if (!onOrigin(item.sourceUrl, fieldcallOrigin)) return { ok: false, path };
    }
  }
  return { ok: true };
}

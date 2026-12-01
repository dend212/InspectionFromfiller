import { fieldProvenanceSchema } from "./provenance-schema";
import type { FieldProvenance } from "./types";

/** Validates entry by entry; an entry that fails is dropped (the caller logs its path) */
export function sanitizeProvenance(map: FieldProvenance): {
  map: FieldProvenance;
  dropped: string[];
} {
  const out: FieldProvenance = {};
  const dropped: string[] = [];
  for (const [path, entry] of Object.entries(map)) {
    if (fieldProvenanceSchema.safeParse({ [path]: entry }).success) out[path] = entry;
    else dropped.push(path);
  }
  return { map: out, dropped };
}

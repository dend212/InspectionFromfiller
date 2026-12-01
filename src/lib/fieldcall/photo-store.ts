import { and, eq, like } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "@/lib/db/schema";
import { inspectionMedia } from "@/lib/db/schema";
import { ONSITE_RECORD_PREFIX } from "@/lib/prefill/sources";

/** The two DB calls the photo copy needs (the rest of the import store arrives with the routes). */
type Db = PostgresJsDatabase<typeof schema>;

export interface FieldcallPhotoRow {
  inspectionId: string;
  type: "photo";
  storagePath: string;
  label: string;
  description: string;
  sortOrder: number;
  sourceRef: string;
}

/**
 * One row per (inspection, FieldCall checklist item). ON CONFLICT DO NOTHING on the unique index
 * makes a double click or a retry harmless: the second writer gets "exists" and changes nothing.
 */
export async function insertFieldcallPhotoRow(
  db: Db,
  row: FieldcallPhotoRow,
): Promise<"inserted" | "exists"> {
  const inserted = await db
    .insert(inspectionMedia)
    .values(row)
    .onConflictDoNothing({ target: [inspectionMedia.inspectionId, inspectionMedia.sourceRef] })
    .returning({ id: inspectionMedia.id });
  return inserted.length > 0 ? "inserted" : "exists";
}

/** source_ref values of FieldCall photos already on this inspection */
export async function listSourceRefs(db: Db, inspectionId: string): Promise<Set<string>> {
  const rows = await db
    .select({ ref: inspectionMedia.sourceRef })
    .from(inspectionMedia)
    .where(
      and(
        eq(inspectionMedia.inspectionId, inspectionId),
        like(inspectionMedia.sourceRef, `${ONSITE_RECORD_PREFIX}%`),
      ),
    );
  return new Set(rows.flatMap((r) => (r.ref ? [r.ref] : [])));
}

/** True when a row with this (inspection, source_ref) exists */
export async function sourceRefRowExists(
  db: Db,
  inspectionId: string,
  sourceRef: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: inspectionMedia.id })
    .from(inspectionMedia)
    .where(
      and(eq(inspectionMedia.inspectionId, inspectionId), eq(inspectionMedia.sourceRef, sourceRef)),
    )
    .limit(1);
  return rows.length > 0;
}

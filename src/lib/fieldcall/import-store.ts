import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { inspections, profiles, userRoles } from "@/lib/db/schema";
import type { FieldcallImportIssue } from "@/types/fieldcall-import";
import { isUuid } from "./ids";
import { applyPhotoResults } from "./photo-issues";
import {
  type FieldcallPhotoRow,
  insertFieldcallPhotoRow as insertPhotoRow,
  listSourceRefs as listRefs,
  sourceRefRowExists,
} from "./photo-store";
import type { PhotoCopyResult } from "./photos";

/**
 * DB access for the FieldCall routes. Callers wrap every call in try/catch and log failures with
 * logDbError(scope, err, {}, "fieldcall-import") only: a Drizzle error message carries the query
 * parameters (names, addresses, emails).
 */

export interface FcpLinkedRow {
  id: string;
  inspectorId: string;
  status: string;
  fcpJobId: string;
  fcpJobNumber: string | null;
  /** The stored issue list, so a repeat import can settle "still copying" photo markers */
  importIssues: FieldcallImportIssue[];
}

export async function findInspectionsByFcpJobIds(ids: readonly string[]): Promise<FcpLinkedRow[]> {
  const unique = [...new Set(ids.filter(isUuid))];
  if (unique.length === 0) return [];
  const rows = await db
    .select({
      id: inspections.id,
      inspectorId: inspections.inspectorId,
      status: inspections.status,
      fcpJobId: inspections.fcpJobId,
      fcpJobNumber: inspections.fcpJobNumber,
      importIssues: inspections.fcpImportIssues,
    })
    .from(inspections)
    .where(inArray(inspections.fcpJobId, unique));
  return rows.flatMap((r) => (r.fcpJobId ? [{ ...r, fcpJobId: r.fcpJobId }] : []));
}

export type FieldcallInspectionValues = Pick<
  typeof inspections.$inferInsert,
  | "inspectorId"
  | "status"
  | "formData"
  | "fieldProvenance"
  | "facilityAddress"
  | "facilityCity"
  | "facilityZip"
  | "facilityCounty"
  | "facilityName"
  | "customerEmail"
  | "customerName"
  | "apn"
  | "fcpJobId"
  | "fcpJobNumber"
  | "fcpImportIssues"
>;

export async function insertFieldcallInspection(
  values: FieldcallInspectionValues,
): Promise<string> {
  const [row] = await db.insert(inspections).values(values).returning({ id: inspections.id });
  return row.id;
}

/**
 * Name and email. The email is set by an admin when the user is created and the browser cannot change
 * it (migration 0017); it is used only together with the session's confirmed email, never alone.
 */
export async function loadProfile(
  userId: string,
): Promise<{ fullName: string; email: string | null } | null> {
  const [profile] = await db
    .select({ fullName: profiles.fullName, email: profiles.email })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);
  return profile ?? null;
}

type Candidate = { id: string; fullName: string };

/** Profiles that hold admin or field_tech in user_roles: the only people who may be an inspector of record */
export async function loadInspectorCandidates(): Promise<Candidate[]> {
  const withRole: Candidate[] = await db
    .selectDistinct({ id: profiles.id, fullName: profiles.fullName })
    .from(profiles)
    .innerJoin(userRoles, eq(userRoles.userId, profiles.id))
    .where(inArray(userRoles.role, ["admin", "field_tech"]));
  return withRole.sort((a, b) => a.fullName.localeCompare(b.fullName));
}

/**
 * The profile when it exists and holds admin or field_tech in user_roles. The configured default
 * inspector gets no exception: FIELDCALL_DEFAULT_INSPECTOR_ID is only a pre-selection, and an id
 * from the browser is only a request, so this is re-checked on every import.
 */
export async function resolveInspector(id: string): Promise<Candidate | null> {
  const [row] = await db
    .select({ id: profiles.id, fullName: profiles.fullName })
    .from(profiles)
    .innerJoin(userRoles, eq(userRoles.userId, profiles.id))
    .where(and(eq(profiles.id, id), inArray(userRoles.role, ["admin", "field_tech"])))
    .limit(1);
  return row ?? null;
}

export type { FieldcallPhotoRow };

export function insertFieldcallPhotoRow(
  values: FieldcallPhotoRow,
  database: Parameters<typeof insertPhotoRow>[0] = db,
): Promise<"inserted" | "exists"> {
  return insertPhotoRow(database, values);
}

export function listSourceRefs(
  inspectionId: string,
  database: Parameters<typeof listRefs>[0] = db,
): Promise<Set<string>> {
  return listRefs(database, inspectionId);
}

export interface LinkedInspection {
  id: string;
  inspectorId: string;
  status: string;
  fcpJobId: string | null;
  fcpJobNumber: string | null;
  fcpImportIssues: FieldcallImportIssue[];
}

export async function loadLinkedInspection(id: string): Promise<LinkedInspection | null> {
  const [row] = await db
    .select({
      id: inspections.id,
      inspectorId: inspections.inspectorId,
      status: inspections.status,
      fcpJobId: inspections.fcpJobId,
      fcpJobNumber: inspections.fcpJobNumber,
      fcpImportIssues: inspections.fcpImportIssues,
    })
    .from(inspections)
    .where(eq(inspections.id, id))
    .limit(1);
  return row ?? null;
}

/**
 * After a photo copy or retry: issues for photos now copied (or already there) are removed,
 * a failed photo replaces its older issue, and the list is capped. Runs in one transaction with
 * the inspection row locked, so a double click cannot interleave two read-modify-writes.
 */
export async function replacePhotoIssues(
  inspectionId: string,
  results: readonly PhotoCopyResult[],
  now: string,
  /** photo key -> its inspection_media.source_ref, so a late failure can be checked against the row */
  sourceRefs?: ReadonlyMap<string, string>,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM inspections WHERE id = ${inspectionId} FOR UPDATE`);
    const [row] = await tx
      .select({ issues: inspections.fcpImportIssues })
      .from(inspections)
      .where(eq(inspections.id, inspectionId))
      .limit(1);
    if (!row) return;
    // Two copies of one draft can overlap (a retry during the import, a double click). If the other
    // one already saved this photo, a failure here is not true any more: count it as "already there"
    const settled: PhotoCopyResult[] = [];
    for (const r of results) {
      const ref = r.status === "failed" ? sourceRefs?.get(r.key) : undefined;
      if (ref && (await sourceRefRowExists(tx, inspectionId, ref))) {
        settled.push({ key: r.key, status: "already" });
      } else {
        settled.push(r);
      }
    }
    const next = applyPhotoResults(row.issues ?? [], settled, now);
    await tx
      .update(inspections)
      .set({ fcpImportIssues: next })
      .where(eq(inspections.id, inspectionId));
  });
}

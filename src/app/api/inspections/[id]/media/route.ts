import { and, asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { inspectionMedia, inspections } from "@/lib/db/schema";
import { isInspectionStoragePath } from "@/lib/inspection-media-path";
import { checkInspectionAccess } from "@/lib/supabase/auth-helpers";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * Verify user has access to the inspection.
 */
async function verifyAccess(
  inspectionId: string,
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
) {
  const [inspection] = await db
    .select({ inspectorId: inspections.inspectorId })
    .from(inspections)
    .where(eq(inspections.id, inspectionId))
    .limit(1);

  if (!inspection) {
    return { error: NextResponse.json({ error: "Inspection not found" }, { status: 404 }) };
  }

  const { allowed } = await checkInspectionAccess(supabase, userId, inspection.inspectorId);
  if (!allowed) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }

  return { inspectorId: inspection.inspectorId };
}

/** Generate a signed download URL (1 hour expiry). */
async function getSignedUrl(
  admin: ReturnType<typeof createAdminClient>,
  storagePath: string,
): Promise<string | null> {
  try {
    const { data, error } = await admin.storage
      .from("inspection-media")
      .createSignedUrl(storagePath, 3600);
    if (error) {
      console.error("Signed URL error:", error.message, "path:", storagePath);
      return null;
    }
    return data?.signedUrl ?? null;
  } catch (err) {
    console.error("Signed URL exception:", err, "path:", storagePath);
    return null;
  }
}

/**
 * POST /api/inspections/[id]/media
 * Save media metadata after the client has uploaded directly to Supabase Storage
 * via a presigned URL from the /upload-url endpoint.
 *
 * Body: { storagePath: string, type: "photo" | "video", label?: string }
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const access = await verifyAccess(id, supabase, user.id);
  if ("error" in access) return access.error;

  const body = await request.json();
  const { storagePath, type, label } = body as {
    storagePath: string;
    type: "photo" | "video";
    label?: string;
  };

  if (!storagePath || !type) {
    return NextResponse.json({ error: "storagePath and type are required" }, { status: 400 });
  }

  if (type !== "photo" && type !== "video") {
    return NextResponse.json({ error: "type must be photo or video" }, { status: 400 });
  }

  // Only objects inside this inspection's own folder (never reports/ or another inspection's)
  if (!isInspectionStoragePath(id, storagePath)) {
    return NextResponse.json({ error: "Invalid storage path" }, { status: 400 });
  }

  const [record] = await db
    .insert(inspectionMedia)
    .values({
      inspectionId: id,
      type,
      storagePath,
      label: label ?? null,
    })
    .returning();

  const admin = createAdminClient();
  const signedUrl = type === "photo" ? await getSignedUrl(admin, storagePath) : null;

  return NextResponse.json({ ...record, signedUrl }, { status: 201 });
}

/**
 * GET /api/inspections/[id]/media
 * List all media for an inspection, ordered by sortOrder then createdAt.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const access = await verifyAccess(id, supabase, user.id);
  if ("error" in access) return access.error;

  try {
    const records = await db
      .select()
      .from(inspectionMedia)
      .where(eq(inspectionMedia.inspectionId, id))
      .orderBy(asc(inspectionMedia.sortOrder), asc(inspectionMedia.createdAt));

    // Attach signed URLs for photos so the client can display them immediately
    const admin = createAdminClient();
    const withUrls = await Promise.all(
      records.map(async (r) => ({
        ...r,
        signedUrl: r.type === "photo" ? await getSignedUrl(admin, r.storagePath) : null,
      })),
    );

    return NextResponse.json(withUrls);
  } catch (err) {
    console.error("[media GET] Failed to retrieve media:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      { error: `Failed to retrieve media: ${message}` },
      { status: 500 },
    );
  }
}

/**
 * PATCH /api/inspections/[id]/media
 * Update a media record's label or description.
 *
 * Body: { mediaId: string, label?: string, description?: string }
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const access = await verifyAccess(id, supabase, user.id);
  if ("error" in access) return access.error;

  const body = await request.json();
  const { mediaId, label, description } = body as {
    mediaId: string;
    label?: string;
    description?: string;
  };

  if (!mediaId) {
    return NextResponse.json({ error: "mediaId is required" }, { status: 400 });
  }

  const updates: Record<string, string> = {};
  if (typeof label === "string") updates.label = label;
  if (typeof description === "string") updates.description = description;

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: "label or description is required" }, { status: 400 });
  }

  const [updated] = await db
    .update(inspectionMedia)
    .set(updates)
    .where(and(eq(inspectionMedia.id, mediaId), eq(inspectionMedia.inspectionId, id)))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "Media not found" }, { status: 404 });
  }

  return NextResponse.json(updated);
}

/**
 * DELETE /api/inspections/[id]/media
 * Remove a media record and its storage file.
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const access = await verifyAccess(id, supabase, user.id);
  if ("error" in access) return access.error;

  const body = await request.json();
  const { mediaId } = body as { mediaId: string };

  if (!mediaId) {
    return NextResponse.json({ error: "mediaId is required" }, { status: 400 });
  }

  // Find the media record to get storagePath
  const [record] = await db
    .select()
    .from(inspectionMedia)
    .where(and(eq(inspectionMedia.id, mediaId), eq(inspectionMedia.inspectionId, id)))
    .limit(1);

  if (!record) {
    return NextResponse.json({ error: "Media not found" }, { status: 404 });
  }

  // Remove from Supabase Storage using admin client
  const admin = createAdminClient();
  await admin.storage.from("inspection-media").remove([record.storagePath]);

  // Remove from database
  await db.delete(inspectionMedia).where(eq(inspectionMedia.id, mediaId));

  return NextResponse.json({ deleted: true });
}

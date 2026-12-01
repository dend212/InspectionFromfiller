import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import type { MediaRecord } from "@/components/inspection/media-gallery";
import { db } from "@/lib/db";
import { inspectionMedia, inspections, profiles } from "@/lib/db/schema";
import { generateReport } from "@/lib/pdf/generate-report";
import { uploadReport } from "@/lib/storage/pdf-storage";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { InspectionFormData } from "@/types/inspection";

/**
 * POST /api/inspections/[id]/finalize
 * Transition: in_review -> completed
 * Generates PDF server-side, uploads to Supabase Storage, then transitions status.
 * Allowed: admin only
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

  // Admin-only check
  let userRole: string | null = null;
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session) {
      const payload = JSON.parse(
        Buffer.from(session.access_token.split(".")[1], "base64").toString(),
      );
      userRole = payload.user_role ?? null;
    }
  } catch {
    // Role decode failed
  }

  if (userRole !== "admin") {
    return NextResponse.json({ error: "Forbidden: admin only" }, { status: 403 });
  }

  // Load the full inspection record
  const [inspection] = await db.select().from(inspections).where(eq(inspections.id, id)).limit(1);

  if (!inspection) {
    return NextResponse.json({ error: "Inspection not found" }, { status: 404 });
  }

  if (inspection.status !== "in_review") {
    return NextResponse.json(
      { error: "Cannot finalize: inspection is not in review" },
      { status: 409 },
    );
  }

  const formData = inspection.formData as InspectionFormData | null;
  if (!formData) {
    return NextResponse.json({ error: "Cannot finalize: no form data" }, { status: 400 });
  }

  // Parse request body for optional selectedMediaIds
  const body = await request.json().catch(() => ({}));
  const { selectedMediaIds } = body as { selectedMediaIds?: string[] };

  // Load media records for this inspection
  let mediaRecords: MediaRecord[] = [];
  try {
    const mediaRows = await db
      .select()
      .from(inspectionMedia)
      .where(eq(inspectionMedia.inspectionId, id));

    // Filter to selected photos if IDs provided, otherwise include all
    const selectedSet = selectedMediaIds ? new Set(selectedMediaIds) : null;
    const filteredRows = selectedSet ? mediaRows.filter((m) => selectedSet.has(m.id)) : mediaRows;

    // Generate signed URLs for photos so buildPhotoPages can fetch them
    const storageAdmin = createAdminClient();
    mediaRecords = await Promise.all(
      filteredRows.map(async (m) => {
        let signedUrl: string | null = null;
        if (m.type === "photo") {
          try {
            const { data, error } = await storageAdmin.storage
              .from("inspection-media")
              .createSignedUrl(m.storagePath, 3600);
            if (!error) {
              signedUrl = data?.signedUrl ?? null;
            } else {
              console.error("[finalize] Signed URL error:", error.message, "path:", m.storagePath);
            }
          } catch (urlErr) {
            console.error("[finalize] Signed URL exception:", urlErr, "path:", m.storagePath);
          }
        }
        return {
          id: m.id,
          type: m.type as "photo" | "video",
          storagePath: m.storagePath,
          label: m.label,
          description: m.description,
          sortOrder: m.sortOrder,
          createdAt: m.createdAt.toISOString(),
          signedUrl,
        };
      }),
    );
  } catch (err) {
    console.error("[finalize] Failed to load media:", err);
    // Continue without media — PDF will be generated without photos
  }

  // Extract signature: form data first, then inspector's profile signature as fallback
  let signatureDataUrl: string | null = formData.disposalWorks?.signatureDataUrl ?? null;

  if (!signatureDataUrl) {
    try {
      const [inspectorProfile] = await db
        .select({ signatureDataUrl: profiles.signatureDataUrl })
        .from(profiles)
        .where(eq(profiles.id, inspection.inspectorId))
        .limit(1);
      signatureDataUrl = inspectorProfile?.signatureDataUrl ?? null;
    } catch (err) {
      console.error("[finalize] Failed to load inspector signature:", err);
    }
  }

  // Generate PDF server-side
  let pdfData: Uint8Array;
  try {
    pdfData = await generateReport(
      formData,
      signatureDataUrl,
      mediaRecords.length > 0 ? mediaRecords : undefined,
    );
  } catch (err) {
    console.error("PDF generation failed:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: `PDF generation failed: ${message}` }, { status: 500 });
  }

  // Upload PDF to Supabase Storage
  let storagePath: string;
  try {
    storagePath = await uploadReport(id, pdfData, "report.pdf");
  } catch (err) {
    console.error("PDF upload failed:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: `PDF upload failed: ${message}` }, { status: 500 });
  }

  // Atomic status transition: only update if current status is "in_review"
  const now = new Date();
  const result = await db
    .update(inspections)
    .set({
      status: "completed",
      completedAt: now,
      fcpReportSyncStatus: null,
      fcpReportSyncError: null,
      fcpReportSyncUpdatedAt: null,
      finalizedPdfPath: storagePath,
      reviewedBy: user.id,
      updatedAt: now,
    })
    .where(and(eq(inspections.id, id), eq(inspections.status, "in_review")))
    .returning({ id: inspections.id });

  if (result.length === 0) {
    return NextResponse.json(
      { error: "Cannot finalize: inspection is not in review" },
      { status: 409 },
    );
  }

  return NextResponse.json({ status: "completed", pdfPath: storagePath });
}

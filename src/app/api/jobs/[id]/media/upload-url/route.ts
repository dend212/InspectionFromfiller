import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { jobChecklistItems, jobs } from "@/lib/db/schema";
import { safeFileExtension } from "@/lib/inspection-media-path";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkJobAccess } from "@/lib/supabase/auth-helpers";
import { createClient } from "@/lib/supabase/server";

/**
 * POST /api/jobs/[id]/media/upload-url
 *
 * Authorizes a direct client-to-storage upload for a job photo or video.
 * Mirrors the inspections upload-url route:
 *   - Photos (`mediaType=photo`, default) use Supabase signed upload URLs —
 *     returns `{ signedUrl, token, storagePath, ... }` and the client calls
 *     `uploadToSignedUrl`. Signed uploads bypass storage RLS.
 *   - Videos (`mediaType=video`) use the TUS resumable protocol for large
 *     files, progress tracking, and network-drop recovery. Returns just
 *     `{ storagePath, ... }`; the client uploads with its own user JWT
 *     against the Supabase `/storage/v1/upload/resumable` endpoint. Storage
 *     RLS (migration 0010) allows any authenticated user to insert into the
 *     `inspection-media` bucket; the path is a server-generated UUID so it
 *     cannot be guessed.
 *
 * Body: {
 *   fileName: string,
 *   bucket: "checklist_item" | "general",
 *   mediaType?: "photo" | "video"  // default "photo"
 *   checklistItemId?: string       // required when bucket === "checklist_item"
 * }
 * Returns photo: { storagePath, signedUrl, token, bucket, checklistItemId, mediaType: "photo" }
 * Returns video: { storagePath, bucket, checklistItemId, mediaType: "video" }
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [job] = await db
    .select({ assignees: jobs.assignees })
    .from(jobs)
    .where(eq(jobs.id, id))
    .limit(1);
  if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

  const { allowed } = await checkJobAccess(supabase, user.id, job.assignees);
  if (!allowed) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: {
    fileName?: string;
    bucket?: string;
    mediaType?: string;
    checklistItemId?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { fileName, bucket, checklistItemId } = body;
  const mediaType = body.mediaType ?? "photo";
  if (!fileName || typeof fileName !== "string") {
    return NextResponse.json({ error: "fileName is required" }, { status: 400 });
  }
  if (bucket !== "checklist_item" && bucket !== "general") {
    return NextResponse.json(
      { error: "bucket must be 'checklist_item' or 'general'" },
      { status: 400 },
    );
  }
  if (mediaType !== "photo" && mediaType !== "video") {
    return NextResponse.json({ error: "mediaType must be 'photo' or 'video'" }, { status: 400 });
  }
  if (bucket === "checklist_item") {
    if (!checklistItemId) {
      return NextResponse.json(
        { error: "checklistItemId required when bucket is 'checklist_item'" },
        { status: 400 },
      );
    }
    const [item] = await db
      .select({ id: jobChecklistItems.id })
      .from(jobChecklistItems)
      .where(and(eq(jobChecklistItems.id, checklistItemId), eq(jobChecklistItems.jobId, id)))
      .limit(1);
    if (!item) {
      return NextResponse.json({ error: "Checklist item not found on this job" }, { status: 400 });
    }
  }

  const defaultExt = mediaType === "video" ? "mp4" : "jpg";
  // Only a plain extension from the name is used; anything else (a slash, "..") falls back
  const ext = safeFileExtension(fileName, defaultExt);
  const storagePath =
    bucket === "checklist_item"
      ? `jobs/${id}/items/${checklistItemId}/${crypto.randomUUID()}.${ext}`
      : `jobs/${id}/general/${crypto.randomUUID()}.${ext}`;

  // Videos use TUS resumable upload direct from the browser; no signed URL.
  // Authorization is enforced by this route + storage.objects RLS (migration 0010).
  if (mediaType === "video") {
    return NextResponse.json({
      storagePath,
      bucket,
      checklistItemId: bucket === "checklist_item" ? checklistItemId : null,
      mediaType: "video",
    });
  }

  const admin = createAdminClient();
  const { data, error } = await admin.storage
    .from("inspection-media")
    .createSignedUploadUrl(storagePath);

  if (error) {
    console.error("Failed to create signed upload URL:", error);
    return NextResponse.json(
      { error: `Failed to create upload URL: ${error.message}` },
      { status: 500 },
    );
  }

  return NextResponse.json({
    storagePath,
    signedUrl: data.signedUrl,
    token: data.token,
    bucket,
    checklistItemId: bucket === "checklist_item" ? checklistItemId : null,
    mediaType: "photo",
  });
}

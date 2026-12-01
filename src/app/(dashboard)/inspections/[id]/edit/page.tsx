import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { InspectionWizard } from "@/components/inspection/inspection-wizard";
import { db } from "@/lib/db";
import { inspections } from "@/lib/db/schema";
import { fieldcallJobUrl } from "@/lib/fieldcall/job-url";
import { loadLatestRunDTOForDraft } from "@/lib/prefill/run-dto";
import type { FieldProvenance } from "@/lib/prefill/types";
import { createClient } from "@/lib/supabase/server";
import type { InspectionFormData } from "@/types/inspection";
import type { AppRole } from "@/types/roles";

export const metadata = {
  title: "Edit Inspection",
};

async function getUserRole(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<AppRole | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(session.access_token.split(".")[1], "base64").toString(),
    );
    return payload.user_role ?? null;
  } catch {
    return null;
  }
}

export default async function EditInspectionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  // Load inspection from database
  const [inspection] = await db.select().from(inspections).where(eq(inspections.id, id)).limit(1);

  if (!inspection) {
    redirect("/inspections");
  }

  // Verify ownership: field_tech can only edit their own inspections
  if (inspection.inspectorId !== user.id) {
    const role = await getUserRole(supabase);
    const isPrivileged = role === "admin" || role === "office_staff";
    if (!isPrivileged) {
      redirect("/inspections");
    }
  }

  const prefillRun = await loadLatestRunDTOForDraft(inspection.id, inspection.status);
  const fieldProvenance = (inspection.fieldProvenance ?? {}) as FieldProvenance;
  // The reviewer must know the tech's own words are in the report (spec 4.7): either the entry
  // itself or the value it replaced when a later prefill run parked it behind a chip
  const fromFieldcall = (path: string): boolean =>
    fieldProvenance[path]?.source === "fieldcall" ||
    fieldProvenance[path]?.prior?.source === "fieldcall";
  const fieldcallImport = inspection.fcpJobId
    ? {
        jobNumber: inspection.fcpJobNumber,
        jobUrl: fieldcallJobUrl(inspection.fcpJobId),
        issues: inspection.fcpImportIssues ?? [],
        commentsCopied:
          fromFieldcall("septicTank.septicTankComments") ||
          fromFieldcall("disposalWorks.disposalWorksComments"),
      }
    : null;

  return (
    <div className="mx-auto max-w-3xl">
      <InspectionWizard
        inspection={{
          id: inspection.id,
          formData: inspection.formData as InspectionFormData | null,
          status: inspection.status,
          reviewNotes: inspection.reviewNotes,
          fieldProvenance,
          prefillRun,
          fieldcallImport,
        }}
      />
    </div>
  );
}

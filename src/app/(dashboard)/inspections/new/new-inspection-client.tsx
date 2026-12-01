"use client";

import { FilePlus, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { FieldcallImportPicker } from "@/components/inspection/fieldcall-import-picker";
import { WorkizImportPicker } from "@/components/inspection/workiz-import-picker";
import { Button } from "@/components/ui/button";
import type { AppRole } from "@/types/roles";

export function NewInspectionClient({ role }: { role: AppRole | null }) {
  const router = useRouter();
  const [isCreating, setIsCreating] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  // Office staff import finished FieldCall jobs only; blank create stays with admins and techs
  const canCreateBlank = role !== "office_staff";
  const canUseFieldcall = role === "admin" || role === "field_tech" || role === "office_staff";
  // The Workiz routes refuse office staff
  const canUseWorkiz = role === "admin" || role === "field_tech";

  const handleCreate = async () => {
    setIsCreating(true);
    try {
      const res = await fetch("/api/inspections", { method: "POST" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "Failed to create inspection");
      }
      const inspection = await res.json();
      router.push(`/inspections/${inspection.id}/edit`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create inspection");
      setIsCreating(false);
    }
  };

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-6">
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight">New Inspection</h1>
        <p className="mt-2 text-muted-foreground">
          {canCreateBlank
            ? "Start a new septic system inspection report."
            : "Import a finished ADEQ job from FieldCall."}
        </p>
      </div>
      <div className="flex w-full flex-col items-center gap-3 sm:flex-row sm:flex-wrap sm:justify-center">
        {canCreateBlank && (
          <Button size="lg" onClick={handleCreate} disabled={isCreating || isImporting}>
            {isCreating ? (
              <Loader2 className="size-5 animate-spin" />
            ) : (
              <FilePlus className="size-5" />
            )}
            {isCreating ? "Creating..." : "Create New Inspection"}
          </Button>
        )}
        {/* Each panel wraps onto its own row under the buttons (basis-full inside this flex row) */}
        {canUseFieldcall && (
          <FieldcallImportPicker
            disabled={isCreating || isImporting}
            onBusyChange={setIsImporting}
            showBlankHint={canCreateBlank}
          />
        )}
        {canUseWorkiz && (
          <WorkizImportPicker
            label="Import from Workiz (legacy)"
            disabled={isCreating || isImporting}
            onBusyChange={setIsImporting}
          />
        )}
      </div>
    </div>
  );
}

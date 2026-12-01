"use client";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
export type ReportSyncStatus = "pending" | "done" | "failed" | null;
interface Props {
  inspectionId: string;
  status: ReportSyncStatus;
  error: string | null;
  updatedAt: string | null;
  canRetry: boolean;
}
function reason(error: string | null): string {
  switch (error?.split(":")[0]) {
    case "not_configured":
      return "the FieldCall connection isn't set up";
    case "auth_failed":
      return "FieldCall rejected the connection key; an admin should check it in FieldCall Settings, API";
    case "not_found":
      return "FieldCall no longer accepts this job";
    case "not_ready":
      return "not a finished ADEQ job in FieldCall";
    case "rejected":
      return "FieldCall could not verify the PDF";
    case "unavailable":
    case "rate_limited":
    case "storage_error":
      return "FieldCall isn't answering right now";
    case "pdf_unavailable":
    case "no_pdf":
      return "the finalized PDF is missing; finalize again";
    case "pdf_changed":
      return "the report was changed after it was sent; send it again to update FieldCall";
    default:
      return "unexpected error";
  }
}
export function FieldcallReportStatus({ inspectionId, status, error, updatedAt, canRetry }: Props) {
  const router = useRouter();
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const timestamp = updatedAt ? Date.parse(updatedAt) : 0;
  const pending = status === "pending" && now - timestamp < 120_000;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      const next = Date.now();
      setNow(next);
      if (next - timestamp < 120_000) router.refresh();
    }, 5_000);
    return () => clearInterval(timer);
  }, [pending, router, timestamp]);
  if (!status) return null;
  if (status === "done")
    return (
      <p>
        FieldCall: report marked sent ✓{" "}
        {updatedAt &&
          new Date(updatedAt).toLocaleString("en-US", {
            timeZone: "America/Phoenix",
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}
        {error === "pdf_too_large" &&
          " The PDF was too big to attach. Attach a smaller copy in FieldCall."}
      </p>
    );
  if (pending) return <p>FieldCall: updating...</p>;
  const retry = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/inspections/${inspectionId}/fieldcall/report-sync`, {
        method: "POST",
      });
      const body = await res.json();
      if (!res.ok) toast.error(body.error || "FieldCall update failed.");
      else if (body.status === "superseded")
        toast.error(
          "The FieldCall status changed during the update. Refresh to see the current status.",
        );
      else if (body.status === "done") toast.success("FieldCall report updated.");
      else toast.error("FieldCall update failed.");
    } catch {
      toast.error("FieldCall update failed.");
    } finally {
      setBusy(false);
      router.refresh();
    }
  };
  return (
    <div>
      <span>FieldCall update failed ({reason(error)}).</span>
      {canRetry && (
        <Button size="sm" variant="outline" disabled={busy} onClick={retry}>
          {busy && <Loader2 className="size-4 animate-spin" />}Retry
        </Button>
      )}
    </div>
  );
}

"use client";

import { AlertTriangle, ExternalLink, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { issueText, RETRYABLE_PHOTO_REASONS } from "@/lib/fieldcall/labels";
import type { FieldcallImportIssue, FieldcallPhotoRetryResponse } from "@/types/fieldcall-import";

export const COMMENTS_NOTE =
  "Flow test notes and Notable concerns were copied word-for-word from the tech. Read them before sending; they print on the report.";

interface FieldcallImportBannerProps {
  inspectionId: string;
  jobNumber: string | null;
  jobUrl: string | null;
  issues: FieldcallImportIssue[];
  /** A FieldCall comment (flow test notes or notable concerns) is in the form */
  commentsCopied: boolean;
  readOnly: boolean;
}

/**
 * The note at the top of an imported draft: what could not be imported and why, and a reminder
 * that the tech's own words print on the report. Every line is React text (FieldCall text is
 * never HTML). The link is only drawn for an https address.
 */
export function FieldcallImportBanner({
  inspectionId,
  jobNumber,
  jobUrl,
  issues,
  commentsCopied,
  readOnly,
}: FieldcallImportBannerProps) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  const inFlight = useRef(false);

  if (issues.length === 0 && !commentsCopied) return null;

  const canRetry =
    !readOnly &&
    issues.some((i) => i.kind === "photo" && !!i.reason && RETRYABLE_PHOTO_REASONS.has(i.reason));
  const showLink = !!jobUrl && jobUrl.startsWith("https://");

  async function retryPhotos(): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setRetrying(true);
    try {
      const res = await fetch(`/api/inspections/${inspectionId}/fieldcall/photos`, {
        method: "POST",
      });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message = (body as { error?: string } | null)?.error;
        toast.error(message || "Couldn't copy the photos. Try again.");
        return;
      }
      const result = body as FieldcallPhotoRetryResponse;
      if (result.copied > 0) {
        toast.success(`Copied ${result.copied} photo${result.copied === 1 ? "" : "s"}.`);
      } else if (result.failed.length > 0) {
        toast.error("The photos still couldn't be copied. The note above says why.");
      } else {
        toast.success("The photos are already copied.");
      }
      router.refresh();
    } catch {
      toast.error("Couldn't reach the server. Try again.");
    } finally {
      inFlight.current = false;
      setRetrying(false);
    }
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a status region holding a list and buttons, not an <output>
    <div
      role="status"
      className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <p className="flex items-center gap-2 font-medium">
        <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
        Imported from FieldCall{jobNumber ? ` ${jobNumber}` : ""}
      </p>
      {issues.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-6">
          {issues.map((issue) => (
            <li key={`${issue.kind}:${issue.key ?? ""}:${issue.reason ?? ""}`}>
              {issueText(issue)}
            </li>
          ))}
        </ul>
      )}
      {commentsCopied && <p className="mt-2">{COMMENTS_NOTE}</p>}
      {(showLink || canRetry) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {showLink && (
            <Button asChild size="sm" variant="outline">
              <a href={jobUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="size-4" aria-hidden="true" />
                Open job in FieldCall
              </a>
            </Button>
          )}
          {canRetry && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={retrying}
              onClick={() => void retryPhotos()}
            >
              {retrying ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  Retrying…
                </>
              ) : (
                "Retry photos"
              )}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
